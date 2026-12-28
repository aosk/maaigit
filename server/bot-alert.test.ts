import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, { MAAI_DATA_DIR: '/tmp/claude-0/bot-alert-data', MAAI_DATA_FILE: '/tmp/claude-0/bot-alert-data/store.json', MAAI_PASSWORD: 'bot-alert-pass' });
});
import { createKey } from './bot';
import { type BotAlert, botAlertsNote, botAlertText, noteAway, readBotAlert, resetBotAlerts, tellBotAlert, watchBotAway } from './bot-alert';
import { resetBotLimits } from './routes/bot';
import { listen, raw } from './security/helpers';
import { createInnerApp, createOnlineSite } from './site';
import { state } from './store';

const NOW = Date.parse('2026-12-28T13:00:00Z');
const sent = () => state.bot.commands.filter((c) => c.tag === 'self');
let key = '';
let site: Awaited<ReturnType<typeof listen>>;
beforeAll(async () => {
  site = await listen(createOnlineSite(createInnerApp(), { password: 'correct-horse-battery', secret: 'test-secret' }));
});
afterAll(() => site.close());

beforeEach(() => {
  state.bot = { commands: [] };
  state.alerts = [];
  state.teamSettings = { ...state.teamSettings, alertPhone: '966500000001' };
  resetBotAlerts();
  key = createKey();
  resetBotLimits();
});

