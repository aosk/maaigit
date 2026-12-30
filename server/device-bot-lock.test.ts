import fs from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

// The bot is one file, so the frozen screen's rules are run from the block between the LOCK markers.
const source = fs.readFileSync(new URL('../device-bot/bot.mjs', import.meta.url), 'utf8');
const block = /\/\/ LOCK-START[^\n]*\n([\s\S]*?)\/\/ LOCK-END/.exec(source)?.[1] ?? '';
interface Frozen { lines: unknown[]; board: null | { markets: { agents: { events: unknown[] } }[]; health: { checks: unknown[] }; admin: unknown } }
interface Lock { locked(): boolean; hasPin(): boolean; lock(pin?: unknown): string; unlock(pin?: unknown): string; change(old: unknown, pin: unknown): string }
const { createScreenLock, frozenState } = vm.runInNewContext(`${block}\n({ createScreenLock, frozenState });`, { JSON, Math, Number, Object, Boolean }) as {
  createScreenLock: (io: Record<string, unknown>) => Lock;
  frozenState: (state: Record<string, unknown>) => Frozen;
};

function make(file = { text: '' }) {
  const clock = { now: 1_000_000 };
  const io = { read: () => file.text, write: (t: string) => void (file.text = t), hash: (pin: string, salt: string) => `h(${salt}:${pin})`, salt: () => `s${file.text.length}`, same: (a: string, b: string) => a === b, now: () => clock.now };
  return { lock: createScreenLock(io), file, clock, again: () => createScreenLock(io) };
}

