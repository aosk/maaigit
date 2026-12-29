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

/**
 * A saved file as the server writes it, with something in every part. All of it is invented: no real person, number or key.
 * The keys are in the order the server writes them, so the same file can be compared byte for byte.
 */
function savedFile() {
  const day = '2026-03-02';
  const at = (hour: number, minute = 0) => `${day}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00.000Z`;
  return {
    events: [
      { id: 'ev1', title: 'Budget review', start: at(9), minutes: 45, place: 'Meeting room 2', travelMinutes: 10, bookedByMaai: true, googleId: 'g-ev1' },
      { id: 'ev2', title: 'يوم مفتوح', start: at(0), minutes: 1440, allDay: true, source: 'maai' },
    ],
    reminders: [
      { id: 'rm1', title: 'Water the plants', when: 'Today, 18:00', at: at(18), repeat: 'once', done: false },
      { id: 'rm2', title: 'Read for a while', when: 'Every day, 20 min after Isha', prayer: 'isha', offsetMinutes: 20, repeat: 'daily', done: true },
    ],
    inbox: [
      { id: 'in1', from: 'Person One', phone: '15550100001', channel: 'whatsapp', text: 'Is the room free at ten?', receivedAt: at(7, 5), replied: false, via: 'bot', externalId: 'ext-1' },
      { id: 'in2', from: 'Person Two', phone: '15550100002', channel: 'whatsapp', text: 'شكراً، وصلت', receivedAt: at(7, 20), replied: true, via: 'twilio', externalId: 'SM0001' },
      { id: 'in3', from: 'Person Three', email: 'person.three@example.com', channel: 'email', text: 'Please confirm the date.', receivedAt: at(7, 40), replied: false },
    ],
    proposals: [
      { id: 'pr1', kind: 'reminder', status: 'pending', title: 'Call the bank', when: 'Tomorrow, 10:00', at: at(10), repeat: 'once' },
      { id: 'pr2', kind: 'meeting', status: 'approved', title: 'Catch-up', attendee: 'Person One', minutes: 30, options: [{ start: at(13) }, { start: at(15), note: 'after lunch' }], chosen: at(13), google: 'added' },
      { id: 'pr3', kind: 'email', status: 'cancelled', title: 'Reply to Person Three', to: 'person.three@example.com', toName: 'Person Three', subject: 'Re: the date', body: 'The date is fine.' },
    ],
    conversations: [
      {
        id: 'cv1',
        apiMessages: [
          { role: 'user', content: 'What is on today?' },
          { role: 'assistant', content: [{ type: 'text', text: 'One meeting at nine.' }] },
        ],
        turns: [
          { role: 'user', text: 'What is on today?' },
          { role: 'assistant', text: 'One meeting at nine.', proposalIds: ['pr1'] },
          { role: 'user', text: 'Look at this', attachments: [{ name: 'plan.pdf', kind: 'pdf' }] },
        ],
        announced: ['pr2', 'pr3'],
      },
      { id: 'cv2', apiMessages: [], turns: [{ role: 'user', text: 'مرحبا' }] },
    ],
    audit: [
      { id: 'au2', at: at(8, 30), event: 'Reminder created: Water the plants', who: 'User', outcome: 'approved' },
      { id: 'au1', at: at(8), event: 'Signed in', who: 'User', outcome: 'done' },
    ],
    agents: [
      { id: 'assistant', name: 'Assistant', needsApprovalFor: '—', enabled: true },
      { id: 'booking', name: 'Booking', needsApprovalFor: 'Every booking and invite', enabled: true },
      { id: 'reminders', name: 'Reminders', needsApprovalFor: 'Every new reminder', enabled: false },
      { id: 'messaging', name: 'Messaging', needsApprovalFor: 'Every message and email (you tap Send)', enabled: true },
      { id: 'planner', name: 'Day planner', needsApprovalFor: 'Adding suggested blocks', enabled: true },
      { id: 'device', name: 'Device bot', needsApprovalFor: 'Every task sent to your device', enabled: true },
    ],
    drafts: 3,
    usage: { inputTokens: 1200, outputTokens: 340, requests: 7 },
    usageLog: [
      { day, purpose: 'chat', input: 900, cached: 4000, output: 250, requests: 5, cost: 0.0123 },
      { day, purpose: 'whatsapp', input: 300, cached: 0, output: 90, requests: 2, hits: 4, cost: 0.004, searches: 1 },
    ],
    aiCache: { 'briefing:en': { fingerprint: 'f00dfeed', at: at(6), value: { text: 'A light day.' } } },
    handledMail: { '4101': { how: 'replied', at: at(8, 10) } },
    feedLabels: { 'wa:15550100001': { needsReply: 'no', at: at(8, 15) } },
    stressDays: { '2026-03-01': 35, [day]: 52 },
    passkeys: [{ id: 'pk1', publicKey: 'cHVibGljLWtleS1mb3ItdGVzdHM', counter: 4, transports: ['internal'], name: 'Test phone', createdAt: at(5), lastUsedAt: at(8) }],
    news: {
      fetchedAt: at(6, 30),
      items: [{ id: 'nw1', section: 'world', source: 'Example Wire', title: 'A headline', snippet: 'What it says.', url: 'https://news.example.com/a', publishedAt: at(6) }],
      sources: [{ name: 'Example Wire', section: 'world', ok: true, items: 1 }],
    },
    subscriptions: [{ subscription: { endpoint: 'https://push.example.com/send/abc', keys: { p256dh: 'cDI1NmRo', auth: 'YXV0aA' } }, lang: 'ar', createdAt: at(5) }],
    notifyPrefs: { reminders: true, leave: true, events: true, eventMinutes: 15, prayers: false, prayerMinutes: 10, briefing: true, briefingTime: '06:30', messages: true, health: true, signIn: false },
    sentAlerts: [`reminder:rm1:${at(18)}`, `event:ev1:${at(9)}`],
    alerts: [{ id: 'al1', at: at(8, 45), kind: 'event', title: '📅 Budget review', body: 'In 15 minutes, Meeting room 2' }],
    whatsappAcks: { '15550100002': at(7, 21) },
    profile: { enabled: true, facts: [{ id: 'pf1', text: 'Prefers meetings before noon', category: 'preference', source: 'user', createdAt: at(5), updatedAt: at(5), pinned: true, uses: 2, lastUsedAt: at(8) }] },
    bot: {
      keyHash: 'a1b2c3d4e5f6',
      keyHint: 'maai_test',
      device: 'Test-PC',
      version: '1.4.0',
      lastSeen: at(8, 50),
      commands: [
        { id: 'bc1', kind: 'reply', phone: '15550100001', toName: 'Person One', text: 'Yes, it is free.', status: 'done', createdAt: at(7, 6), sentAt: at(7, 7), finishedAt: at(7, 7), result: 'sent' },
        { id: 'bc2', kind: 'task', action: 'open_url', text: 'https://example.com/report', status: 'queued', createdAt: at(8, 55) },
      ],
      orderPhone: '15550100009',
      orders: ['ord-1', 'ord-2'],
      orderTimes: [at(8, 20)],
      orderCards: [{ no: 1, id: 'pr1', at: at(8, 21) }],
      cardNo: 1,
    },
    replyMode: 'fixed',
    intake: { '15550100001': { since: at(7, 5), sent: [{ text: 'Received, thank you.', at: at(7, 6) }], done: true, summary: 'Asked whether the room is free at ten.' } },
    replyRules: { knowContacts: true, shareBusy: false, answerNew: true, booking: 'ask', quiet: ['15550100003'] },
    teams: [{ id: 'tm1', name: 'Site team', offDays: [5, 6] }],
    teamMembers: [{ phone: '15550100004', name: 'Person Four', teamIds: ['tm1'], lang: 'en' }],
    duties: [{ id: 'du1', title: 'Send the weekly report', phone: '15550100004', name: 'Person Four', teamId: 'tm1', due: at(16), status: 'open', createdAt: at(8), reminders: [{ at: at(8, 5), n: 1, text: 'A reminder: the weekly report.' }], replies: [], source: 'manual' }],
    teamSettings: { enabled: true, alertPhone: '15550100009', fromHour: 9, toHour: 20, hoursBetween: 3 },
    courier: { enabled: true, shortAddress: 'Example district, building 12', fullDetails: 'Second gate, ring the bell.', doorPhotoPath: 'door.jpg' },
    courierLog: [{ at: at(8, 40), phone: '15550100005', name: 'Courier', stage: 'short', note: 'sent the short address' }],
    courierFlags: { '15550100005': { last: 1772440800000, shortAt: 1772440800000 } },
    mediaUse: { '15550100001': { day, image: 1, pdf: 0 } },
    contacts: [{ name: 'Person One', phone: '15550100001' }, { name: 'Person Six', phone: '15550100006', added: true }],
    addressBook: { cards: [{ name: 'Person Seven', phones: ['15550100007'], emails: ['person.seven@example.com'], org: 'Example Co' }], importedAt: at(5, 30) },
    sessionEpoch: 2,
    revokedSessions: { '0123456789abcdef0123456789abcdef': 1775000000000 },
    justice: {
      open: true,
      sessionHours: 12,
      people: [{ id: 'jp1', name: 'Person Eight', org: 'Example Office', phone: '15550100008', enabled: true, logins: 3, rev: 1, lastLogin: at(8) }],
      log: [{ at: at(8), phone: '15550100008', name: 'Person Eight', what: 'signed-in' }],
      revoked: {},
      ask: { perDay: 20, monthlyUsd: 5, otherDailyUsd: 10, used: { jp1: { day, count: 2 } } },
    },
    platforms: [{ id: 'pf1', name: 'Example shop', url: 'https://shop.example.com/', addedAt: at(6), alert: true, downSince: at(8, 10), alerted: true, numbersUrl: 'https://shop.example.com/api/monitoring', keyName: 'PLATFORM_KEY_1' }],
    spendLoggedFor: day,
    waBudget: { month: '2026-03', told: ['80'] },
    lockMinutes: 15,
    location: { latitude: 21.5, longitude: 39.2, timezone: 'Asia/Riyadh', name: 'Test town' },
    replyWaitSeconds: 30,
    keys: [{ id: 'ky1', name: 'Example key', service: 'anthropic', envVar: 'ANTHROPIC_API_KEY', expiresOn: '2026-09-01', source: 'user', addedAt: at(5) }],
  };
}

