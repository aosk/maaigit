import { describe, expect, it } from 'vitest';
import { countOne, dayOf, type DailyCount } from './daily-count';

const at = (hour: number, day = 15) => Date.UTC(2026, 0, day, hour);

describe('the daily count', () => {
  it('names the day by its UTC date, from a number or a date', () => {
    expect(dayOf(at(0))).toBe('2026-01-15');
    expect(dayOf(at(23) + 3_599_999)).toBe('2026-01-15');
    expect(dayOf(new Date(at(0, 16)))).toBe('2026-01-16');
  });

  it('counts up to the limit and then refuses, counting nothing more', () => {
    const count: DailyCount = { day: '', n: 0 };
    expect(countOne(count, 2, at(9))).toBe(true);
    expect(countOne(count, 2, at(10))).toBe(true);
    expect(count).toEqual({ day: '2026-01-15', n: 2 });
    expect(countOne(count, 2, at(11))).toBe(false);
    expect(countOne(count, 2, new Date(at(12)))).toBe(false);
    expect(count).toEqual({ day: '2026-01-15', n: 2 });
  });

  it('starts again at zero when the day changes', () => {
    const count: DailyCount = { day: '2026-01-15', n: 2 };
    expect(countOne(count, 2, at(23))).toBe(false);
    expect(countOne(count, 2, at(0, 16))).toBe(true);
    expect(count).toEqual({ day: '2026-01-16', n: 1 });
  });

  it('starts again even when the limit lets nothing through, and keeps only the new day', () => {
    const count: DailyCount = { day: '2026-01-15', n: 5 };
    expect(countOne(count, 0, at(8, 16))).toBe(false);
    expect(count).toEqual({ day: '2026-01-16', n: 0 });
  });

  it('keeps each count on its own', () => {
    const one: DailyCount = { day: '', n: 0 };
    const two: DailyCount = { day: '', n: 0 };
    expect(countOne(one, 1, at(9))).toBe(true);
    expect(countOne(one, 1, at(9))).toBe(false);
    expect(countOne(two, 1, at(9))).toBe(true);
  });
});