describe('device bot: the frozen screen', () => {
  it('needs a PIN of 4 to 8 digits the first time, and keeps only its hash', () => {
    const { lock, file } = make();
    for (const bad of [undefined, '', '123', '123456789', '12a4', 1234, '١٢٣٤']) expect(lock.lock(bad)).not.toBe('');
    expect(lock.locked()).toBe(false);
    expect(lock.lock('4821')).toBe('');
    expect(lock.locked()).toBe(true);
    expect(JSON.parse(file.text)).toMatchObject({ locked: true, hash: expect.stringContaining('h(') });
    expect(Object.values(JSON.parse(file.text))).not.toContain('4821');
  });

  it('opens only with the right PIN, and freezes again without asking', () => {
    const { lock } = make();
    lock.lock('4821');
    expect(lock.unlock('0000')).toContain('باقي 4');
    expect(lock.unlock(undefined)).not.toBe('');
    expect(lock.locked()).toBe(true);
    expect(lock.unlock('4821')).toBe('');
    expect(lock.locked()).toBe(false);
    expect(lock.lock()).toBe('');
    expect(lock.locked()).toBe(true);
  });

  it('stays frozen across a restart, wrong tries included', () => {
    const { lock, again } = make();
    lock.lock('4821');
    lock.unlock('1111');
    lock.unlock('2222');
    const next = again();
    expect(next.locked()).toBe(true);
    expect(next.hasPin()).toBe(true);
    expect(next.unlock('3333')).toContain('باقي 2');
    expect(next.unlock('4821')).toBe('');
  });

  it('makes five wrong tries wait, longer each time, and refuses even the right PIN meanwhile', () => {
    const { lock, clock } = make();
    lock.lock('4821');
    for (let i = 0; i < 4; i++) lock.unlock('0000');
    expect(lock.unlock('0000')).toContain('5 دقيقة');
    expect(lock.unlock('4821')).toContain('محاولات كثيرة');
    expect(lock.locked()).toBe(true);
    clock.now += 5 * 60_000;
    expect(lock.unlock('0000')).toContain('10 دقيقة');
    clock.now += 9 * 60_000;
    expect(lock.unlock('4821')).not.toBe('');
    clock.now += 60_000;
    expect(lock.unlock('4821')).toBe('');
    // A right PIN clears the count.
    lock.lock();
    expect(lock.unlock('0000')).toContain('باقي 4');
  });

  it('changes the PIN only when open and with the old one', () => {
    const { lock } = make();
    expect(lock.change('', '1357')).toBe('');
    expect(lock.change('0000', '2468')).not.toBe('');
    expect(lock.change('1357', '12')).not.toBe('');
    expect(lock.change('1357', '2468')).toBe('');
    lock.lock();
    expect(lock.change('2468', '9999')).not.toBe('');
    expect(lock.unlock('1357')).not.toBe('');
    expect(lock.unlock('2468')).toBe('');
  });

  it('treats a missing or broken file as no PIN (the way back in for the computer’s owner)', () => {
    for (const text of ['', 'not json', '{"locked":true}', 'null']) {
      const { lock } = make({ text });
      expect(lock.locked()).toBe(false);
      expect(lock.hasPin()).toBe(false);
    }
  });

  it('gives a frozen screen what happened, never the words, the names or the way to MAAI', () => {
    const state = {
      version: 'v', ultron: { state: 'on', log: [{ text: 'an order', output: 'an answer' }] }, host: 'MY-PC', code: 'ABCD1234', app: 'https://maai.example', maaiError: 'MAAI 500: secret', wa: 'ready', counts: { in: 1 },
      health: { at: 1, state: 'bad', items: [{ name: 'x', text: 'private detail' }] },
      lines: [{ n: 1, at: 2, level: 'log', kind: 'in', said: false, writes: false, text: 'New message from Someone Private' }],
      board: {
        at: 't', day: { next: { name: 'asr', at: 'p' }, events: { left: 2, nextAt: 'e' } }, admin: { waiting: 3, spentToday: 1.5 }, site: { configured: true, ok: true, groups: [] },
        health: { status: 'warn', checks: [{ id: 'bot', name: 'بوت', status: 'ok', detail: '212 contacts' }] },
        markets: [{ id: 'sa', open: true, reasons: ['سبب'], agents: { halted: false, main: [], side: [], events: [{ id: 5, at: 'a', stop: 'decision', text: 'شراء 100 سهم' }] } }],
      },
    };
    const out = frozenState(state);
    const text = JSON.stringify(out);
    // The admin summary is numbers only, and the user asked to watch it on the frozen screen too.
    expect(out.board!.admin).toEqual({ waiting: 3, spentToday: 1.5 });
    // The day card is prayer times and a count of events: it stays.
    expect((out.board as unknown as { day: unknown }).day).toEqual({ next: { name: 'asr', at: 'p' }, events: { left: 2, nextAt: 'e' } });
    for (const secret of ['an order', 'an answer', 'MY-PC', 'ABCD1234', 'maai.example', 'secret', 'private detail', 'Someone Private', '212 contacts', 'شراء', 'سبب']) expect(text, secret).not.toContain(secret);
    expect(out.lines).toEqual([{ n: 1, at: 2, level: 'log', kind: 'in', said: false, writes: false, text: '' }]);
    expect(out.board!.markets[0].agents.events).toEqual([{ id: 5, at: 'a', stop: 'decision', text: '' }]);
    expect(out.board!.health.checks).toEqual([{ id: 'bot', name: 'بوت', status: 'ok', detail: '' }]);
    expect(out).toMatchObject({ wa: 'ready', counts: { in: 1 }, health: { state: 'bad', items: [] } });
    // The bot's own copy is not changed.
    expect(state.lines[0].text).toContain('Someone');
    expect(frozenState({ ...state, board: null }).board).toBeNull();
  });
});

