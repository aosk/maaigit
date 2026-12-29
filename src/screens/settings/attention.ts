import type { HealthReport, Lang, StatusInfo } from '../../../shared/types';
import type { Strings } from '../../i18n';
import { said } from './usage/health';

/** What the control centre says first: the things that need the user, and one line for each door. No React here. */

export interface Need {
  id: string;
  level: 'warn' | 'bad';
  text: string;
  /** What was found, as the server words it. */
  detail?: string;
  href: string;
}

/** Where a failing part is put right. */
const fixHref = (id: string): string =>
  id === 'news' ? '#/news' : id === 'platform-ai' ? '#/settings/platforms/justice' : id.startsWith('stocksmart') || id === 'snb-bot' ? '#/stocks' : id === 'push' ? '#/settings/alerts/notifications' : id === 'calendar' || id === 'asana' || id === 'gmail' || id === 'storage' ? '#/settings/links/connections' : id === 'replies' ? '#/settings/whatsapp/whatsapp' : id === 'bot' ? '#/settings/whatsapp/bot-status' : id === 'keys' ? '#/settings/links/keys' : '#/settings/monitor';

type Conn = 'on' | 'off' | 'bad';

/** Each connection of the Connections card as working, not set up, or failing. */
export function connStates(s: StatusInfo): Record<string, Conn> {
  const out: Record<string, Conn> = {
    claude: s.aiConfigured ? (s.standIn?.active ? 'bad' : 'on') : 'off',
    gmail: s.mail?.configured ? 'on' : 'off',
    calendar: s.calendar?.error ? 'bad' : s.calendar?.configured ? 'on' : 'off',
    asana: s.asana?.error ? 'bad' : s.asana?.configured ? 'on' : 'off',
    bot: s.bot?.stale ? 'bad' : s.bot?.connected ? 'on' : 'off',
    whatsapp: s.whatsapp?.configured ? 'on' : 'off',
  };
  if (s.storage) out.storage = s.storage.persistent ? 'on' : 'bad';
  return out;
}

/**
 * The things that need the user, the worst first: every part of the server that is failing or needs a look (from the
 * health report when it could be read, otherwise from the connections), then the cards waiting for an approval.
 */
export function needsOf(from: { status?: StatusInfo | null; health?: HealthReport | null; pending?: number }, cc: Strings['cc'], lang: Lang = 'en'): Need[] {
  const out: Need[] = [];
  if (from.health) {
    for (const c of from.health.checks) {
      if (c.status !== 'fail' && c.status !== 'warn') continue;
      const name = cc.checks[c.id] ?? c.name;
      out.push({ id: c.id, level: c.status === 'fail' ? 'bad' : 'warn', text: c.status === 'fail' ? cc.notWorking(name) : cc.needsLook(name), detail: said(c, lang).fix ?? said(c, lang).detail, href: fixHref(c.id) });
    }
  } else if (from.status) {
    for (const [id, state] of Object.entries(connStates(from.status))) {
      if (state === 'bad') out.push({ id, level: 'bad', text: cc.notWorking(cc.checks[id] ?? id), href: fixHref(id) });
    }
  }
  out.sort((a, b) => Number(b.level === 'bad') - Number(a.level === 'bad'));
  if (from.pending) out.push({ id: 'pending', level: 'warn', text: cc.pending(from.pending), href: '#/assistant' });
  return out;
}

/** The one line at the top: all good, or how many things, in the colour of the worst. */
export function headline(needs: Need[], cc: Strings['cc']): { level: 'ok' | 'warn' | 'bad'; text: string } {
  const bad = needs.filter((n) => n.level === 'bad').length;
  if (bad) return { level: 'bad', text: cc.broken(bad) };
  return needs.length ? { level: 'warn', text: cc.needs(needs.length) } : { level: 'ok', text: cc.allGood };
}

/** How many connections work, of those set up. */
export function linksCount(s: StatusInfo): { on: number; all: number; bad: number } {
  const states = Object.values(connStates(s));
  const bad = states.filter((x) => x === 'bad').length;
  const on = states.filter((x) => x === 'on').length;
  return { on, all: on + bad, bad };
}

/** How many parts of the server work, of those set up. */
export function healthCount(r: HealthReport): { ok: number; all: number } {
  const set = r.checks.filter((c) => c.status !== 'off');
  return { ok: set.filter((c) => c.status === 'ok').length, all: set.length };
}
