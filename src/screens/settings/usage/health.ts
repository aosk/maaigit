import type { HealthCheck, HealthLevel, HealthReport, Lang } from '../../../../shared/types';

/** How the monitoring page reads the server's health: what needs the user, every part by area, and where each is fixed. No React here. */

/** What a check found and what to do about it, in the reader's language (English when the server sent no Arabic). */
export function said(c: Pick<HealthCheck, 'detail' | 'fix' | 'ar'>, lang: Lang): { detail: string; fix?: string } {
  return lang === 'ar' && c.ar ? { detail: c.ar.detail, fix: c.ar.fix ?? c.fix } : { detail: c.detail, fix: c.fix };
}

/** Where the monitoring page sends the user for the detail or the fix: each a section of the control centre. */
export const LINKS = {
  hosting: '#/settings/monitor/usage-hosting',
  tokens: '#/settings/monitor/usage-tokens',
  log: '#/settings/alerts/audit',
  keys: '#/settings/links/keys',
  bot: '#/settings/whatsapp/bot-status',
  replies: '#/settings/whatsapp/whatsapp',
} as const;

const RANK: Record<HealthLevel, number> = { fail: 0, warn: 1, ok: 2, off: 3 };

export type AreaId = 'core' | 'messages' | 'calendar' | 'stocks';

/** The areas the parts are shown under, and where each area is managed. */
export const AREAS: { id: AreaId; ids: string[]; link?: string }[] = [
  { id: 'core', ids: ['server', 'storage', 'render', 'keys', 'claude', 'platform-ai', 'push', 'news'] },
  { id: 'messages', ids: ['bot', 'replies', 'gmail', 'whatsapp'], link: LINKS.bot },
  { id: 'calendar', ids: ['calendar', 'asana'], link: '#/settings/links' },
  { id: 'stocks', ids: ['stocksmart', 'stocksmart-prices', 'stocksmart-agents', 'snb-bot'], link: '#/stocks' },
];

/** The area a check belongs to; one the page does not know is with the core. */
export const areaOf = (c: Pick<HealthCheck, 'id'>) => AREAS.find((a) => a.ids.includes(c.id)) ?? AREAS[0];

/** Where a check is fixed: its own page for some, otherwise its area's. None for the core parts that have no page. */
export function fixLink(c: Pick<HealthCheck, 'id'>): string | undefined {
  if (c.id === 'news') return '#/news';
  if (c.id === 'render' || c.id === 'server') return LINKS.hosting;
  if (c.id === 'keys') return LINKS.keys;
  if (c.id === 'platform-ai') return '#/settings/platforms/justice';
  if (c.id === 'bot') return LINKS.bot;
  if (c.id === 'replies') return LINKS.replies;
  return areaOf(c).link;
}

/** The report in numbers: the parts that need the user (what has stopped first), how many work, how many are not set up, and the share working of those set up. */
export function healthParts(report: HealthReport | null) {
  const checks = report?.checks ?? [];
  const setUp = checks.filter((c) => c.status !== 'off');
  const working = setUp.filter((c) => c.status === 'ok').length;
  const needs = checks.filter((c) => c.status === 'fail' || c.status === 'warn').sort((a, b) => RANK[a.status] - RANK[b.status]);
  return { needs, working, off: checks.length - setUp.length, pct: setUp.length ? Math.round((working / setUp.length) * 100) : 100 };
}

export type Headline = { kind: 'looking' } | { kind: 'all'; working: number } | { kind: 'one'; check: HealthCheck } | { kind: 'many'; count: number; stopped: boolean };

/** The one sentence on how things are. */
export function headline(report: HealthReport | null): Headline {
  if (!report) return { kind: 'looking' };
  const { needs, working } = healthParts(report);
  if (report.status === 'ok') return { kind: 'all', working };
  if (needs.length === 1) return { kind: 'one', check: needs[0] };
  return { kind: 'many', count: needs.length, stopped: needs.some((c) => c.status === 'fail') };
}

/** One area's parts: those set up (what is wrong first), those not set up, the worst state among them, and how many need a look. Nothing for an area with no parts. */
export function areaView(report: HealthReport, id: AreaId) {
  const list = report.checks.filter((c) => areaOf(c).id === id).sort((a, b) => RANK[a.status] - RANK[b.status]);
  if (!list.length) return null;
  return {
    set: list.filter((c) => c.status !== 'off'),
    notSet: list.filter((c) => c.status === 'off'),
    worst: list.reduce<HealthLevel>((w, c) => (RANK[c.status] < RANK[w] ? c.status : w), 'off'),
    issues: list.filter((c) => c.status === 'fail' || c.status === 'warn').length,
  };
}

export type DayPart = 'night' | 'morning' | 'afternoon' | 'evening';
/** The part of the day an hour (0 to 23) is in, for the greeting. */
export const dayPart = (hour: number): DayPart => (hour < 5 ? 'night' : hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening');

// ---------- "Since you last looked" ----------

/** The same key the admin page used, so the first visit here carries on from the last one there. */
const SEEN_KEY = 'maai.admin.seen';
const DAY = 86_400_000;

/** When the user last looked, from what was saved: no further back than a day, and twelve hours ago when nothing was saved. */
export function lastSeenFrom(saved: string | null, now: number): number {
  const at = Number(saved);
  return at > 0 ? Math.max(at, now - DAY) : now - 12 * 3_600_000;
}

/** Read once per visit (then moved to now as the user leaves). */
export function lastSeen(now = Date.now()): number {
  try {
    return lastSeenFrom(localStorage.getItem(SEEN_KEY), now);
  } catch {
    return lastSeenFrom(null, now);
  }
}

export function markSeen(now = Date.now()): void {
  try {
    localStorage.setItem(SEEN_KEY, String(now));
  } catch {
    // private mode: every visit then looks back twelve hours
  }
}