describe('device bot: the panel refuses everything but a look while frozen', () => {
  const server = /function startPanel\(actions\) \{([\s\S]*?)\n\}\n/.exec(source)?.[1] ?? '';
  it('checks the lock before restart, health and sync, and after the state and the PIN doors', () => {
    const at = (needle: string) => {
      const i = server.indexOf(needle);
      expect(i, needle).toBeGreaterThan(-1);
      return i;
    };
    const gate = at('if (screenLock.locked()) return send(423');
    for (const before of ["url.pathname === '/api/state'", "'/api/unlock'"]) expect(at(before)).toBeLessThan(gate);
    for (const after of ["url.pathname === '/api/restart'", "url.pathname === '/api/health'", "url.pathname === '/api/sync'", 'ultron\\/(start|stop|ask)']) expect(at(after)).toBeGreaterThan(gate);
    expect(at("req.headers['x-panel-token'] !== token")).toBeLessThan(at("'/api/lock'"));
    expect(server).toContain('screenLock.locked() ? frozenState(all) : all');
  });

  it('keeps the page free of what would break the one-file template', () => {
    const page = /const PANEL_PAGE = String\.raw`([\s\S]*?<\/html>)`;/.exec(source)?.[1] ?? '';
    expect(page.length).toBeGreaterThan(10_000);
    expect(page).not.toMatch(/`|\$\{/);
    const script = /<script>([\s\S]*)<\/script>/.exec(page)?.[1].replace('__PANEL_TOKEN__', '""').replace('__PANEL_KEEP__', '1') ?? '';
    expect(() => new vm.Script(script)).not.toThrow();
  });
});

describe('device bot: the panel’s own server, running', () => {
  // The part of the bot that serves the panel, run for real on a free port with the rest of the bot stubbed.
  const part = source.slice(source.indexOf('// LOCK-START'), source.indexOf('/**\n * Opens the panel in its own window'));
  it('freezes, refuses the buttons, hides the words, and opens with the PIN', async () => {
    const [http, crypto, os, path] = await Promise.all([import('node:http'), import('node:crypto'), import('node:os'), import('node:path')]);
    const here = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-'));
    const port = 20_000 + Math.floor(Math.random() * 20_000);
    const calls: string[] = [];
    const panel = { startedAt: 1, wa: 'ready', code: 'ABCD1234', maaiAt: 0, maaiError: '', syncAt: 0, commandsAt: 0, counts: {}, budget: null, health: null, latest: '', contacts: 0, board: null, boardAt: 0, lines: [{ n: 0, at: 1, level: 'log', kind: 'in', text: 'New message from Someone Private' }] };
    let reopened = 0;
    const start = vm.runInNewContext(`(deps) => { const { http, crypto, os, path, fs, panel, HERE, process, log, why, writePrivate, openPanelOnce, openPanel, PANEL_PAGE, PANEL_KEEP, VERSION, BASE, LOGO_SVG, PANEL_MANIFEST, ICON_192, ICON_512 } = deps;\n${part}\nreturn startPanel; }`, { URL, Buffer, JSON, Date, setInterval, Promise })({
      openPanel: () => void reopened++,
      http, crypto, os, path, fs, panel, HERE: here, process: { env: { PANEL_PORT: String(port), MAAI_LAUNCHER: '1' } }, log: () => {}, why: String, writePrivate: (f: string, d: string) => fs.writeFileSync(f, d),
      openPanelOnce: () => {}, PANEL_PAGE: 'var TOKEN = __PANEL_TOKEN__;', PANEL_KEEP: 800, VERSION: 'v', BASE: 'https://maai.example/bot/v1', LOGO_SVG: '', PANEL_MANIFEST: '', ICON_192: '', ICON_512: '',
    }) as (actions: Record<string, (b: { kind: string; count: number }) => unknown>) => void;
    expect(reopened).toBe(0);
    start({ extra: () => ({ queue: 0 }), sync: () => void calls.push('sync'), health: async () => (calls.push('health'), {}), restart: async () => void calls.push('restart'), alert: (b: { kind: string; count?: number }) => (calls.push(`alert:${b.kind}:${b.count ?? ''}`), b.kind === 'test') });
    const ask = async (method: string, route: string, body?: unknown, token?: string) => {
      for (let i = 0; ; i++) {
        try {
          const res = await fetch(`http://127.0.0.1:${port}${route}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: token ? { 'x-panel-token': token } : {} });
          return { status: res.status, text: await res.text() };
        } catch (error) {
          if (i > 20) throw error;
          await new Promise((r) => setTimeout(r, 50));
        }
      }
    };
    const token = /var TOKEN = "([^"]+)"/.exec((await ask('GET', '/')).text)![1];
    // Without the page's token nothing answers, the lock included.
    expect((await ask('POST', '/api/lock', { pin: '4821' })).status).toBe(403);
    expect((await ask('GET', '/api/state?after=-1', undefined, token)).text).toContain('Someone Private');
    expect((await ask('POST', '/api/lock', { pin: '12' }, token)).status).toBe(400);
    expect((await ask('POST', '/api/lock', { pin: '4821' }, token)).status).toBe(200);
    const frozen = await ask('GET', '/api/state?after=-1', undefined, token);
    expect(JSON.parse(frozen.text)).toMatchObject({ locked: true, hasPin: true, wa: 'ready', code: '', host: '', app: '' });
    expect(frozen.text).not.toContain('Someone Private');
    for (const route of ['/api/sync', '/api/health', '/api/restart', '/api/pin', '/api/test-alert']) expect((await ask('POST', route, { old: '4821', pin: '0000' }, token)).status, route).not.toBe(200);
    expect(calls).toEqual([]);
    expect((await ask('POST', '/api/unlock', { pin: '0000' }, token)).status).toBe(400);
    expect((await ask('POST', '/api/unlock', 'x'.repeat(500), token)).status).not.toBe(200);
    // The third wrong PIN in a row is the one that tells the user; the battery can be said while frozen.
    expect((await ask('POST', '/api/unlock', { pin: '0000' }, token)).status).toBe(400);
    expect(calls).toEqual([]);
    expect((await ask('POST', '/api/unlock', { pin: '0000' }, token)).status).toBe(400);
    expect(calls).toEqual(['alert:pin:3']);
    calls.length = 0;
    expect((await ask('POST', '/api/power?level=37&charging=0', undefined, token)).status).toBe(200);
    expect((await ask('POST', '/api/power?level=37', undefined)).status).toBe(403);
    expect((await ask('POST', '/api/unlock', { pin: '4821' }, token)).status).toBe(200);
    expect((await ask('POST', '/api/sync', undefined, token)).status).toBe(200);
    expect(calls).toEqual(['sync']);
    // A test alert is asked for from the open panel only (it was refused above, frozen).
    expect((await ask('POST', '/api/test-alert', undefined, token)).status).toBe(200);
    expect(calls).toEqual(['sync', 'alert:test:']);
    expect(fs.readFileSync(path.join(here, '.panel-lock'), 'utf8')).not.toContain('4821');
  });
});

