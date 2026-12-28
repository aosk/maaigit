import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const dirs: string[] = [];
const freshDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maai-store-'));
  dirs.push(dir);
  return dir;
};

/** The store as the server loads it, on a data file of the test's choosing. */
async function loadStore(file: string) {
  vi.resetModules();
  vi.stubEnv('MAAI_DATA_FILE', file);
  vi.stubEnv('MAAI_DATA_DIR', path.dirname(file));
  vi.stubEnv('GOOGLE_CALENDAR_ICS_URL', '');
  return import('./store');
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('keeping your data safe', () => {
  it('starts with sample data on a first run, and makes no fuss about it', async () => {
    const dir = freshDir();
    const { state } = await loadStore(path.join(dir, 'store.json'));
    expect(state.events.length).toBeGreaterThan(0);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('stops rather than treat an unreadable file as a first run and later overwrite it', async () => {
    const dir = freshDir();
    const file = path.join(dir, 'store.json');
    fs.mkdirSync(file); // a directory where the file should be: reading fails with EISDIR, not "not found"
    await expect(loadStore(file)).rejects.toThrow(/could not be opened/);
  });

  it('keeps a damaged file that is valid JSON but not a store, and starts fresh', async () => {
    const dir = freshDir();
    const file = path.join(dir, 'store.json');
    fs.writeFileSync(file, '[1,2,3]');
    const { state } = await loadStore(file);
    expect(state.events.length).toBeGreaterThan(0);
    expect(fs.readdirSync(dir).some((f) => f.includes('.damaged-'))).toBe(true);
  });

  it('loads a store whose arrays drifted to the wrong shape instead of crashing on every restart', async () => {
    const dir = freshDir();
    const file = path.join(dir, 'store.json');
    // A valid-JSON object, but several collections are the wrong type (an old file / partial corruption).
    fs.writeFileSync(file, JSON.stringify({ events: null, agents: null, reminders: 'oops', inbox: 42, audit: { not: 'an array' }, location: undefined }));
    const { state } = await loadStore(file); // the old code threw here ("saved.events is not iterable")
    expect(Array.isArray(state.events)).toBe(true);
    expect(Array.isArray(state.reminders)).toBe(true);
    expect(Array.isArray(state.inbox)).toBe(true);
    expect(Array.isArray(state.audit)).toBe(true);
    expect(state.agents.length).toBeGreaterThan(0); // the seed agents are restored
    // The file parsed as an object, so it is NOT treated as damaged (no quarantine copy).
    expect(fs.readdirSync(dir).some((f) => f.includes('.damaged-'))).toBe(false);
  });

  it('survives a failed write and tries again, instead of crashing and losing what is in memory', async () => {
    vi.useFakeTimers();
    const dir = freshDir();
    const file = path.join(dir, 'store.json');
    const { state, save, flushSave } = await loadStore(file);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    state.reminders.push({ id: 'r1', title: 'Keep me', when: '', repeat: 'once', done: false });
    const blocker = `${file}.${process.pid}.tmp`;
    fs.mkdirSync(blocker, { recursive: true }); // makes the write fail
    save();
    expect(() => flushSave()).not.toThrow();
    expect(errors).toHaveBeenCalled();
    fs.rmSync(blocker, { recursive: true });
    await vi.advanceTimersByTimeAsync(31_000);
    expect(fs.readFileSync(file, 'utf8')).toContain('Keep me');
    errors.mockRestore();
  });

  it('lets go of old finished cards and old turns, but never a card still waiting', async () => {
    const dir = freshDir();
    const { state, save, flushSave } = await loadStore(path.join(dir, 'store.json'));
    const card = (n: number, status: 'pending' | 'approved') => ({ id: `p${n}`, kind: 'remember' as const, status, title: `t${n}`, category: 'other' as const });
    state.proposals = [card(0, 'pending'), ...Array.from({ length: 250 }, (_, i) => card(i + 1, 'approved'))];
    state.conversations = [{ id: 'c', apiMessages: [], turns: Array.from({ length: 400 }, () => ({ role: 'user' as const, text: 'x' })) }];
    save();
    flushSave();
    expect(state.proposals.filter((p) => p.status === 'pending')).toHaveLength(1);
    expect(state.proposals.filter((p) => p.status === 'approved')).toHaveLength(200);
    expect(state.proposals.find((p) => p.id === 'p250')).toBeDefined();
    expect(state.proposals.find((p) => p.id === 'p1')).toBeUndefined();
    expect(state.conversations[0].turns).toHaveLength(300);
  });

  it('keeps a copy of a damaged file before starting fresh, so nothing is lost for good', async () => {
    const dir = freshDir();
    const file = path.join(dir, 'store.json');
    const damaged = '{"events":[{"id":"1","title":"My real meeting"';
    fs.writeFileSync(file, damaged);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { state, save, flushSave } = await loadStore(file);
    expect(state.events.some((e) => e.title === 'My real meeting')).toBe(false);
    save();
    flushSave(); // overwrites the live file, as the next save would
    const kept = fs.readdirSync(dir).filter((name) => name.startsWith('store.json.damaged-'));
    expect(kept).toHaveLength(1);
    expect(fs.readFileSync(path.join(dir, kept[0]), 'utf8')).toBe(damaged);
  });

  it('starts from the last good copy when the saved file cannot be read', async () => {
    const dir = freshDir();
    const file = path.join(dir, 'store.json');
    // A good start: the file is read and a copy kept beside it.
    const first = await loadStore(file);
    first.state.reminders.push({ id: 'r1', title: 'Renew the passport', when: 'tomorrow', done: false } as never);
    first.save();
    first.flushSave();
    await loadStore(file);
    expect(fs.existsSync(`${file}.bak`)).toBe(true);
    // Then the file is cut short (a power cut mid-write on a disk that lies about it).
    fs.writeFileSync(file, '');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { state } = await loadStore(file);
    expect(state.reminders.some((r) => r.title === 'Renew the passport')).toBe(true);
  });

  it('saves and loads back exactly what was there', async () => {
    const dir = freshDir();
    const file = path.join(dir, 'store.json');
    const first = await loadStore(file);
    first.state.reminders.push({ id: 'r9', title: 'Call mum', when: 'Today', repeat: 'once', done: false });
    first.save();
    first.flushSave();
    const second = await loadStore(file);
    expect(second.state.reminders.find((r) => r.id === 'r9')?.title).toBe('Call mum');
  });

  it('writes pending changes straight away when told to stop, instead of up to half a second later', async () => {
    vi.useFakeTimers();
    const dir = freshDir();
    const file = path.join(dir, 'store.json');
    const { state, save, flushSave } = await loadStore(file);
    state.drafts = 42;
    save();
    expect(fs.existsSync(file)).toBe(false); // still waiting its turn
    flushSave();
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).drafts).toBe(42);
    vi.advanceTimersByTime(1_000); // the timer that was waiting must not write again or fail
  });

  it('leaves no half-written or temporary files behind', async () => {
    const dir = freshDir();
    const file = path.join(dir, 'store.json');
    const { save, flushSave } = await loadStore(file);
    for (let i = 0; i < 5; i++) {
      save();
      flushSave();
    }
    expect(fs.readdirSync(dir)).toEqual(['store.json']);
    expect(() => JSON.parse(fs.readFileSync(file, 'utf8'))).not.toThrow();
  });

  it('gives settings added in newer versions their defaults when loading an older file', async () => {
    const dir = freshDir();
    const file = path.join(dir, 'store.json');
    fs.writeFileSync(file, JSON.stringify({ notifyPrefs: { reminders: false, leave: true, events: false, eventMinutes: 5, prayers: false, prayerMinutes: 10 } }));
    const { state } = await loadStore(file);
    expect(state.notifyPrefs).toMatchObject({ reminders: false, eventMinutes: 5, briefing: false, briefingTime: '07:00' });
  });

  it('marks the first-run sample events saved by an older version, and only those', async () => {
    const dir = freshDir();
    const file = path.join(dir, 'store.json');
    fs.writeFileSync(file, JSON.stringify({ events: [{ id: 'a', title: 'Team stand-up', start: '2026-10-14T06:00:00.000Z', minutes: 15, place: 'Microsoft Teams' }, { id: 'b', title: 'Team stand-up', start: '2026-10-14T06:00:00.000Z', minutes: 15, place: 'My own office' }] }));
    const { state } = await loadStore(file);
    expect(state.events.map((e) => e.demo ?? false)).toEqual([true, false]);
  });
});

describe('B-16: copies kept beside the store', () => {
  it('makes the last good copy and damaged copies owner-only, and deletes damaged ones older than 30 days', async () => {
    const dir = freshDir();
    const file = path.join(dir, 'store.json');
    const day = 86_400_000;
    const old = `${file}.damaged-1`;
    const recent = `${file}.damaged-2`;
    for (const f of [file, `${file}.bak`, old, recent]) fs.writeFileSync(f, '{}', { mode: 0o644 });
    fs.utimesSync(old, new Date(Date.now() - 40 * day), new Date(Date.now() - 40 * day));
    const store = await loadStore(file);
    store.tidyCopies(file);
    expect(fs.existsSync(old)).toBe(false);
    expect(fs.existsSync(recent)).toBe(true);
    expect(fs.statSync(recent).mode & 0o777).toBe(0o600);
    expect(fs.statSync(`${file}.bak`).mode & 0o777).toBe(0o600);
  });

  it('creates the data folder with owner-only access', async () => {
    const parent = freshDir();
    const dir = path.join(parent, 'fresh-data');
    vi.resetModules();
    vi.stubEnv('MAAI_DATA_DIR', dir);
    vi.stubEnv('MAAI_DATA_FILE', '');
    await import('./config');
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
  });
});