describe('the saved file keeps its shape', () => {
  it('loads a saved file and writes back the same content, nothing added, dropped or renamed', async () => {
    vi.stubEnv('TZ', 'Asia/Riyadh'); // the saved place sets the clock; put back after the test
    const dir = freshDir();
    const file = path.join(dir, 'store.json');
    fs.writeFileSync(file, JSON.stringify(savedFile(), null, 2));
    const { state, save, flushSave } = await loadStore(file);
    expect(JSON.parse(JSON.stringify(state))).toEqual(savedFile());
    save();
    flushSave();
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(savedFile());
  });

  it('writes a file it has just read back byte for byte, start after start', async () => {
    vi.stubEnv('TZ', 'Asia/Riyadh');
    const dir = freshDir();
    const file = path.join(dir, 'store.json');
    const written = JSON.stringify(savedFile(), null, 2);
    fs.writeFileSync(file, written);
    for (let start = 0; start < 2; start++) {
      const { save, flushSave } = await loadStore(file);
      fs.rmSync(file); // so the file found below is the one this start wrote
      save();
      flushSave();
      expect(fs.readFileSync(file, 'utf8')).toBe(written);
    }
  });
});

describe('writing only what changed', () => {
  afterEach(() => vi.restoreAllMocks());

  /** How many times the data file itself was replaced on disk: every write ends in one move onto it. */
  const countWrites = (file: string) => {
    const moves = vi.spyOn(fs, 'renameSync');
    return () => moves.mock.calls.filter(([, to]) => to === file).length;
  };
  /** Makes the next writes fail (a folder sits where the draft file goes); call the result to let them through again. */
  const blockWrites = (file: string) => {
    const blocker = `${file}.${process.pid}.tmp`;
    fs.mkdirSync(blocker, { recursive: true });
    return () => fs.rmSync(blocker, { recursive: true });
  };

  it('writes once when two saves follow each other with no change, and again once something changed', async () => {
    const dir = freshDir();
    const file = path.join(dir, 'store.json');
    const { state, save, flushSave } = await loadStore(file);
    const writes = countWrites(file);
    save();
    flushSave();
    expect(writes()).toBe(1);
    save();
    flushSave();
    expect(writes()).toBe(1);
    state.drafts = 7;
    save();
    flushSave();
    expect(writes()).toBe(2);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).drafts).toBe(7);
    // Back to what an earlier write held, but not the last one: that is a change too.
    state.drafts = 0;
    save();
    flushSave();
    expect(writes()).toBe(3);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).drafts).toBe(0);
  });

  it('always writes the first save after a start, even when the file already says the same', async () => {
    vi.stubEnv('TZ', 'Asia/Riyadh');
    const dir = freshDir();
    const file = path.join(dir, 'store.json');
    const text = JSON.stringify(savedFile(), null, 2);
    fs.writeFileSync(file, text);
    const { save, flushSave } = await loadStore(file);
    const writes = countWrites(file);
    save();
    flushSave();
    expect(writes()).toBe(1);
    expect(fs.readFileSync(file, 'utf8')).toBe(text); // the very same text, written all the same
  });

  it('still reports a good save when there was nothing to write, so the health check stays up to date', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-02T08:00:00Z'));
    const dir = freshDir();
    const file = path.join(dir, 'store.json');
    const { save, flushSave } = await loadStore(file);
    const { signal } = await import('./signals');
    const writes = countWrites(file);
    save();
    flushSave();
    expect(signal('storage').lastOk).toBe('2026-03-02T08:00:00.000Z');
    vi.setSystemTime(new Date('2026-03-02T08:05:00Z'));
    save();
    flushSave();
    expect(writes()).toBe(1);
    expect(signal('storage').lastOk).toBe('2026-03-02T08:05:00.000Z');
  });

  it('does not count a failed write as written: it is tried again and then written', async () => {
    vi.useFakeTimers();
    const dir = freshDir();
    const file = path.join(dir, 'store.json');
    const { state, save, flushSave } = await loadStore(file);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const writes = countWrites(file);
    save();
    flushSave();
    expect(writes()).toBe(1);
    state.drafts = 11;
    const unblock = blockWrites(file);
    save();
    flushSave(); // fails
    expect(errors).toHaveBeenCalledTimes(1);
    expect(writes()).toBe(1);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).drafts).toBe(0); // the old file is whole
    await vi.advanceTimersByTimeAsync(31_000); // the retry fails too, and is not mistaken for "nothing changed"
    expect(errors).toHaveBeenCalledTimes(2);
    expect(writes()).toBe(1);
    unblock();
    await vi.advanceTimersByTimeAsync(31_000);
    expect(writes()).toBe(2);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).drafts).toBe(11);
    // From here it is an ordinary written file again: no change, no write.
    save();
    flushSave();
    expect(writes()).toBe(2);
  });

  it('writes after a failure even when the data is back to what the file holds, so a failing disk is not reported as well', async () => {
    vi.useFakeTimers();
    const dir = freshDir();
    const file = path.join(dir, 'store.json');
    const { state, save, flushSave } = await loadStore(file);
    const { failing, signal } = await import('./signals');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const writes = countWrites(file);
    save();
    flushSave();
    state.drafts = 5;
    const unblock = blockWrites(file);
    save();
    flushSave(); // fails
    state.drafts = 0; // as in the file
    await vi.advanceTimersByTimeAsync(31_000); // must try the disk, and fails again
    expect(writes()).toBe(1);
    expect(failing(signal('storage'))).toBe(true);
    unblock();
    await vi.advanceTimersByTimeAsync(31_000);
    expect(writes()).toBe(2);
    expect(failing(signal('storage'))).toBe(false);
  });

  it('puts the file back when it was removed or changed from outside, even with nothing new to save', async () => {
    const dir = freshDir();
    const file = path.join(dir, 'store.json');
    const { save, flushSave } = await loadStore(file);
    const writes = countWrites(file);
    save();
    flushSave();
    const text = fs.readFileSync(file, 'utf8');
    fs.rmSync(file);
    save();
    flushSave();
    expect(writes()).toBe(2);
    expect(fs.readFileSync(file, 'utf8')).toBe(text);
    fs.writeFileSync(file, '{}');
    save();
    flushSave();
    expect(writes()).toBe(3);
    expect(fs.readFileSync(file, 'utf8')).toBe(text);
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