// The panel's alerts are decided by one function inside the page: run from the block between the ALERTS markers.
interface Alert { id: string; tone: 'bad' | 'warn'; who: string; text: string }
const alertsBlock = /\/\/ ALERTS-START[^\n]*\n([\s\S]*?)\/\/ ALERTS-END/.exec(source)?.[1] ?? '';
type Watch = (list: Alert[], now: number, quiet?: boolean) => null | { kind: string; tone: string; items: string[] };
const { alertsOf, createAlertWatch, pinAlertDue, createAwayNote, quietAt, checkSettings } = vm.runInNewContext(`${alertsBlock}\n({ alertsOf, createAlertWatch, pinAlertDue, createAwayNote, quietAt, checkSettings });`, {}) as {
  quietAt: (hour: number, spec: unknown) => boolean;
  checkSettings: (raw: unknown) => { quiet?: string; weather?: string; warn?: number; bad?: number };
  createAwayNote: (o: { bootAt: number; uptime: number }) => { tick(now: number): void; failed(now: number, status: number): void; worked(now: number): void; why(now: number): string };
  alertsOf: (state: unknown, env: Record<string, unknown>) => Alert[];
  createAlertWatch: (opts?: { hold?: number; gap?: number }) => Watch;
  pinAlertDue: (wrong: number) => boolean;
};

