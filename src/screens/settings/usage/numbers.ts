import type { CloudUsage, Lang, RateLimitInfo, UsageRow, WhatsAppBudget } from '../../../../shared/types';

/** The sums and formats behind usage & cost in the control centre, kept apart from the screens so they can be checked on their own. No React here. */

/** Dollars, to the cent under ten: "$3.40", "$18". */
export const usd = (n: number): string => `$${n.toFixed(n < 10 ? 2 : 0)}`;

/** Megabytes, in gigabytes from 1024 up: "512 MB", "1.5 GB". */
export const mb = (n: number): string => (n >= 1024 ? `${(n / 1024).toFixed(1)} GB` : `${Math.round(n)} MB`);

/** Dollars to the cent, always: "$3.40". */
export const usd2 = (n: number): string => `$${n.toFixed(2)}`;

/** A token count in thousands, always: 1234 is "1.2k". */
export const thousands = (n: number): string => `${(n / 1000).toFixed(1)}k`;

/** The share of cards approved, or a dash before any was decided. */
export const approvalPercent = (rate: number | null): string => (rate === null ? '—' : `${Math.round(rate * 100)}%`);

/** Every token MAAI counted in the rows it keeps (the last 30 days). */
export const countedTokens = (rows: UsageRow[]): number => rows.reduce((a, r) => a + r.input + r.cached + r.output, 0);

/** An hour and a minute in the app's language, in the given time zone (the device's own without one). */
export const clock = (iso: string, lang: Lang, timeZone?: string): string =>
  new Intl.DateTimeFormat(lang === 'ar' ? 'ar-SA-u-nu-arab' : 'en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone }).format(new Date(iso));

/** The points of a small line chart 100 wide and `height` high, oldest value first; empty with fewer than two values. */
export function sparkLine(values: number[] | undefined, height: number): string {
  if (!values || values.length < 2) return '';
  const max = Math.max(...values, 1e-9);
  const min = Math.min(...values, 0);
  const span = max - min || 1;
  const step = 100 / (values.length - 1);
  return values.map((v, i) => `${(i * step).toFixed(2)},${(height - 2 - ((v - min) / span) * (height - 4)).toFixed(2)}`).join(' ');
}

/** How wide a bar is drawn: never so thin that it disappears, never past the end. */
export const barWidth = (pct: number): number => Math.min(100, Math.max(2, pct));

// ---------- The WhatsApp AI budget ----------

export type BudgetState = 'needsApproval' | 'top' | 'approved' | 'running';
/** Where the month stands: stopped waiting for a yes, stopped at the very top, running with the higher limit allowed, or just running. */
export const budgetState = (b: WhatsAppBudget): BudgetState => (b.paused ? (b.needsApproval ? 'needsApproval' : 'top') : b.approved ? 'approved' : 'running');

export type BudgetTone = 'stopped' | 'second' | 'first' | 'fine';
/** The colour of the amount: red when stopped, then the second alert, the first alert, and green below them. */
export const budgetTone = (b: WhatsAppBudget): BudgetTone => (b.paused ? 'stopped' : b.spent >= b.second ? 'second' : b.spent >= b.first ? 'first' : 'fine');

/** An amount as a share of the top limit, for the bar and its marks. */
export const budgetShare = (b: WhatsAppBudget, n: number): number => Math.min(100, (n / b.max) * 100);

// ---------- What Anthropic itself reports ----------

/** How much of a rate limit is used; nothing when Anthropic did not report it. Over 80% is shown in red. */
export function limitUse(info?: RateLimitInfo): { remaining: number; limit: number; percent: number; high: boolean } | null {
  if (!info || info.limit === undefined || info.remaining === undefined) return null;
  const used = Math.max(0, info.limit - info.remaining);
  const percent = info.limit ? Math.min(100, Math.round((used / info.limit) * 100)) : 0;
  return { remaining: info.remaining, limit: info.limit, percent, high: percent > 80 };
}

type CloudDay = CloudUsage['days'][number];
const dayTotal = (d: CloudDay): number => d.uncachedInput + d.cacheRead + d.cacheWrite + d.output;

/** Anthropic's 30 days added up, and its last 14 days one by one with the cost of each where it is known. */
export function cloudTotals(data: Pick<CloudUsage, 'days' | 'cost'> | null) {
  const days = data?.days ?? [];
  const sum = (pick: (d: CloudDay) => number) => days.reduce((a, d) => a + pick(d), 0);
  const last14 = days.slice(-14).map((d) => ({ day: d.day, total: dayTotal(d), usd: data?.cost?.days.find((c) => c.day === d.day)?.usd }));
  return {
    total: sum(dayTotal),
    input: sum((d) => d.uncachedInput + d.cacheWrite),
    cached: sum((d) => d.cacheRead),
    output: sum((d) => d.output),
    last14,
    peak: Math.max(1, ...last14.map((d) => d.total)),
  };
}

/** What MAAI counted as a share of what Anthropic shows for the same key; nothing when it is not the same key or Anthropic shows none. */
export const countedShare = (counted: number, cloudTotal: number, scope: CloudUsage['scope']): number | null => (scope === 'key' && cloudTotal > 0 ? Math.round((counted / cloudTotal) * 100) : null);
