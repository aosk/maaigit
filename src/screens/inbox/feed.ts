import type { FeedItem, InboxMessage, Lang } from '../../../shared/types';
import { dayHeading, sameDay } from '../../format';
import { stripBidi } from '../../links';
import type { useSettings } from '../../settings';

/** The WhatsApp sender's number as +digits, left to right and isolated, or null (email, groups, pasted messages). */
export function senderPhone(item: { channel: string; message?: InboxMessage }): string | null {
  const digits = (item.message?.phone ?? '').replace(/\D/g, '');
  return item.channel === 'whatsapp' && !item.message?.group && digits ? `+${digits}` : null;
}

/** Names that arrived from more than one number: a stranger can copy a name, never a number. */
export function clashingNames(items: FeedItem[]): Set<string> {
  const numbers = new Map<string, Set<string>>();
  for (const i of items) {
    const phone = senderPhone(i);
    if (!phone) continue;
    const name = stripBidi(i.from).trim().toLowerCase();
    numbers.set(name, (numbers.get(name) ?? new Set()).add(phone));
  }
  return new Set([...numbers].filter(([, set]) => set.size > 1).map(([name]) => name));
}

/** How often the open Inbox looks again: the device bot delivers about once an hour. */
export const RELOAD_MS = 10 * 60_000;
/** How long a deleted email can be brought back before it goes to Gmail's Trash. */
export const UNDO_MS = 6000;
/** The attention card names at most this many messages. */
export const ATTENTION_MAX = 3;

export type StatusFilter = 'all' | 'reply' | 'unread';
export type SourceFilter = 'all' | 'email' | 'whatsapp';

/** Needs a reply first, then what the sender called urgent, then what maai rates important, then the newest. */
export function attentionOrder(a: FeedItem, b: FeedItem): number {
  const score = (i: FeedItem) => (i.needsReply === 'yes' ? 4 : 0) + (i.urgentSaid ? 2 : 0) + (i.priority === 'high' ? 1 : 0);
  return score(b) - score(a) || b.at.localeCompare(a.at);
}

/** One or two letters for the round picture: the first letters of the first two words. */
export function initials(name: string): string {
  const words = name.replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '؟';
  return (words.length > 1 && /\p{Script=Latin}/u.test(words[0]) ? words[0][0] + words[1][0] : words[0][0]).toUpperCase();
}

export const dayKey = (iso: string) => new Date(iso).toDateString();

/** «اليوم», «أمس», then the date. */
export function dayLabel(iso: string, now: Date, t: ReturnType<typeof useSettings>['t'], lang: Lang): string {
  if (sameDay(iso, now)) return t.dayToday;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(iso, yesterday)) return t.dayYesterday;
  return dayHeading(iso, lang);
}

/** Where to open it outside maai: the WhatsApp chat, or Gmail searched for that email. */
export function sourceLink(item: FeedItem): { href: string; label: 'openInGmail' | 'openInWhatsApp' } | null {
  if (item.channel === 'whatsapp' && item.message?.phone && !item.message.group) return { href: `https://wa.me/${item.message.phone}`, label: 'openInWhatsApp' };
  if (item.source === 'gmail' && item.address) {
    const query = `from:${item.address}${item.subject ? ` subject:"${item.subject.replace(/"/g, '')}"` : ''}`;
    return { href: `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(query)}`, label: 'openInGmail' };
  }
  return null;
}
