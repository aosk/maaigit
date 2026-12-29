import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, { MAAI_DATA_DIR: '/tmp/claude-0/platforms-data', MAAI_DATA_FILE: '/tmp/claude-0/platforms-data/store.json', PLATFORM_KEY_1: 'sample-key-one', PLATFORM_KEY_2: '' });
});
vi.mock('./notify.js', async (original) => ({ ...(await original<typeof import('./notify')>()), alertAddedPlatform: vi.fn(async () => {}) }));

import { createKey, resetLink } from './bot';
import { alertAddedPlatform } from './notify';
import type { Probe } from './outside';
import { PlatformError, addPlatform, checkAllPlatforms, checkPlatform, platformNumbers, platformView, platformsView, removePlatform, resetPlatforms, updatePlatform } from './platforms';
import { state } from './store';

const T0 = Date.parse('2026-12-20T09:00:00Z');
const MIN = 60_000;
const up = (ms = 120): Probe => ({ up: true, status: 200, ms });
const down: Probe = { up: false, why: 'timeout' };
const told = () => vi.mocked(alertAddedPlatform).mock.calls.map((c) => c[0].split(':')[2]);
const whatsapp = () => state.bot.commands.filter((c) => c.tag === 'self').map((c) => c.text);
const first = () => 0;

beforeEach(() => {
  state.platforms = [];
  state.bot = { commands: [] };
  state.teamSettings = { ...state.teamSettings, alertPhone: '966500000001' };
  resetPlatforms();
  resetLink();
  vi.mocked(alertAddedPlatform).mockClear();
});

describe('my platforms: adding and changing', () => {
  it('adds a platform with its address made whole, named after its host when no name is given', () => {
    const p = addPlatform({ url: 'example.com/shop' });
    expect(p).toMatchObject({ name: 'example.com', url: 'https://example.com/shop', alert: true });
    expect(addPlatform({ name: '  My shop\n', url: 'http://shop.example.org', alert: false })).toMatchObject({ name: 'My shop', url: 'http://shop.example.org/', alert: false });
    expect(platformsView().map((v) => v.state)).toEqual(['unknown', 'unknown']);
  });

  it('refuses an address that is not a site, one already there, and a thirteenth platform', () => {
    for (const url of ['', 'localhost', 'ftp://example.com', 'https://user:secret@example.com']) expect(() => addPlatform({ url }), url).toThrow(PlatformError);
    addPlatform({ url: 'https://example.com' });
    expect(() => addPlatform({ url: 'example.com' })).toThrow('already');
    for (let i = 0; i < 11; i++) addPlatform({ url: `https://site${i}.example.com` });
    expect(() => addPlatform({ url: 'https://one-more.example.com' })).toThrow('No more than 12');
  });

  it('renames, switches the alert, and starts over when the address changes', async () => {
    const p = addPlatform({ name: 'Shop', url: 'https://example.com' });
    await checkPlatform(p, T0, async () => down);
    expect(platformView(p)).toMatchObject({ state: 'down', downSince: new Date(T0).toISOString() });
    updatePlatform(p.id, { name: 'Store', alert: false });
    expect(platformView(p)).toMatchObject({ name: 'Store', alert: false, state: 'down' });
    updatePlatform(p.id, { url: 'https://example.org' });
    expect(platformView(p)).toMatchObject({ url: 'https://example.org/', state: 'unknown', checks: [] });
    expect(p.downSince).toBeUndefined();
    expect(() => updatePlatform(p.id, { name: '  ' })).toThrow(PlatformError);
    expect(() => updatePlatform('nope', { name: 'x' })).toThrow('Not found');
  });

  it('removes a platform and what was kept about it', async () => {
    const p = addPlatform({ url: 'https://example.com' });
    await checkPlatform(p, T0, async () => up());
    removePlatform(p.id);
    expect(state.platforms).toEqual([]);
    expect(() => removePlatform(p.id)).toThrow('Not found');
  });
});

