import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, { MAAI_DATA_DIR: '/tmp/claude-0/budget-data', MAAI_DATA_FILE: '/tmp/claude-0/budget-data/store.json', TWILIO_ACCOUNT_SID: '', TWILIO_AUTH_TOKEN: '', TWILIO_WHATSAPP_FROM: '', MAAI_PASSWORD: 'budget-pass' });
});
vi.mock('./notify.js', async (original) => ({ ...(await original<typeof import('./notify')>()), alertBudget: vi.fn(async () => {}) }));

import { alertBudget } from './notify';
import { createKey, resetLink } from './bot';
import { state } from './store';
import { recordUsage } from './usage';
import { approveTopLimit, budgetStatus, checkBudget, whatsappAiAllowed } from './wa-budget';

const NOW = new Date('2026-12-20T09:00:00Z');
/** Sets this month's WhatsApp spend (and some other spend that must not count). */
const spent = (usd: number) => {
  state.usageLog = [
    { day: '2026-12-05', purpose: 'whatsapp', input: 0, cached: 0, output: 0, requests: 3, cost: usd },
    { day: '2026-12-05', purpose: 'chat', input: 0, cached: 0, output: 0, requests: 3, cost: 50 },
    { day: '2026-11-28', purpose: 'whatsapp', input: 0, cached: 0, output: 0, requests: 3, cost: 99 },
  ];
};
const told = () => vi.mocked(alertBudget).mock.calls.map((c) => c[0]);
const selfMessages = () => state.bot.commands.filter((c) => c.tag === 'self').map((c) => c.text);

beforeEach(() => {
  state.waBudget = undefined;
  state.bot = { commands: [] };
  state.teamSettings = { ...state.teamSettings, alertPhone: '966500000001' };
  vi.mocked(alertBudget).mockClear();
  createKey();
  resetLink();
});

describe('the WhatsApp AI limit', () => {
  it('counts only this month\'s WhatsApp spend', () => {
    spent(3.456);
    expect(budgetStatus(NOW)).toMatchObject({ month: '2026-12', spent: 3.46, cap: 25, paused: false, needsApproval: false });
    expect(whatsappAiAllowed(NOW)).toBe(true);
  });

  it('alerts once at $10 and once at $15, on the phones and on WhatsApp', async () => {
    spent(10.2);
    await checkBudget(NOW);
    await checkBudget(NOW);
    expect(told()).toEqual(['wa-budget:2026-12:first']);
    spent(15.5);
    await checkBudget(NOW);
    expect(told()).toEqual(['wa-budget:2026-12:first', 'wa-budget:2026-12:second']);
    expect(selfMessages()).toHaveLength(2);
    expect(selfMessages()[1]).toContain('$15.50');
  });

  it('stops at $25 and asks for approval; approved, it goes on to $30 and stops there', async () => {
    spent(25);
    await checkBudget(NOW);
    expect(budgetStatus(NOW)).toMatchObject({ paused: true, needsApproval: true });
    expect(whatsappAiAllowed(NOW)).toBe(false);
    expect(told()).toContain('wa-budget:2026-12:stop');
    expect(selfMessages().at(-1)).toMatch(/وافق/);

    expect(approveTopLimit(NOW)).toMatchObject({ approved: true, cap: 30, paused: false, needsApproval: false });
    expect(whatsappAiAllowed(NOW)).toBe(true);

    spent(30.01);
    await checkBudget(NOW);
    expect(budgetStatus(NOW)).toMatchObject({ paused: true, needsApproval: false });
    expect(told().at(-1)).toBe('wa-budget:2026-12:max');
  });

  it('starts again next month', () => {
    spent(26);
    approveTopLimit(NOW);
    const next = new Date('2027-01-02T09:00:00Z');
    expect(budgetStatus(next)).toMatchObject({ month: '2027-01', spent: 0, approved: false, cap: 25 });
  });

  it('is checked after every WhatsApp request counted', async () => {
    spent(9.99);
    recordUsage('whatsapp', { input_tokens: 10_000, output_tokens: 1000 }, NOW);
    await vi.waitFor(() => expect(told()).toEqual(['wa-budget:2026-12:first']));
  });
});
