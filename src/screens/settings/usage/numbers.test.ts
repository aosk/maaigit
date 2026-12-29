import { describe, expect, it } from 'vitest';
import type { CloudUsage, UsageRow, WhatsAppBudget } from '../../../../shared/types';
import { approvalPercent, barWidth, budgetShare, budgetState, budgetTone, clock, cloudTotals, countedShare, countedTokens, limitUse, mb, sparkLine, thousands, usd, usd2 } from './numbers';

describe('usage numbers: how amounts are written', () => {
  it('writes dollars to the cent under ten and whole from ten up', () => {
    expect(usd(0)).toBe('$0.00');
    expect(usd(9.994)).toBe('$9.99');
    expect(usd(10)).toBe('$10');
    expect(usd(18.4)).toBe('$18');
  });

  it('writes the WhatsApp budget to the cent whatever its size', () => {
    expect(usd2(3.4)).toBe('$3.40');
    expect(usd2(25)).toBe('$25.00');
  });

  it('writes megabytes, and gigabytes from 1024 up', () => {
    expect(mb(511.6)).toBe('512 MB');
    expect(mb(1024)).toBe('1.0 GB');
    expect(mb(1536)).toBe('1.5 GB');
  });

  it('writes tokens in thousands, also under a thousand', () => {
    expect(thousands(0)).toBe('0.0k');
    expect(thousands(1234)).toBe('1.2k');
    expect(thousands(2_500_000)).toBe('2500.0k');
  });

  it('writes the approval rate as a whole percent, and a dash before any card was decided', () => {
    expect(approvalPercent(null)).toBe('—');
    expect(approvalPercent(0)).toBe('0%');
    expect(approvalPercent(0.666)).toBe('67%');
  });

  it('adds up every token MAAI counted: sent, read from the cache and received', () => {
    const row = (input: number, cached: number, output: number): UsageRow => ({ day: '2026-11-02', purpose: 'chat', input, cached, output, requests: 1 });
    expect(countedTokens([])).toBe(0);
    expect(countedTokens([row(100, 50, 10), row(1, 2, 3)])).toBe(166);
  });

  it('writes the time in the app’s language and the asked time zone', () => {
    expect(clock('2026-11-02T09:05:00Z', 'en', 'UTC')).toBe('09:05');
    expect(clock('2026-11-02T09:05:00Z', 'en', 'Asia/Riyadh')).toBe('12:05');
    expect(clock('2026-11-02T09:05:00Z', 'ar', 'Asia/Riyadh')).toBe('١٢:٠٥');
  });
});

describe('usage numbers: the small charts', () => {
  it('draws nothing with fewer than two values', () => {
    expect(sparkLine(undefined, 28)).toBe('');
    expect(sparkLine([5], 28)).toBe('');
  });

  it('spreads the values across the width, the highest at the top and zero at the bottom', () => {
    expect(sparkLine([0, 5, 10], 28)).toBe('0.00,26.00 50.00,14.00 100.00,2.00');
  });

  it('draws a flat line for values that are all zero', () => {
    expect(sparkLine([0, 0], 28)).toBe('0.00,26.00 100.00,26.00');
  });

  it('keeps a bar visible and inside its track', () => {
    expect(barWidth(0)).toBe(2);
    expect(barWidth(41)).toBe(41);
    expect(barWidth(180)).toBe(100);
  });
});

describe('usage numbers: the WhatsApp AI budget', () => {
  const budget = (more: Partial<WhatsAppBudget> = {}): WhatsAppBudget => ({ month: '2026-11', spent: 1, first: 5, second: 8, stop: 10, max: 20, cap: 10, approved: false, paused: false, needsApproval: false, ...more });

  it('says where the month stands', () => {
    expect(budgetState(budget())).toBe('running');
    expect(budgetState(budget({ approved: true, cap: 20 }))).toBe('approved');
    expect(budgetState(budget({ paused: true, needsApproval: true, spent: 10 }))).toBe('needsApproval');
    expect(budgetState(budget({ paused: true, approved: true, spent: 20, cap: 20 }))).toBe('top');
  });

  it('colours the amount by the alert it has passed, and red once stopped', () => {
    expect(budgetTone(budget({ spent: 4.99 }))).toBe('fine');
    expect(budgetTone(budget({ spent: 5 }))).toBe('first');
    expect(budgetTone(budget({ spent: 8 }))).toBe('second');
    expect(budgetTone(budget({ spent: 3, paused: true }))).toBe('stopped');
  });

  it('places amounts along the bar as a share of the top limit, never past its end', () => {
    const b = budget();
    expect(budgetShare(b, 5)).toBe(25);
    expect(budgetShare(b, 20)).toBe(100);
    expect(budgetShare(b, 31)).toBe(100);
  });
});

describe('usage numbers: what Anthropic reports', () => {
  it('shows no rate limit that Anthropic did not report in full', () => {
    expect(limitUse(undefined)).toBeNull();
    expect(limitUse({ limit: 100 })).toBeNull();
    expect(limitUse({ remaining: 10 })).toBeNull();
  });

  it('works out how much of a limit is used, in red over 80%', () => {
    expect(limitUse({ limit: 1000, remaining: 750 })).toEqual({ remaining: 750, limit: 1000, percent: 25, high: false });
    expect(limitUse({ limit: 1000, remaining: 200 })).toMatchObject({ percent: 80, high: false });
    expect(limitUse({ limit: 1000, remaining: 190 })).toMatchObject({ percent: 81, high: true });
  });

  it('never shows less than nothing used or more than all of it, and nothing of a limit of zero', () => {
    expect(limitUse({ limit: 100, remaining: 140 })).toMatchObject({ percent: 0 });
    expect(limitUse({ limit: 100, remaining: -20 })).toMatchObject({ percent: 100, high: true });
    expect(limitUse({ limit: 0, remaining: 0 })).toMatchObject({ percent: 0, high: false });
  });

  const day = (n: number, tokens: number): CloudUsage['days'][number] => ({ day: `2026-11-${String(n).padStart(2, '0')}`, uncachedInput: tokens, cacheRead: tokens * 2, cacheWrite: tokens * 3, output: tokens * 4 });

  it('adds up the 30 days: written to the cache counts as sent, read from it is apart', () => {
    const sums = cloudTotals({ days: [day(1, 1), day(2, 10)] });
    expect(sums).toMatchObject({ total: 110, input: 44, cached: 22, output: 44 });
  });

  it('keeps the last 14 days with the cost of each where Anthropic gave one, and the busiest of them', () => {
    const days = Array.from({ length: 20 }, (_, i) => day(i + 1, i + 1));
    const sums = cloudTotals({ days, cost: { last30: 9, today: 1, days: [{ day: '2026-11-20', usd: 0.5 }] } });
    expect(sums.last14).toHaveLength(14);
    expect(sums.last14[0]).toEqual({ day: '2026-11-07', total: 70, usd: undefined });
    expect(sums.last14[13]).toEqual({ day: '2026-11-20', total: 200, usd: 0.5 });
    expect(sums.peak).toBe(200);
  });

  it('is empty, with a peak that can be divided by, before anything was read', () => {
    expect(cloudTotals(null)).toEqual({ total: 0, input: 0, cached: 0, output: 0, last14: [], peak: 1 });
  });

  it('compares what MAAI counted only with the same key, and only when Anthropic shows something', () => {
    expect(countedShare(50, 200, 'key')).toBe(25);
    expect(countedShare(50, 200, 'organization')).toBeNull();
    expect(countedShare(50, 0, 'key')).toBeNull();
  });
});
