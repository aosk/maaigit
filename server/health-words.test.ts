import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Lang } from '../shared/types';

vi.hoisted(() => {
  Object.assign(process.env, {
    MAAI_DATA_DIR: '/tmp/claude-0/health-words-data',
    MAAI_DATA_FILE: '/tmp/claude-0/health-words-data/store.json',
    MAAI_TRADING_FILE: '/tmp/claude-0/health-words-data/trading.json',
    ASANA_TOKEN: '',
    GMAIL_USER: '',
    GMAIL_APP_PASSWORD: '',
    GOOGLE_CALENDAR_ICS_URL: '',
    TWILIO_ACCOUNT_SID: '',
  });
});

type Text = { title: string; body: string };
const told = vi.hoisted(() => [] as ((lang: Lang) => Text)[]);
vi.mock('./ai/claude.js', async (original) => ({ ...(await original<typeof import('./ai/claude')>()), client: {}, create: vi.fn() }));
vi.mock('./notify.js', async (original) => ({
  ...(await original<typeof import('./notify')>()),
  alertHealth: vi.fn(async (_key: string, text: (lang: Lang) => Text) => {
    told.push(text);
  }),
}));

import { createKey } from './bot';
import { healthReport, watchHealth } from './health';
import { agoAr, daysAr, made, say, spanAr } from './health-words';
import { failed, ok, resetSignals } from './signals';
import { state } from './store';

const ARABIC = /[\u0600-\u06FF]/;
/** English words a translated line must not keep (names of products, settings and units stay as they are). */
const LEFT_IN_ENGLISH = /\b(the|and|not|last|ago|never|since|failed|worked|check|connected|running|saved)\b/i;
const check = (id: string) => healthReport().checks.find((c) => c.id === id)!;

beforeEach(() => {
  resetSignals();
  told.length = 0;
  state.bot = { commands: [] };
  state.replyMode = 'smart';
});

describe('the words of the health checks', () => {
  it('counts time the way Arabic does: one, two, a few, many', () => {
    expect([0, 1_000, 2_000, 5_000, 40_000].map(spanAr)).toEqual(['لحظة', 'ثانية', 'ثانيتين', '5 ثواني', '40 ثانية']);
    expect([2 * 60_000, 9 * 60_000, 45 * 60_000].map(spanAr)).toEqual(['دقيقتين', '9 دقايق', '45 دقيقة']);
    expect([2 * 3_600_000, 5 * 3_600_000, 30 * 3_600_000].map(spanAr)).toEqual(['ساعتين', '5 ساعات', '30 ساعة']);
    expect([1, 2, 7, 14].map(daysAr)).toEqual(['يوم', 'يومين', '7 أيام', '14 يوم']);
    expect(spanAr(3 * 86_400_000)).toBe('3 أيام');
    const now = Date.parse('2026-01-01T12:00:00Z');
    expect(agoAr('2026-01-01T11:50:00Z', now)).toBe('قبل 10 دقايق');
    expect(agoAr(undefined, now)).toBe('ولا مرة');
  });

  it('keeps both languages on a check, and no Arabic fix where there is no fix', () => {
    expect(made('x', 'X', 'ok', say('Fine.', 'تمام.'))).toEqual({ id: 'x', name: 'X', status: 'ok', detail: 'Fine.', fix: undefined, ar: { detail: 'تمام.', fix: undefined } });
    expect(made('x', 'X', 'warn', say('Old.', 'قديم.'), say('Renew it.', 'جدده.')).ar).toEqual({ detail: 'قديم.', fix: 'جدده.' });
  });

  it('says every check in Arabic, with no English sentence left in it', () => {
    createKey();
    state.bot.lastSeen = new Date(Date.now() - 10 * 60_000).toISOString();
    failed('claude', '529: overloaded');
    const checks = healthReport().checks;
    expect(checks.length).toBeGreaterThan(8);
    for (const c of checks) {
      expect(c.ar?.detail, c.id).toMatch(ARABIC);
      if (c.fix) expect(c.ar?.fix, c.id).toMatch(ARABIC);
      else expect(c.ar?.fix, c.id).toBeUndefined();
      // What a service itself said (an error) is kept as it came, so only look before it.
      const own = `${c.ar!.detail.split(': ')[0]} ${c.ar!.fix ?? ''}`;
      expect(own, c.id).not.toMatch(LEFT_IN_ENGLISH);
    }
  });

  it('keeps the numbers and the service’s own error in the Arabic line', () => {
    failed('claude', '402: Your credit balance is too low');
    expect(check('claude').ar).toEqual({ detail: expect.stringMatching(/^آخر طلب لـClaude: فشل قبل .+: 402: Your credit balance is too low$/), fix: 'أضف رصيد من console.anthropic.com ← Billing.' });
    ok('claude', 1200);
    expect(check('claude').ar!.detail).toMatch(/^آخر طلب لـClaude: تمام قبل .+ \(1\.2 ث\)\. مرات الفشل من يوم اشتغل الخادم: 1\.$/);
    createKey();
    state.bot.lastSeen = new Date().toISOString();
    state.bot.version = 'old-one';
    expect(check('bot').ar).toMatchObject({ detail: expect.stringContaining('النسخة old-one (الأحدث '), fix: expect.stringContaining('npm start') });
    state.replyMode = 'off';
    expect(check('replies').ar!.detail).toBe('مطفي من التحكم.');
    // Three sends in a row refused: a warning, whatever the reply mode, saying until when it waits.
    const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
    state.bot.commands = [9, 6, 2].map((m, i) => ({ id: `f${i}`, kind: 'reply' as const, phone: '966500000001', text: 'x', automatic: true, status: 'failed' as const, createdAt: at(m + 1), finishedAt: at(m), result: 'Timed out' }));
    expect(check('replies')).toMatchObject({ status: 'warn', detail: expect.stringMatching(/^Paused until \d\d:\d\d: three sends in a row failed/), ar: { detail: expect.stringMatching(/^متوقفة لين \d\d:\d\d: ثلاث رسائل/), fix: expect.stringContaining('الواتساب') } });
    state.bot.commands = [];
  });

  it('writes the alert in the phone’s language', async () => {
    await watchHealth(); // learns the starting point
    failed('claude', '529: overloaded');
    await watchHealth();
    ok('claude');
    await watchHealth();
    expect(told).toHaveLength(2);
    expect(told[0]('en')).toEqual({ title: 'Claude AI stopped working', body: expect.stringMatching(/^Last request to Claude failed .+: 529: overloaded$/) });
    expect(told[0]('ar')).toEqual({ title: 'Claude AI: توقف', body: expect.stringMatching(/^آخر طلب لـClaude: فشل قبل .+: 529: overloaded$/) });
    expect(told[1]('ar').body).toMatch(/^آخر طلب لـClaude: تمام قبل /);
    expect(told[1]('en').body).toMatch(/^Last request to Claude worked /);
  });
});
