import type { UsageDesk, UsageLevel, UsagePurpose, UsageRow } from '../../../../shared/types';
import { levelOf } from './levels';

/** The sums behind the admin's usage screens, kept apart from the screens so they can be checked on their own. */

const DAY = 86_400_000;

export const hourIn = (timeZone: string, d = new Date()) => Number(new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(d));
export const greeting = (h: number) => (h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening');
export const ago = (ms: number) => {
  const m = Math.round(ms / 60_000);
  return m < 60 ? `${m} min` : m < 1440 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`;
};
/** A count in short: 1.2k, 2.50M. */
export const compact = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
export const compactRounded = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)));

/** Claude's tokens per day (oldest first) for the last 14 days, and today's level against the days before. */
export function claudeLoad(rows: UsageRow[], timeZone: string, now = new Date()) {
  const key = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  const days = Array.from({ length: 14 }, (_, i) => key(new Date(now.getTime() - (13 - i) * DAY)));
  const per = days.map((d) => rows.filter((r) => r.day === d).reduce((a, r) => a + r.input + r.cached + r.output, 0));
  const today = per[13];
  const before = per.slice(0, 13).filter((v) => v > 0);
  const avg = before.length ? before.reduce((a, v) => a + v, 0) / before.length : 0;
  const level: UsageLevel = avg ? levelOf(today / avg, 1.3, 2) : 'low';
  const requests = rows.filter((r) => r.day === days[13]).reduce((a, r) => a + r.requests, 0);
  return { today, avg, level, series: per, requests };
}

export const total = (r: Pick<UsageRow, 'input' | 'cached' | 'output'>) => r.input + r.cached + r.output;
export const sum = (rows: UsageRow[]) => rows.reduce((a, r) => ({ input: a.input + r.input, cached: a.cached + r.cached, output: a.output + r.output, requests: a.requests + r.requests, hits: a.hits + (r.hits ?? 0) }), { input: 0, cached: 0, output: 0, requests: 0, hits: 0 });

/** Local YYYY-MM-DD, matching the day keys the server writes (the app's time zone). */
export function dayKey(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

/** Token use cut the ways the screen shows it: today, the last 7 days, all the rows, one line per feature (and desk), and day by day. */
export function tokenBreakdown(rows: UsageRow[], timeZone: string, known: (purpose: UsagePurpose) => boolean, now = new Date()) {
  const days = Array.from({ length: 14 }, (_, i) => dayKey(new Date(now.getTime() - (13 - i) * 86_400_000), timeZone));
  const since = (n: number) => dayKey(new Date(now.getTime() - (n - 1) * 86_400_000), timeZone);
  const today = sum(rows.filter((r) => r.day === days[13]));
  const week = sum(rows.filter((r) => r.day >= since(7)));
  const month = sum(rows);

  // One line per feature, and per desk for the trading agents.
  const groups = new Map<string, { purpose: UsagePurpose; desk?: UsageDesk }>();
  for (const r of rows) if (known(r.purpose)) groups.set(`${r.purpose}|${r.desk ?? ''}`, { purpose: r.purpose, desk: r.desk });
  const byPurpose = [...groups.entries()]
    .map(([key, g]) => ({ key, ...g, ...sum(rows.filter((r) => r.purpose === g.purpose && r.desk === g.desk)) }))
    .filter((r) => r.requests > 0 || r.hits > 0)
    .sort((a, b) => total(b) - total(a));
  const monthTotal = total(month) || 1;

  const perDay = days.map((day) => ({ day, ...sum(rows.filter((r) => r.day === day)) }));
  const peak = Math.max(1, ...perDay.map(total));
  return { days, today, week, month, byPurpose, monthTotal, perDay, peak };
}
