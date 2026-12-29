import type { JusticeView, MonitorResult, PlatformView } from '../../../../shared/types';
import type { Strings } from '../../../i18n';
import { readSite } from '../../../monitorSite';

/** What a platform's card says before it is opened: its state in a word and a colour, one line, and its main numbers. No React here. */

/** The two built in; an added platform is named by its own id. */
export type PlatformId = 'site' | 'justice';

export interface Summary {
  id: string;
  /** off: not set up, closed on purpose, or not read yet. */
  level: 'ok' | 'warn' | 'bad' | 'off';
  state: string;
  /** One line for the control centre's tile. */
  line: string;
  nums: { value: string; label: string }[];
}

const count = (n: number) => n.toLocaleString('en');
const usd = (n: number) => n.toFixed(2);

/** The user's site: `result` is undefined while it is being read, null when the server could not be asked. */
export function siteSummary(result: MonitorResult | null | undefined, configured: boolean, pf: Strings['pf']): Summary {
  const base = { id: 'site' as const, nums: [] };
  if (!configured) return { ...base, level: 'off', state: pf.notSet, line: pf.notSet };
  if (result === undefined) return { ...base, level: 'off', state: pf.reading, line: pf.reading };
  if (!result?.ok) return { ...base, level: 'bad', state: pf.noAnswer, line: pf.noAnswer };
  const site = readSite(result.data);
  // An answer of another shape: it answered, and its numbers are on its page.
  if (!site) return { ...base, level: 'ok', state: pf.up, line: pf.up };
  const v = site.visitors;
  const nums = [
    ...(v?.today !== undefined ? [{ value: count(v.today), label: pf.visitorsToday }] : []),
    ...(v?.week !== undefined ? [{ value: count(v.week), label: pf.week }] : []),
    ...(v?.month !== undefined ? [{ value: count(v.month), label: pf.month }] : []),
  ];
  const partDown = site.parts.some((p) => !p.up);
  const level = !site.up ? 'bad' : partDown ? 'warn' : 'ok';
  const state = !site.up ? pf.down : partDown ? pf.needsLook : pf.up;
  return { id: 'site', level, state, line: v?.today !== undefined && site.up ? `${state} · ${pf.siteLine(count(v.today))}` : state, nums };
}

/** The people who can get a code today. */
export const allowedCount = (v: JusticeView): number => v.people.filter((p) => p.enabled && p.active).length;

/** The justice platform: `view` is undefined while it is being read, null when it could not be. */
export function justiceSummary(view: JusticeView | null | undefined, pf: Strings['pf']): Summary {
  const base = { id: 'justice' as const, nums: [] };
  if (view === undefined) return { ...base, level: 'off', state: pf.reading, line: pf.reading };
  if (view === null) return { ...base, level: 'bad', state: pf.noAnswer, line: pf.noAnswer };
  const allowed = allowedCount(view);
  const nums = [
    { value: count(allowed), label: pf.allowed },
    { value: `$${usd(view.ask.spent)}`, label: pf.spentOf(String(view.ask.monthlyUsd)) },
  ];
  if (!view.open) return { id: 'justice', level: 'off', state: pf.closed, line: pf.closed, nums };
  // Open, but nobody can get in or be answered: no way to send a code, no one to answer, or the other company's key failing.
  const trouble = !(view.channel.botOnline || view.channel.twilio) || !view.ask.ready || Boolean(view.ask.provider?.problem);
  const state = trouble ? pf.needsLook : pf.open;
  return { id: 'justice', level: trouble ? 'warn' : 'ok', state, line: `${state} · ${pf.justiceLine(allowed)}`, nums };
}

/** Whole minutes from then to now, never negative. */
export const minutesSince = (iso: string, now: number): number => Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));

/** What the last day's checks add up to: the share that answered, and the average and slowest answer. */
export function dayStats(checks: PlatformView['checks']): { count: number; uptime?: number; average?: number; slowest?: number } {
  const times = checks.map((c) => c.ms).filter((ms): ms is number => ms !== null);
  if (!checks.length) return { count: 0 };
  return {
    count: checks.length,
    uptime: Math.round((times.length / checks.length) * 1000) / 10,
    average: times.length ? Math.round(times.reduce((a, b) => a + b, 0) / times.length) : undefined,
    slowest: times.length ? Math.max(...times) : undefined,
  };
}

/** A platform the user added: green while it answers, red once it does not, grey before its first check. */
export function addedSummary(p: PlatformView, pf: Strings['pf'], now = Date.now()): Summary {
  const stats = dayStats(p.checks);
  const nums = [
    ...(p.ms !== undefined ? [{ value: count(p.ms), label: pf.a.msNow }] : []),
    ...(stats.uptime !== undefined ? [{ value: `${stats.uptime}%`, label: pf.a.uptime }] : []),
  ];
  if (p.state === 'unknown') return { id: p.id, level: 'off', state: pf.a.notYet, line: pf.a.notYet, nums: [] };
  if (p.state === 'down') {
    const line = p.downSince ? pf.a.downFor(pf.a.minutes(minutesSince(p.downSince, now))) : pf.down;
    return { id: p.id, level: 'bad', state: pf.down, line, nums: stats.uptime !== undefined ? [{ value: `${stats.uptime}%`, label: pf.a.uptime }] : [] };
  }
  return { id: p.id, level: 'ok', state: pf.up, line: p.ms !== undefined ? pf.a.line(count(p.ms)) : pf.up, nums };
}
