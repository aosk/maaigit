/**
 * How often the reading agents that cost web searches run. Each search is charged a fee and brings thousands of tokens,
 * and what these agents read changes slowly: a calendar of the next two weeks, who owns 5% of a company, a company's
 * valuation. Set on 2026-12-02 to keep the monthly cost within what the user asked for.
 */
export const CALENDAR_EVERY_DAYS = 2;
export const HOLDERS_EVERY_DAYS = 7;
export const FUNDAMENTALS_EVERY_DAYS = 7;

/** Whether `days` have passed since the day (YYYY-MM-DD) this last ran; true when it never ran. */
export function dueAfter(lastDay: string | undefined, today: string, days: number): boolean {
  if (!lastDay) return true;
  const gone = Date.parse(`${today}T00:00:00Z`) - Date.parse(`${lastDay}T00:00:00Z`);
  return !Number.isFinite(gone) || gone >= days * 86_400_000 || gone < 0;
}
