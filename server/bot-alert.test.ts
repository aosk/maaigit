import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, { MAAI_DATA_DIR: '/tmp/claude-0/bot-alert-data', MAAI_DATA_FILE: '/tmp/claude-0/bot-alert-data/store.json', MAAI_PASSWORD: 'bot-alert-pass' });
});
import { createKey } from './bot';
import { type BotAlert, botAlertText, readBotAlert, resetBotAlerts, tellBotAlert } from './bot-alert';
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
    expect((await post({ kind: 'test' }, key)).json()).toEqual({ sent: 'whatsapp' });
    const ok = await post({ kind: 'pin', count: 4 }, key);
    expect(ok.status).toBe(200);
    expect(ok.json()).toEqual({ sent: 'whatsapp' });
    expect(sent()).toHaveLength(2);
  });
});
