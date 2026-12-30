import { ZONE } from './zone.js';
import { queueOwnerNotice } from './owner-notice.js';
import type { Duty } from '../shared/types.js';
import { queueCommand, sendingPausedUntil } from './bot.js';
import { alertFollowup } from './notify.js';
import { audit, save, state } from './store.js';
import { DIGEST_MOST, digestText, escalationText, reminderText } from './team-text.js';
import { steady } from './vary.js';
import { beingRead } from './team-replies.js';
import { memberOf, openDuties } from './teams.js';

/**
 * The reminders. Every minute each open follow-up is looked at: the first reminder goes out a day before it is due
 * (at once if it was made later than that), a second one when nobody has answered the first within the wait the
 * user set, and after the second goes unanswered the user is told. Nothing goes out on the team's days off or outside
 * the sending hours, and nobody gets more than a few messages a day. A person who answers stops the chain: what the
 * answer means is read in server/team-replies.ts.
 *
 * So the number does not behave like a machine: what one person owes goes in one message, not one each; two messages
 * to the same person are at least twenty minutes apart; people are written to a few minutes apart, never all in the
 * same minute; nothing goes out on the dot (each person has their own few minutes of lateness, new every day); and
 * when WhatsApp stops taking messages, the reminders wait (see sendingPausedUntil).
 */

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
/** Most reminder messages to one person in a day, across everything they owe. */
const MAX_PER_PERSON_DAY = 6;
/** Between two reminder messages to the same person: what falls due in between goes together in the next one. */
const PERSON_GAP_MS = 20 * MINUTE_MS;

/** How late this person's reminders run today, 1 to 9 minutes: the same all day, different tomorrow and for someone else. */
const lateness = (phone: string, now: Date): number => (1 + (steady(`${phone}:${now.toISOString().slice(0, 10)}`) % 9)) * MINUTE_MS;
/** How long after a reminder to one person the next person is written to: 2 to 6 minutes, never the same twice running. */
const gapAfter = (at: string): number => (2 + (steady(at) % 5)) * MINUTE_MS;

/** Whether a message to this person may go out now: not on their team's days off, and inside the sending hours (Riyadh). */
function mayMessageNow(duty: Duty, now: Date): boolean {
  const { fromHour, toHour } = state.teamSettings;
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, weekday: 'short', hour: 'numeric', hourCycle: 'h23' }).formatToParts(now);
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.find((p) => p.type === 'weekday')?.value ?? '');
  const hour = Number(parts.find((p) => p.type === 'hour')?.value);
  const off = state.teams.find((t) => t.id === duty.teamId)?.offDays ?? [5, 6];
  return !off.includes(weekday) && hour >= fromHour && hour < toHour;
}

type Action = { do: 'remind'; n: 1 | 2 | 3 } | { do: 'escalate' } | null;

/** What this follow-up needs now, from what was sent and answered so far. */
export function nextAction(duty: Duty, now: Date): Action {
  if (duty.status === 'done' || duty.status === 'cancelled' || duty.status === 'blocked') return null;
  const wait = state.teamSettings.hoursBetween * 3_600_000;
  const due = Date.parse(duty.due);
  const last = duty.reminders.at(-1);
  const answered = last ? duty.replies.some((r) => r.at > last.at) : false;
  if (duty.status === 'acknowledged') {
    // Said they will do it: nothing more until it falls due, then one reminder, then the user if that goes unanswered.
    if (!duty.reminders.some((r) => r.n === 3)) return now.getTime() >= due ? { do: 'remind', n: 3 } : null;
    return !answered && !duty.escalatedAt && now.getTime() - Date.parse(last!.at) >= wait ? { do: 'escalate' } : null;
  }
  if (!last) return now.getTime() >= due - DAY_MS ? { do: 'remind', n: 1 } : null;
  if (answered) return !duty.reminders.some((r) => r.n === 3) && now.getTime() >= due ? { do: 'remind', n: 3 } : null;
  if (now.getTime() - Date.parse(last.at) < wait) return null;
  if (last.n === 1) return { do: 'remind', n: 2 };
  return duty.escalatedAt ? null : { do: 'escalate' };
}