describe('device bot: the colour of the screen', () => {
  const now = 10_000_000;
  const calm = { now, down: false, online: true, battery: { level: 80, charging: true } };
  const market = (id: string, over = {}) => ({ id, name: id, open: true, agents: { halted: false, main: [{ id: 'news', enabled: true, failed: false }], ...over } });
  const fine = () => ({
    wa: 'ready', maaiAt: now - 5000, maaiError: '', queue: 0, startedAt: now - 600_000, boardAt: now - 5000,
    budget: { max: 30, first: 10, spent: 2, paused: false, needsApproval: false },
    device: { cpu: 20, mem: 60, disk: 50 },
    board: { health: { status: 'ok', checks: [{ id: 'db', name: 'القاعدة', status: 'ok' }, { id: 'x', name: 'اختياري', status: 'off' }] }, markets: [market('sa'), market('crypto')], site: { configured: true, ok: true } },
  });

  it('is green when everything works', () => {
    expect(alertsOf(fine(), calm)).toEqual([]);
  });

  it('turns red for what stops the work, and names the picture it belongs to', () => {
    expect(alertsOf({ ...fine(), wa: 'lost' }, calm)).toEqual([{ id: 'wa', tone: 'bad', who: 'wa', text: expect.stringContaining('انفصل') }]);
    expect(alertsOf({ ...fine(), wa: 'link' }, calm)[0]).toMatchObject({ tone: 'bad', who: 'wa' });
    expect(alertsOf({ ...fine(), maaiError: 'MAAI 502' }, calm)[0]).toMatchObject({ tone: 'bad', who: '' });
    expect(alertsOf({ ...fine(), budget: { max: 30, first: 10, spent: 26, paused: true, needsApproval: true } }, calm)[0]).toMatchObject({ tone: 'bad', who: 'wa', text: expect.stringContaining('موافقتك') });
    const halted = { ...fine(), board: { ...fine().board, markets: [market('sa'), market('crypto', { halted: true })] } };
    expect(alertsOf(halted, calm)).toEqual([{ id: 'desk:crypto', tone: 'bad', who: 'crypto', text: expect.any(String) }]);
    expect(alertsOf(fine(), { ...calm, online: false })[0]).toMatchObject({ tone: 'bad' });
    expect(alertsOf(fine(), { ...calm, battery: { level: 14, charging: false } })).toMatchObject([{ id: 'battery:15', tone: 'bad', text: expect.stringContaining('14%') }]);
    expect(alertsOf(null, { ...calm, down: true })).toMatchObject([{ tone: 'bad', who: 'wa' }]);
  });

  it('turns yellow for what only needs a look', () => {
    const tones = (state: unknown, env = calm) => alertsOf(state, env).map((a) => a.tone);
    expect(tones({ ...fine(), wa: 'starting' })).toEqual(['warn']);
    expect(tones({ ...fine(), queue: 12 })).toEqual(['warn']);
    expect(tones({ ...fine(), queue: 3 })).toEqual([]);
    expect(tones({ ...fine(), maaiAt: now - 4 * 60_000 })).toEqual(['warn']);
    expect(tones({ ...fine(), budget: { max: 30, first: 10, spent: 11, paused: false } })).toEqual(['warn']);
    expect(alertsOf({ ...fine(), device: { cpu: 99, mem: 95, disk: 91 } }, calm).map((a) => `${a.id}:${a.tone}`)).toEqual(['disk:warn', 'mem:warn', 'cpu:warn']);
    expect(tones({ ...fine(), device: { cpu: null, mem: null, disk: 97 } })).toEqual(['bad']);
    expect(alertsOf(fine(), { ...calm, battery: { level: 49, charging: false } })).toMatchObject([{ id: 'battery:50', tone: 'warn' }]);
    expect(alertsOf(fine(), { ...calm, battery: { level: 15, charging: false } })).toMatchObject([{ id: 'battery:50', tone: 'warn' }]);
    // Above half it is green, charger or not.
    expect(alertsOf(fine(), { ...calm, battery: { level: 50, charging: false } })).toEqual([]);
    expect(alertsOf(fine(), { ...calm, battery: { level: 80, charging: false } })).toEqual([]);
    expect(tones(fine(), { ...calm, battery: { level: 5, charging: true } })).toEqual([]);
    expect(tones({ ...fine(), boardAt: now - 10 * 60_000 })).toEqual(['warn']);
    const failed = { ...fine(), board: { ...fine().board, markets: [market('sa', { main: [{ id: 'news', enabled: true, failed: true }] })] } };
    expect(alertsOf(failed, calm)).toMatchObject([{ tone: 'warn', who: 'sa' }]);
  });

  it('puts red before yellow, and names MAAI\'s failing checks', () => {
    const state = { ...fine(), queue: 20, wa: 'lost', board: { ...fine().board, health: { status: 'fail', checks: [{ id: 'a', name: 'التقويم', status: 'warn' }, { id: 'db', name: 'القاعدة', status: 'fail' }] } } };
    const got = alertsOf(state, calm);
    expect(got.map((a) => a.tone)).toEqual(['bad', 'bad', 'warn', 'warn']);
    expect(got[1].text).toContain('القاعدة');
  });

  it('a frozen screen still gets what the colours need, and never the linking picture', () => {
    const out = frozenState({ ...fine(), host: 'MY-PC', code: 'ABCD1234', qr: '█▀▄', lines: [], health: null, weather: { temp: 20 } }) as unknown as Record<string, unknown>;
    expect(out.qr).toBe('');
    expect(out.device).toEqual({ cpu: 20, mem: 60, disk: 50 });
    expect(out.weather).toEqual({ temp: 20 });
    expect(alertsOf({ ...out, wa: 'lost' }, calm)[0]).toMatchObject({ tone: 'bad', who: 'wa' });
  });
});

