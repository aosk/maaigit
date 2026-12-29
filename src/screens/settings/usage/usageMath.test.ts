import { describe, expect, it } from 'vitest';
import type { UsageRow } from '../../../../shared/types';
import { levelOf, worstLevel } from './levels';
import { mb, usd } from './numbers';
import { ago, claudeLoad, compact, compactRounded, dayKey, greeting, hourIn, sum, tokenBreakdown, total } from './usageMath';

const ZONE = 'Asia/Riyadh';
const NOW = new Date('2026-03-15T09:00:00Z'); // noon in Riyadh
const row = (day: string, tokens: number, more: Partial<UsageRow> = {}): UsageRow => ({ day, purpose: 'chat', input: tokens, cached: 0, output: 0, requests: 1, ...more });

describe('admin levels', () => {
  it('puts a value at low, medium or high by its two thresholds, the threshold itself included', () => {
    expect([0, 49, 50, 79, 80, 200].map((v) => levelOf(v, 50, 80))).toEqual(['low', 'low', 'medium', 'medium', 'high', 'high']);
  });

  it('takes the worst of several, skipping what is not known yet', () => {
    expect(worstLevel([])).toBe('low');
    expect(worstLevel(['low', undefined, 'medium'])).toBe('medium');
    expect(worstLevel(['medium', 'high', 'low'])).toBe('high');
  });

  it('writes money with cents under ten dollars and megabytes as gigabytes from 1024', () => {
    expect([0, 9.994, 10, 123.6].map(usd)).toEqual(['$0.00', '$9.99', '$10', '$124']);
    expect([0.4, 512, 1024, 1536].map(mb)).toEqual(['0 MB', '512 MB', '1.0 GB', '1.5 GB']);
  });
});

describe('admin overview: the small words', () => {
  it('greets by the hour and reads the hour in the app’s time zone', () => {
    expect([0, 4, 5, 11, 12, 16, 17, 23].map(greeting)).toEqual(['Good night', 'Good night', 'Good morning', 'Good morning', 'Good afternoon', 'Good afternoon', 'Good evening', 'Good evening']);
    expect(hourIn(ZONE, new Date('2026-03-15T21:30:00Z'))).toBe(0);
    expect(hourIn('UTC', new Date('2026-03-15T21:30:00Z'))).toBe(21);
  });

  it('says how long ago in minutes, hours, then days', () => {
    expect([0, 59 * 60_000, 60 * 60_000, 23 * 3_600_000, 24 * 3_600_000, 72 * 3_600_000].map(ago)).toEqual(['0 min', '59 min', '1 h', '23 h', '1 d', '3 d']);
  });

  it('shortens big numbers and rounds small ones', () => {
    expect([0.4, 999, 1000, 1_500_000].map(compactRounded)).toEqual(['0', '999', '1.0k', '1.5M']);
  });
});

describe('admin overview: Claude’s load', () => {
  it('sets today against the average of the days before that had any use', () => {
    const rows = [row('2026-03-13', 1000), row('2026-03-14', 3000), row('2026-03-15', 2000, { cached: 500, output: 500, requests: 4 })];
    const load = claudeLoad(rows, ZONE, NOW);
    expect(load.series).toHaveLength(14);
    expect(load.series.slice(-3)).toEqual([1000, 3000, 3000]);
    expect(load).toMatchObject({ today: 3000, avg: 2000, level: 'medium', requests: 4 });
  });

  it('is high at twice the average, low under 1.3 times, and low when there is nothing to compare with', () => {
    expect(claudeLoad([row('2026-03-14', 1000), row('2026-03-15', 2000)], ZONE, NOW).level).toBe('high');
    expect(claudeLoad([row('2026-03-14', 1000), row('2026-03-15', 1299)], ZONE, NOW).level).toBe('low');
    expect(claudeLoad([row('2026-03-15', 9_000_000)], ZONE, NOW)).toMatchObject({ avg: 0, level: 'low' });
  });

  it('counts a day by the app’s time zone, not the server’s', () => {
    // 21:30 UTC on the 15th is already the 16th in Riyadh.
    const late = new Date('2026-03-15T21:30:00Z');
    expect(dayKey(late, ZONE)).toBe('2026-03-16');
    expect(dayKey(late, 'UTC')).toBe('2026-03-15');
    expect(claudeLoad([row('2026-03-16', 700)], ZONE, late).today).toBe(700);
    expect(claudeLoad([row('2026-03-16', 700)], 'UTC', late).today).toBe(0);
  });

  it('leaves out rows older than the 14 days it draws', () => {
    expect(claudeLoad([row('2026-03-01', 5000), row('2026-03-02', 800)], ZONE, NOW).series.slice(0, 2)).toEqual([800, 0]);
  });
});

describe('admin token use', () => {
  const rows = [
    row('2026-02-20', 100),
    row('2026-03-09', 200, { purpose: 'briefing' }),
    row('2026-03-15', 300, { cached: 30, output: 70, requests: 2 }),
    row('2026-03-15', 1000, { purpose: 'trading-news', desk: 'sa' }),
    row('2026-03-15', 50, { purpose: 'trading-news', desk: 'us' }),
    row('2026-03-15', 0, { purpose: 'news', requests: 0, hits: 3 }),
    row('2026-03-15', 0, { purpose: 'whatsapp', requests: 0 }),
  ];
  const cut = tokenBreakdown(rows, ZONE, (p) => p !== 'whatsapp', NOW);

  it('adds a row up, and rows together, with reused answers counted apart', () => {
    expect(total({ input: 1, cached: 2, output: 3 })).toBe(6);
    expect(sum([])).toEqual({ input: 0, cached: 0, output: 0, requests: 0, hits: 0 });
    expect(sum(rows.slice(2, 4))).toEqual({ input: 1300, cached: 30, output: 70, requests: 3, hits: 0 });
  });

  it('cuts today, the last seven days and all the rows', () => {
    expect(total(cut.today)).toBe(1450);
    expect(cut.today.requests).toBe(4);
    // Seven days back from the 15th is the 9th, that day included.
    expect(total(cut.week)).toBe(1650);
    expect(total(cut.month)).toBe(1750);
    expect(cut.monthTotal).toBe(1750);
  });

  it('gives one line per feature and desk, biggest first, without the unused and the unknown', () => {
    expect(cut.byPurpose.map((r) => `${r.purpose}|${r.desk ?? ''}`)).toEqual(['trading-news|sa', 'chat|', 'briefing|', 'trading-news|us', 'news|']);
    expect(cut.byPurpose.find((r) => r.purpose === 'chat')).toMatchObject({ input: 400, requests: 3 });
    expect(cut.byPurpose.find((r) => r.purpose === 'news')).toMatchObject({ requests: 0, hits: 3 });
  });

  it('draws 14 days, oldest first, against the busiest one', () => {
    expect(cut.perDay).toHaveLength(14);
    expect(cut.perDay[0].day).toBe('2026-03-02');
    expect(cut.perDay[13]).toMatchObject({ day: '2026-03-15', input: 1350 });
    expect(cut.peak).toBe(1450);
  });

  it('never divides by nothing when there is no use at all', () => {
    expect(tokenBreakdown([], ZONE, () => true, NOW)).toMatchObject({ monthTotal: 1, peak: 1, byPurpose: [] });
  });
});

describe('compact', () => {
  it('leaves numbers under a thousand as they are, then thousands with one decimal and millions with two', () => {
    expect([0, 999, 1234, 2_500_000].map(compact)).toEqual(['0', '999', '1.2k', '2.50M']);
  });
});