describe('my platforms: the checks', () => {
  it('keeps each check, the last answer and the share that answered', async () => {
    const p = addPlatform({ url: 'https://example.com' });
    await checkPlatform(p, T0, async () => up(100));
    await checkPlatform(p, T0 + 5 * MIN, async () => down);
    await checkPlatform(p, T0 + 10 * MIN, async () => up(300));
    await checkPlatform(p, T0 + 15 * MIN, async () => up(250));
    const v = platformView(p);
    expect(v).toMatchObject({ state: 'up', status: 200, ms: 250, checkedAt: new Date(T0 + 15 * MIN).toISOString(), uptime: 75 });
    expect(v.checks.map((c) => c.ms)).toEqual([100, null, 300, 250]);
    expect(v.why).toBeUndefined();
  });

  it('tells the user after two checks in a row with no answer, once, and once more when it answers again', async () => {
    createKey();
    state.bot.lastSeen = new Date().toISOString();
    const p = addPlatform({ name: 'Shop', url: 'https://example.com' });
    await checkPlatform(p, T0, async () => down, first);
    expect(told()).toEqual([]); // one miss can be a blip
    await checkPlatform(p, T0 + 5 * MIN, async () => down, first);
    expect(told()).toEqual(['down']);
    expect(platformView(p)).toMatchObject({ state: 'down', why: 'timeout', downSince: new Date(T0).toISOString() });
    await checkPlatform(p, T0 + 10 * MIN, async () => down, first);
    await checkPlatform(p, T0 + 15 * MIN, async () => down, first);
    expect(told()).toEqual(['down']);
    await checkPlatform(p, T0 + 20 * MIN, async () => up(), first);
    expect(told()).toEqual(['down', 'back']);
    expect(p.downSince).toBeUndefined();
    expect(p.alerted).toBeUndefined();
    // Their own WhatsApp too, through the bot.
    expect(whatsapp()).toEqual(['«Shop» ما يرد من 5 دقايق.', '«Shop» رجع يشتغل. وقف 20 دقيقة.']);
  });

  it('says nothing for a single miss that recovers, or when the alert is switched off', async () => {
    const p = addPlatform({ url: 'https://example.com' });
    await checkPlatform(p, T0, async () => down);
    await checkPlatform(p, T0 + 5 * MIN, async () => up());
    expect(told()).toEqual([]);
    const quiet = addPlatform({ url: 'https://quiet.example.com', alert: false });
    for (let i = 0; i < 4; i++) await checkPlatform(quiet, T0 + i * 5 * MIN, async () => down);
    await checkPlatform(quiet, T0 + 30 * MIN, async () => up());
    expect(told()).toEqual([]);
    // Switched on while it is still down: told at the next check.
    for (let i = 0; i < 2; i++) await checkPlatform(quiet, T0 + (40 + i * 5) * MIN, async () => down);
    updatePlatform(quiet.id, { alert: true });
    await checkPlatform(quiet, T0 + 50 * MIN, async () => down);
    expect(told()).toEqual(['down']);
  });

  it('does not tell twice across a restart, and still says when it is back', async () => {
    const p = addPlatform({ url: 'https://example.com' });
    await checkPlatform(p, T0, async () => down);
    await checkPlatform(p, T0 + 5 * MIN, async () => down);
    expect(told()).toEqual(['down']);
    resetPlatforms(); // what a restart forgets; `downSince` and `alerted` are saved
    expect(platformView(p).state).toBe('down');
    await checkPlatform(p, T0 + 10 * MIN, async () => down);
    await checkPlatform(p, T0 + 15 * MIN, async () => down);
    expect(told()).toEqual(['down']);
    await checkPlatform(p, T0 + 20 * MIN, async () => up());
    expect(told()).toEqual(['down', 'back']);
  });

  it('checks every platform in a round, and one that throws does not stop the rest', async () => {
    const a = addPlatform({ url: 'https://a.example.com' });
    const b = addPlatform({ url: 'https://b.example.com' });
    await checkAllPlatforms(T0, async (address) => {
      if (address.includes('a.example')) throw new Error('boom');
      return up(80);
    });
    expect(platformView(a).state).toBe('unknown');
    expect(platformView(b)).toMatchObject({ state: 'up', ms: 80 });
  });

  it('drops a check that comes back after the platform was removed', async () => {
    const p = addPlatform({ url: 'https://example.com' });
    await checkPlatform(p, T0, async () => {
      removePlatform(p.id);
      return down;
    });
    expect(p.downSince).toBeUndefined();
  });
});