describe('device bot: what is worth a WhatsApp message', () => {
  const M = 60_000;
  const a = (id: string, tone: 'bad' | 'warn' = 'bad', text = id): Alert => ({ id, tone, who: '', text });

  it('waits a minute and a half, so a restart or an update passes without a message', () => {
    const watch = createAlertWatch();
    expect(watch([a('wa')], 0)).toBeNull();
    expect(watch([a('wa')], M)).toBeNull();
    expect(watch([], 1.2 * M)).toBeNull();
    expect(watch([], 20 * M)).toBeNull(); // nothing was told, so nothing to take back
    expect(watch([a('wa')], 30 * M)).toBeNull();
    expect(watch([a('wa')], 31.5 * M)).toEqual({ kind: 'status', tone: 'bad', items: ['wa'] });
  });

  it('tells a thing once, gathers what is due, and keeps messages ten minutes apart', () => {
    const watch = createAlertWatch();
    watch([a('wa'), a('queue', 'warn')], 0);
    expect(watch([a('wa'), a('queue', 'warn')], 2 * M)).toEqual({ kind: 'status', tone: 'bad', items: ['wa', 'queue'] });
    expect(watch([a('wa'), a('queue', 'warn'), a('disk', 'warn')], 3 * M)).toBeNull();
    expect(watch([a('wa'), a('queue', 'warn'), a('disk', 'warn')], 8 * M)).toBeNull(); // due, but too soon after the last
    expect(watch([a('wa'), a('queue', 'warn'), a('disk', 'warn')], 12 * M)).toEqual({ kind: 'status', tone: 'warn', items: ['disk'] });
    expect(watch([a('wa'), a('queue', 'warn'), a('disk', 'warn')], 60 * M)).toBeNull();
  });

  it('says again when yellow turns red, and once when all is well again', () => {
    const watch = createAlertWatch();
    watch([a('battery', 'warn')], 0);
    expect(watch([a('battery', 'warn')], 2 * M)?.tone).toBe('warn');
    watch([a('battery', 'bad')], 3 * M);
    expect(watch([a('battery', 'bad')], 13 * M)?.tone).toBe('bad');
    expect(watch([], 14 * M)).toBeNull();
    expect(watch([], 24 * M)).toEqual({ kind: 'status', tone: 'good', items: [] });
    expect(watch([], 60 * M)).toBeNull();
    watch([a('battery', 'warn')], 61 * M);
    expect(watch([a('battery', 'warn')], 63 * M)?.tone).toBe('warn'); // a new time is told again
  });

  it('leaves out the WhatsApp AI limit (MAAI tells it) and MAAI not answering (every update passes that way)', () => {
    const watch = createAlertWatch();
    watch([a('budget'), a('maai'), a('board', 'warn')], 0);
    expect(watch([a('budget'), a('maai'), a('board', 'warn')], 5 * M)).toBeNull();
    expect(watch([], 30 * M)).toBeNull(); // so no "all is well again" either
  });

  it('tells a battery running down twice: under half (yellow), then under 15% (red)', () => {
    const watch = createAlertWatch({ hold: 0, gap: 0 });
    const at = (level: number, t: number) => watch(alertsOf(null, { now: t, down: false, online: true, battery: { level, charging: false } }), t);
    expect(at(80, 1)).toBeNull();
    expect(at(49, 2)?.tone).toBe('warn');
    expect(at(30, 3)).toBeNull();
    expect(at(14, 4)).toMatchObject({ tone: 'bad', items: [expect.stringContaining('14%')] });
    expect(at(9, 5)).toBeNull();
  });

  it('tells of wrong PINs from the third in a row, then every fifth', () => {
    expect([1, 2, 3, 4, 5, 6, 9, 10, 15].filter(pinAlertDue)).toEqual([3, 5, 10, 15]);
    const { lock } = make();
    lock.lock('4821');
    lock.unlock('0000');
    lock.unlock('0000');
    expect((lock as unknown as { wrong(): number }).wrong()).toBe(2);
    lock.unlock('0000');
    expect(pinAlertDue((lock as unknown as { wrong(): number }).wrong())).toBe(true);
  });
});

