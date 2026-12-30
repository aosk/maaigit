import type { ApiKeyView, BotCommand, BotOverview, BotStatus, KeyService, UltronWord } from '../../../../shared/types';
import type { TradingSummary } from '../../../../shared/trading';
import type { Strings } from '../../../i18n';

/** What the bots' and the keys' sections say in a word and a colour, before they are opened. No React here. */

/** off: not set up, or nothing to say. */
type Level = 'ok' | 'warn' | 'bad' | 'off';

/** The pill's class for a level: the pills call the red one "fail". */
export const pillOf = (level: Level): string => (level === 'bad' ? 'fail' : level);

/** The WhatsApp bot on the user's device: no key, silent for over two hours, or working. */
export function botState(s: Pick<BotStatus, 'connected' | 'stale'>): { level: Level; word: keyof Strings['bt']['bot']['state'] } {
  if (!s.connected) return { level: 'off', word: 'off' };
  return s.stale ? { level: 'bad', word: 'stale' } : { level: 'ok', word: 'ok' };
}

/**
 * The trading bot. Red when it is connected but silent or logged out, and when the desk trades real money with no
 * bot at all; grey when it is simply not connected (paper trading runs without it).
 */
export function tradingState(s: Pick<TradingSummary, 'mode' | 'bot'>): { level: Level; word: keyof Strings['bt']['trading']['state'] } {
  const b = s.bot;
  const word = !b.connected ? 'off' : b.stale ? 'stale' : !b.brokerSession ? 'loggedOut' : b.practice ? 'practice' : 'on';
  const bad = (b.connected && (b.stale || !b.brokerSession)) || (s.mode === 'live' && !b.connected);
  return { level: bad ? 'bad' : b.connected ? 'ok' : 'off', word };
}

/** A command on its way: waiting for the bot, with the bot, done, or not done. */
export const commandLevel = (status: BotCommand['status']): Level => (status === 'done' ? 'ok' : status === 'failed' ? 'bad' : status === 'sent' ? 'warn' : 'off');

/** After this long an order with no answer stops holding the next one back (the bot may have restarted meanwhile). */
const ULTRON_WAIT_MS = 5 * 60_000;
/** Ultron on the laptop: its state in a word, its last orders, and whether one is still being done. */
export function ultronView(data: { status: Pick<BotStatus, 'ultron'>; commands: BotOverview['commands'] }, now = Date.now()): { word: UltronWord | 'away'; level: Level; waiting: boolean; orders: BotCommand[] } {
  const word = data.status.ultron ?? 'away';
  const orders = data.commands.filter((c) => c.kind === 'ultron').slice(0, 5);
  const waiting = orders.some((c) => (c.status === 'queued' || c.status === 'sent') && now - Date.parse(c.createdAt) < ULTRON_WAIT_MS);
  return { word, level: word === 'on' ? 'ok' : word === 'mouse' || word === 'starting' ? 'warn' : 'off', waiting, orders };
}

/** The linking code as WhatsApp shows it: two halves of four. */
export const linkCode = (code: string): string => `${code.slice(0, 4)}-${code.slice(4)}`;

/** A number as typed, digits only. */
export const digitsOf = (phone: string): string => phone.replace(/\D/g, '');

/** How many keys need the user: expiring within 14 days, or expired. */
export const keysDue = (list: Pick<ApiKeyView, 'level'>[] | null): number => (list ?? []).filter((k) => k.level === 'medium' || k.level === 'high').length;

/** A key's colour: green beyond 14 days, amber within, red within 3 or expired, grey without a date. */
export const keyLevel = (k: Pick<ApiKeyView, 'level'>): Level => (k.level === 'low' ? 'ok' : k.level === 'medium' ? 'warn' : k.level === 'high' ? 'bad' : 'off');

/** How long a key has: "12 days left", "Expires today", "Expired 2 days ago", or that it has no date. */
export function keyWhen(k: Pick<ApiKeyView, 'daysLeft'>, w: Strings['bt']['keys']['when']): string {
  if (k.daysLeft === undefined) return w.none;
  if (k.daysLeft < 0) return w.expired(-k.daysLeft);
  return k.daysLeft === 0 ? w.today : w.left(k.daysLeft);
}

/** The services a key can be for, by the names they go by; the last one is "Other", in the user's language. */
const SERVICES: Record<Exclude<KeyService, 'other'>, string> = {
  anthropic: 'Anthropic (Claude)',
  xai: 'xAI (Grok)',
  render: 'Render',
  openai: 'OpenAI',
  groq: 'Groq',
  google: 'Google',
  asana: 'Asana',
  twilio: 'Twilio',
  github: 'GitHub',
};
export const KEY_SERVICES: KeyService[] = [...(Object.keys(SERVICES) as Exclude<KeyService, 'other'>[]), 'other'];
export const serviceName = (service: KeyService, other: string): string => (service === 'other' ? other : SERVICES[service]);
