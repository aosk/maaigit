/**
 * One count per day: it starts again at zero when the day changes, and past its limit nothing more is counted.
 * The day is the UTC date, as every place that counts this way already named it.
 */

/** A count and the day it is for. */
export interface DailyCount {
  day: string;
  n: number;
}

/** The day a moment falls in, as the UTC date: "2026-01-15". */
export const dayOf = (now: number | Date): string => new Date(now).toISOString().slice(0, 10);

/** Counts one more for today; false, with nothing counted, when the day's limit is used up. A count left from another day starts again at zero. */
export function countOne(count: DailyCount, limit: number, now: number | Date): boolean {
  const day = dayOf(now);
  if (count.day !== day) {
    count.day = day;
    count.n = 0;
  }
  if (count.n >= limit) return false;
  count.n += 1;
  return true;
}