describe('device bot: starting with Windows', () => {
  it('carries on without a window only when the panel is there to be its screen', () => {
    expect(source.indexOf("process.argv.includes('--hidden')")).toBeGreaterThan(0);
    expect(source.indexOf("process.argv.includes('--hidden')")).toBeLessThan(source.indexOf('const run = () => {'));
    // A program with no window that starts another gets a new empty window for it on Windows: the hidden watcher
    // starts the bot with no window either, and keeps what it prints in bot.log.
    const watcher = source.slice(source.indexOf("const hidden = process.env.MAAI_HIDDEN === '1';"), source.indexOf('// ---------- Settings'));
    expect(watcher).toContain("hidden ? { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true } : { stdio: 'inherit' }");
    expect(watcher).toContain("path.join(HERE, 'bot.log')");
    expect(source).toContain("windowsHide: true, env: { ...process.env, MAAI_HIDDEN: '1' }");
    expect(source).toMatch(/detached: true, stdio: 'ignore', windowsHide: true, env: \{ \.\.\.process\.env, MAAI_HIDDEN: '1' \} \}\)\.unref\(\);\n {2}process\.exit\(0\);/);
    expect(source).toMatch(/const hidden = !on\(process\.env\.SHOW_WINDOW\) && !\/\^\(off\|no\|false\|0\)\$\/i\.test\(process\.env\.PANEL_OPEN \?\? ''\);/);
  });
});