describe('my platforms: a platform’s own numbers', () => {
  const answer = (status: number, body: string, cut = false) => async () => ({ status, body, cut });

  it('gives the monitoring address a key name of its own, and needs https', () => {
    const a = addPlatform({ url: 'https://a.example.com' });
    const b = addPlatform({ url: 'https://b.example.com' });
    updatePlatform(a.id, { numbersUrl: 'https://a.example.com/api/monitoring' });
    updatePlatform(b.id, { numbersUrl: 'b.example.com/stats' });
    expect(platformView(a).numbers).toEqual({ url: 'https://a.example.com/api/monitoring', keyName: 'PLATFORM_KEY_1', keySet: true });
    expect(platformView(b).numbers).toEqual({ url: 'https://b.example.com/stats', keyName: 'PLATFORM_KEY_2', keySet: false });
    expect(() => updatePlatform(a.id, { numbersUrl: 'http://a.example.com/api' })).toThrow('https://');
    // Taking the address away keeps the name, so the key set on the server still fits if it comes back.
    updatePlatform(a.id, { numbersUrl: '' });
    expect(platformView(a).numbers).toBeUndefined();
    expect(a.keyName).toBe('PLATFORM_KEY_1');
  });

  it('asks with the key from the server, for the days chosen, and never reads another variable', async () => {
    const p = addPlatform({ url: 'https://a.example.com' });
    updatePlatform(p.id, { numbersUrl: 'https://a.example.com/api/monitoring' });
    const ask = vi.fn(answer(200, '{"status":"ok","visitors":{"today":5}}'));
    expect(await platformNumbers(p.id, 7, false, ask, T0)).toEqual({ ok: true, data: { status: 'ok', visitors: { today: 5 } }, fetchedAt: new Date(T0).toISOString() });
    const [url, options] = ask.mock.calls[0] as unknown as [URL, { headers: Record<string, string> }];
    expect(url.toString()).toBe('https://a.example.com/api/monitoring?days=7');
    expect(options.headers.authorization).toBe('Bearer sample-key-one');
    // Kept for a few minutes; a fresh look asks again.
    await platformNumbers(p.id, 7, false, ask, T0 + MIN);
    expect(ask).toHaveBeenCalledTimes(1);
    await platformNumbers(p.id, 7, true, ask, T0 + MIN);
    expect(ask).toHaveBeenCalledTimes(2);
    // A stored name that is not one of ours reads nothing.
    p.keyName = 'ANTHROPIC_API_KEY';
    process.env.ANTHROPIC_API_KEY = 'must-not-leave';
    expect(await platformNumbers(p.id, 30, true, ask, T0)).toEqual({ ok: false, why: 'no-key' });
    expect(ask).toHaveBeenCalledTimes(2);
    delete process.env.ANTHROPIC_API_KEY;
  });

  it('says why there are no numbers: no key, refused, too big, not JSON, unreachable', async () => {
    const a = addPlatform({ url: 'https://a.example.com' });
    const b = addPlatform({ url: 'https://b.example.com' });
    updatePlatform(a.id, { numbersUrl: 'https://a.example.com/api' });
    updatePlatform(b.id, { numbersUrl: 'https://b.example.com/api' });
    expect(await platformNumbers(b.id, 30)).toEqual({ ok: false, why: 'no-key' });
    expect(await platformNumbers(a.id, 30, true, answer(401, ''), T0)).toEqual({ ok: false, why: 'refused', status: 401 });
    expect(await platformNumbers(a.id, 30, true, answer(302, ''), T0)).toEqual({ ok: false, why: 'refused', status: 302 });
    expect(await platformNumbers(a.id, 30, true, answer(200, '{"a":', true), T0)).toEqual({ ok: false, why: 'too-big' });
    expect(await platformNumbers(a.id, 30, true, answer(200, '<html>'), T0)).toEqual({ ok: false, why: 'not-json' });
    expect(await platformNumbers(a.id, 30, true, async () => { throw new Error('down'); }, T0)).toEqual({ ok: false, why: 'unreachable' });
    const plain = addPlatform({ url: 'https://c.example.com' });
    await expect(platformNumbers(plain.id, 30)).rejects.toThrow(PlatformError);
  });
});