describe('alerts from the bot panel to the alert number', () => {
  it('writes the message itself from the facts the bot sends', () => {
    const first = () => 0;
    expect(botAlertText({ kind: 'pin', count: 3, wa: true }, NOW, first)).toMatch(/^🔒 .*محاولات خاطئة/);
    expect(botAlertText({ kind: 'status', tone: 'bad', items: ['واتساب انفصل', 'قرص الجهاز ممتلئ 97%'], wa: true }, NOW, first)).toMatch(/^🔴 شاشة المراقبة صارت حمراء \(.+\):\n• واتساب انفصل\n• قرص الجهاز ممتلئ 97%$/);
    expect(botAlertText({ kind: 'status', tone: 'warn', items: ['معي متأخر بالرد'], wa: true }, NOW, first)).toMatch(/^🟡 .*: معي متأخر بالرد\.$/);
    expect(botAlertText({ kind: 'status', tone: 'good', items: [], wa: true }, NOW, first)).toMatch(/^🟢/);
    expect(botAlertText({ kind: 'errors', count: 1, last: 'Delivery failed', wa: true }, NOW, first)).toMatch(/^⚠️ خطأ في بوت الواتساب.*\nآخرها: «Delivery failed»$/s);
    expect(botAlertText({ kind: 'test', wa: true }, NOW, first)).toMatch(/^🔔 .*تجريبي/);
  });

  it('is worded differently from one time to the next, and always says what it is about', () => {
    const rnd = (n: number) => Math.floor(Math.random() * n);
    const kinds: BotAlert[] = [{ kind: 'status', tone: 'bad', items: ['واتساب انفصل'], wa: true }, { kind: 'pin', count: 4, wa: true }, { kind: 'test', wa: true }, { kind: 'status', tone: 'good', items: [], wa: true }];
    for (const alert of kinds) {
      const seen = new Set<string>();
      for (let i = 0; i < 80; i += 1) seen.add(botAlertText(alert, NOW, rnd));
      expect(seen.size, alert.kind).toBeGreaterThan(8);
    }
    for (let i = 0; i < 40; i += 1) {
      const text = botAlertText({ kind: 'status', tone: 'bad', items: ['واتساب انفصل', 'القرص ممتلئ'], wa: true }, NOW, rnd);
      expect(text.startsWith('🔴')).toBe(true);
      expect(text).toContain('واتساب انفصل');
      expect(text).toContain('القرص ممتلئ');
    }
  });

  it('refuses anything that is not one of its three kinds, and trims what it takes', () => {
    for (const bad of [null, {}, { kind: 'text', text: 'hi' }, { kind: 'pin', count: 0 }, { kind: 'pin', count: '3' }, { kind: 'status', tone: 'bad', items: [] }, { kind: 'status', tone: 'red', items: ['x'] }, { kind: 'errors', count: -1 }]) expect(readBotAlert(bad)).toBeNull();
    const got = readBotAlert({ kind: 'status', tone: 'bad', items: ['a\nb\u0000c', 7, 'x'.repeat(500), '1', '2', '3', '4', '5'] });
    expect(got).toMatchObject({ kind: 'status', items: ['a b c', 'x'.repeat(120), '1', '2', '3', '4'] });
  });

  it('goes to the alert number on WhatsApp', async () => {
    expect(await tellBotAlert({ kind: 'pin', count: 3 }, NOW)).toBe('whatsapp');
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatchObject({ phone: '966500000001', kind: 'reply', automatic: true });
    expect(sent()[0].text).not.toContain('MAAI'); // no fixed header: it reads as written, not stamped
    expect(sent()[0].text).toContain('🔒');
  });

  it('goes to the phones instead when WhatsApp on the computer is down, or no alert number is set', async () => {
    expect(await tellBotAlert({ kind: 'status', tone: 'bad', items: ['واتساب انفصل'], wa: false }, NOW)).toBe('push');
    state.teamSettings = { ...state.teamSettings, alertPhone: undefined };
    expect(await tellBotAlert({ kind: 'errors', count: 2, last: 'x' }, NOW)).toBe('push');
    expect(sent()).toHaveLength(0);
    expect(state.alerts).toHaveLength(2);
    expect(state.alerts[1].body).toContain('واتساب انفصل');
  });

  it('holds back after thirty in a day', async () => {
    for (let i = 0; i < 30; i += 1) expect(await tellBotAlert({ kind: 'pin', count: 3 }, NOW + i)).toBe('whatsapp');
    expect(await tellBotAlert({ kind: 'pin', count: 3 }, NOW + 100)).toBe('held');
    expect(await tellBotAlert({ kind: 'pin', count: 3 }, NOW + 25 * 3_600_000)).toBe('whatsapp');
    expect(sent()).toHaveLength(31);
  });

  it('is a door only the device key opens', async () => {
    const post = (body: unknown, auth?: string) => raw(site.port, 'POST', '/bot/v1/alert', { headers: auth ? { authorization: `Bearer ${auth}` } : {}, body: JSON.stringify(body) });
    expect((await post({ kind: 'pin', count: 3 })).status).toBe(401);
    expect((await post({ kind: 'nonsense' }, key)).status).toBe(400);
    // The alert number, for the notice the bot sends by itself when MAAI is the thing that is down.
    const owner = (auth?: string) => raw(site.port, 'GET', '/bot/v1/owner', { headers: auth ? { authorization: `Bearer ${auth}` } : {} });
    expect((await owner()).status).toBe(401);
    expect((await owner(key)).json()).toEqual({ alertPhone: '966500000001' });
    // What kept it away comes in a header of any request with the key.
    state.bot.lastSeen = new Date(Date.now() - 400_000).toISOString();
    expect(await watchBotAway(Date.now(), Date.now() - 3_600_000)).toBe('away');
    expect((await raw(site.port, 'GET', '/bot/v1/owner', { headers: { authorization: `Bearer ${key}`, 'x-bot-away': 'sleep' } })).status).toBe(200);
    expect(await watchBotAway()).toBe('back');
    expect(sent().at(-1)!.text).toContain('الجهاز دخل وضع السكون');
    expect((await post({ kind: 'test' }, key)).json()).toEqual({ sent: 'whatsapp' });
    const ok = await post({ kind: 'pin', count: 4 }, key);
    expect(ok.status).toBe(200);
    expect(ok.json()).toEqual({ sent: 'whatsapp' });
    expect(sent()).toHaveLength(3); // the note that it is back, the test alert and this one
  });

  it('notices by itself that the computer went silent, and says when it is back', async () => {
    const first = () => 0;
    const up = NOW - 3_600_000;
    state.bot.lastSeen = new Date(NOW).toISOString();
    expect(await watchBotAway(NOW + 60_000, up, first)).toBeUndefined();
    // Three minutes without a word: the phones are told (WhatsApp goes through that computer), once.
    expect(await watchBotAway(NOW + 200_000, up, first)).toBe('away');
    expect(state.alerts.map((a) => a.body).join()).toContain('انقطع');
    expect(sent()).toHaveLength(0);
    expect(await watchBotAway(NOW + 400_000, up, first)).toBeUndefined();
    // Heard again: said on WhatsApp, with how long it was away.
    state.bot.lastSeen = new Date(NOW + 600_000).toISOString();
    expect(await watchBotAway(NOW + 610_000, up, first)).toBe('back');
    expect(sent()).toHaveLength(1);
    expect(sent()[0].text).toMatch(/^🟢 رجع الكمبيوتر.*١٠ دقايق\.$/);
    expect(await watchBotAway(NOW + 640_000, up, first)).toBeUndefined();
  });

  it('says why the computer was away when the bot tells it, and lets the assistant answer "why?"', async () => {
    const first = () => 0;
    const up = NOW - 3_600_000;
    expect(botAlertsNote(NOW)).toBe('');
    state.bot.lastSeen = new Date(NOW).toISOString();
    expect(await watchBotAway(NOW + 200_000, up, first)).toBe('away');
    // Back, and its first request says what kept it: anything else in that header is ignored.
    noteAway('toString', NOW + 300_000);
    noteAway('network', NOW + 300_000);
    state.bot.lastSeen = new Date(NOW + 300_000).toISOString();
    expect(await watchBotAway(NOW + 310_000, up, first)).toBe('back');
    expect(sent()[0].text).toMatch(/٥ دقايق\. السبب: الشبكة انقطعت عن الجهاز\.$/);
    const note = botAlertsNote(NOW + 320_000);
    expect(note).toContain('رجع الكمبيوتر');
    expect(note).toContain("(5 min). Its cause, as the bot itself reported when it came back: the computer's network was down.");
    // A reason from long before the return is not taken for this silence's.
    state.bot.lastSeen = new Date(NOW + 400_000).toISOString();
    noteAway('sleep', NOW + 400_000);
    expect(await watchBotAway(NOW + 600_000, up, first)).toBe('away');
    state.bot.lastSeen = new Date(NOW + 1_200_000).toISOString();
    expect(await watchBotAway(NOW + 1_210_000, up, first)).toBe('back');
    expect(sent()[1].text).not.toContain('السبب');
    expect(botAlertsNote(NOW + 1_220_000)).toContain('not reported');
  });

  it('does not take an update of MAAI for a silent computer, nor a bot that never connected', async () => {
    state.bot.lastSeen = new Date(NOW - 10 * 60_000).toISOString();
    // The server itself started a minute ago: the silence is counted from then.
    expect(await watchBotAway(NOW, NOW - 60_000)).toBeUndefined();
    expect(await watchBotAway(NOW + 3 * 60_000, NOW - 60_000)).toBe('away');
    resetBotAlerts();
    state.bot = { commands: [] };
    expect(await watchBotAway(NOW + 3_600_000, NOW - 3_600_000)).toBeUndefined();
  });
});