describe('device bot: the settings changed from the panel', () => {
  it('keeps each part that is right, tidied', () => {
    expect({ ...checkSettings({ quiet: ' 22 - 6 ', weather: '21.54, 39.17, جدة', warn: 40, bad: 10 }) }).toEqual({ quiet: '22-6', weather: '21.54,39.17,جدة', warn: 40, bad: 10 });
    expect({ ...checkSettings({ quiet: 'off', weather: 'off' }) }).toEqual({ quiet: 'off', weather: 'off' });
  });

  it('leaves out a part that is not right, so nothing odd is ever saved', () => {
    for (const quiet of ['7-7', '24-3', '3-99', 'night', '', 5, null]) expect(checkSettings({ quiet })).not.toHaveProperty('quiet');
    for (const weather of ['', 'here', '91,10,x', '10,181,x', ',,x', '10', 7]) expect(checkSettings({ weather })).not.toHaveProperty('weather');
    for (const [warn, bad] of [[50, 50], [15, 50], [50, 4], [96, 15], [50.5, 15], ['50', '15'], [50, undefined]]) expect(checkSettings({ warn, bad })).not.toHaveProperty('warn');
    for (const raw of [null, undefined, 'x', 3]) expect({ ...checkSettings(raw) }).toEqual({});
  });

  it('takes marks out of a place name and cuts it short', () => {
    const out = checkSettings({ weather: `24.7,46.6,<b>"x"&'y'</b>${'ا'.repeat(60)}` }).weather ?? '';
    expect(out).not.toMatch(/[<>"'&]/);
    expect(out.split(',')[2].length).toBeLessThanOrEqual(30);
  });

  it('moves the battery limits of the alerts, and keeps 50 and 15 when none are given', () => {
    const calm = { now: Date.now(), down: true, online: true };
    const at = (level: number, limits?: unknown) => alertsOf(null, { ...calm, limits, battery: { level, charging: false } }).filter((a) => a.id.startsWith('battery')).map((a) => a.tone);
    expect([at(60), at(49), at(14)]).toEqual([[], ['warn'], ['bad']]);
    expect([at(49, { warn: 30, bad: 10 }), at(29, { warn: 30, bad: 10 }), at(9, { warn: 30, bad: 10 })]).toEqual([[], ['warn'], ['bad']]);
    expect(at(49, {})).toEqual(['warn']);
  });

  it('is refused on a frozen screen, takes a short body only, and is kept beside the bot and out of git', () => {
    const frozen = source.indexOf("if (screenLock.locked()) return send(423");
    expect(frozen).toBeGreaterThan(0);
    expect(source.indexOf("url.pathname === '/api/settings'")).toBeGreaterThan(frozen);
    expect(source).toMatch(/if \(text\.length <= 400\) text \+= chunk;/);
    expect(source).toMatch(/asked\.some\(\(k\) => !\(k in good\)\)\) return null;/);
    expect(fs.readFileSync(new URL('../device-bot/.gitignore', import.meta.url), 'utf8')).toContain('.panel-settings');
    expect(frozenState({ board: null, lines: [], settings: { quiet: '23-7' } })).toMatchObject({ settings: null });
  });
});

describe('device bot: the quiet hours', () => {
  const M = 60_000;
  const warn: Alert = { id: 'battery:50', tone: 'warn', who: '', text: 'بطارية الجهاز 40% بدون شاحن' };
  const bad: Alert = { id: 'wa', tone: 'bad', who: '', text: 'واتساب مفصول' };

  it('knows the night from the day, across midnight or not, and is never on for anything unreadable', () => {
    expect([22, 23, 0, 3, 6, 7, 12].map((h) => quietAt(h, '23-7'))).toEqual([false, true, true, true, true, false, false]);
    expect([0, 1, 5, 6, 23].map((h) => quietAt(h, '1-6'))).toEqual([false, true, true, false, false]);
    for (const spec of ['', 'off', '7-7', 'night', undefined]) expect(quietAt(3, spec)).toBe(false);
  });

  it('holds a yellow one for the morning and lets a red one through', () => {
    const watch = createAlertWatch();
    expect(watch([warn], 0, true)).toBeNull();
    expect(watch([warn], 5 * M, true)).toBeNull();
    // Red is told at night, alone: the yellow one still waits.
    expect(watch([warn, bad], 6 * M, true)).toBeNull();
    expect(watch([warn, bad], 8 * M, true)).toEqual({ kind: 'status', tone: 'bad', items: [bad.text] });
    // Morning: the yellow one is still there, so it is told now.
    expect(watch([warn], 30 * M, false)).toEqual({ kind: 'status', tone: 'warn', items: [warn.text] });
  });

  it('says nothing in the morning about a yellow one that went away in the night', () => {
    const watch = createAlertWatch();
    expect(watch([warn], 0, true)).toBeNull();
    expect(watch([warn], 5 * M, true)).toBeNull();
    expect(watch([], 6 * M, true)).toBeNull();
    expect(watch([], 60 * M, false)).toBeNull();
  });

  it('says all is well at night only after a red one, and otherwise in the morning', () => {
    const red = createAlertWatch();
    expect(red([bad], 0, true)).toBeNull();
    expect(red([bad], 2 * M, true)?.tone).toBe('bad');
    expect(red([], 20 * M, true)).toBeNull();
    expect(red([], 22 * M, true)).toEqual({ kind: 'status', tone: 'good', items: [] });
    const yellow = createAlertWatch();
    expect(yellow([warn], 0, false)).toBeNull();
    expect(yellow([warn], 2 * M, false)?.tone).toBe('warn');
    expect(yellow([], 20 * M, true)).toBeNull();
    expect(yellow([], 22 * M, true)).toBeNull();
    expect(yellow([], 40 * M, false)).toEqual({ kind: 'status', tone: 'good', items: [] });
  });
});

describe('device bot: what kept it away from MAAI', () => {
  const M = 60_000;
  it('says it was started again, with the computer or by itself, for its first minutes only', () => {
    expect(createAwayNote({ bootAt: 0, uptime: 120 }).why(M)).toBe('reboot');
    expect(createAwayNote({ bootAt: 0, uptime: 86_400 }).why(M)).toBe('restart');
    const note = createAwayNote({ bootAt: 0, uptime: 86_400 });
    for (let t = 0; t <= 10 * M; t += 15_000) note.tick(t);
    expect(note.why(10 * M)).toBe('');
  });

  it('knows a sleep by its clock jumping, even before its own timer has noticed', () => {
    const note = createAwayNote({ bootAt: 0, uptime: 86_400 });
    for (let t = 0; t <= 10 * M; t += 15_000) note.tick(t);
    expect(note.why(40 * M)).toBe('sleep');
    note.tick(40 * M);
    expect(note.why(41 * M)).toBe('sleep');
    for (let t = 40 * M; t <= 50 * M; t += 15_000) note.tick(t);
    expect(note.why(50 * M)).toBe('');
  });

  it('tells the network from MAAI answering with errors, and forgets a single failed request', () => {
    const note = createAwayNote({ bootAt: 0, uptime: 86_400 });
    const calm = (from: number, to: number) => { for (let t = from; t <= to; t += 15_000) note.tick(t); };
    calm(0, 10 * M);
    note.failed(10 * M, 0);
    note.worked(10 * M + 5_000);
    expect(note.why(10 * M + 6_000)).toBe('');
    note.failed(11 * M, 0);
    calm(11 * M, 15 * M);
    expect(note.why(15 * M)).toBe('network');
    note.worked(15 * M);
    expect(note.why(16 * M)).toBe('network');
    calm(15 * M, 20 * M);
    expect(note.why(20 * M)).toBe('');
    note.failed(20 * M, 502);
    calm(20 * M, 23 * M);
    expect(note.why(23 * M)).toBe('maai');
  });
});