/** When reminder messages went to this person (to everyone, with no phone), oldest first. One message for several follow-ups counts once. */
const sentAt = (phone?: string): string[] => [...new Set(state.duties.flatMap((d) => (!phone || d.phone === phone ? d.reminders.map((r) => r.at) : [])))].sort();

/** The "did not answer" alert on the user's WhatsApp. True when it is queued or there is no number to send it to. */
function alertOnWhatsApp(duty: Duty, now: Date): boolean {
  try {
    queueOwnerNotice(`🤖 MAAI\n${escalationText(duty)}`, 'MAAI', now.getTime());
    return true;
  } catch (error) {
    console.error('Follow-up alert on WhatsApp failed:', (error as Error).message);
    return false;
  }
}

/** One pass over the open follow-ups. Returns how many messages were sent (reminders and alerts). */
export function teamReminderTick(now = new Date()): number {
  if (!state.teamSettings.enabled) return 0;
  let sent = 0;
  const due = new Map<string, { n: 1 | 2 | 3; duty: Duty }[]>();
  for (const duty of openDuties()) {
    const member = memberOf(duty.phone);
    if (!member) continue;
    if (duty.alertUnsent && alertOnWhatsApp(duty, now)) {
      duty.alertUnsent = false;
      save();
      sent += 1;
    }
    // Their answer is being read this moment: what it says decides what comes next.
    if (beingRead(duty.phone)) continue;
    // Looked at as it was a few minutes ago, so nothing goes out on the dot.
    const then = new Date(now.getTime() - lateness(duty.phone, now));
    const action = nextAction(duty, then);
    if (!action) continue;
    if (action.do === 'escalate') {
      // The user is told at any hour (it is for them, not for the team).
      duty.escalatedAt = now.toISOString();
      audit(`${duty.name} did not answer: ${duty.title}`, 'MAAI', 'done');
      void alertFollowup(`followup:${duty.id}:escalated`, escalationText(duty)).catch((e: Error) => console.error('Follow-up alert failed:', e.message));
      // The WhatsApp copy may have to wait for the device bot: it is tried again on later passes until it is queued.
      duty.alertUnsent = !alertOnWhatsApp(duty, now);
      save();
      sent += 1;
      continue;
    }
    if (!mayMessageNow(duty, now) || !mayMessageNow(duty, then)) continue;
    due.set(duty.phone, [...(due.get(duty.phone) ?? []), { n: action.n, duty }]);
  }
  // WhatsApp is refusing messages: nothing more is pushed at it until the pause ends.
  if (!due.size || sendingPausedUntil(now.getTime())) return sent;
  for (const [phone, all] of due) {
    const member = memberOf(phone)!;
    const before = sentAt(phone);
    if (before.filter((at) => now.getTime() - Date.parse(at) < DAY_MS).length >= MAX_PER_PERSON_DAY) continue;
    if (before.length && now.getTime() - Date.parse(before[before.length - 1]) < PERSON_GAP_MS) continue;
    // One person at a time, a few minutes apart: the others wait for a later pass.
    const lastAny = sentAt().at(-1);
    if (lastAny && now.getTime() - Date.parse(lastAny) < gapAfter(lastAny)) break;
    const items = all.slice(0, DIGEST_MOST);
    // The wording moves on with every message to this person, starting somewhere different for each of them.
    const turn = before.length + (steady(phone) % 12);
    const text = items.length === 1 ? reminderText(items[0].n, items[0].duty, member, turn) : digestText(items, member, turn);
    try {
      queueCommand({ kind: 'reply', phone, toName: member.name, text, automatic: true, tag: 'team' }, now.getTime());
    } catch (error) {
      // The device bot is not connected right now: the same reminder is tried again at the next pass.
      console.error('Team reminder not sent:', (error as Error).message);
      continue;
    }
    for (const { n, duty } of items) duty.reminders.push({ at: now.toISOString(), n, text });
    save();
    sent += 1;
  }
  return sent;
}

/** Starts the minute-by-minute pass. */
export function startTeamReminders(everyMs = 60_000): void {
  setTimeout(() => teamReminderTick(), 30_000).unref();
  setInterval(() => teamReminderTick(), everyMs).unref();
}
