import type { InboxMessage, Proposal } from '../shared/types.js';
import { cleanText } from './ai/untrusted.js';
import { cardMeeting, putInCalendar } from './booking.js';
import { isStranger, knownName, type Written } from './intake.js';
import { bookable, bookableAnyDay, slotLabel } from './meeting-slots.js';
import { alertMessage } from './notify.js';
import { agentEnabled, audit, id, save, state, type IntakeState } from './store.js';

/**
 * The meeting part of MAAI's first answer on WhatsApp: the time a person asked for, whether it may be booked without
 * asking the user, the card that asks them, the booking itself, and the alert that it was booked.
 */

/** The exact time this person agreed to or suggested, if it is one to act on: a saved contact, still to come, nothing booked yet. */
export function askedTime(phone: string, result: Written, round: IntakeState, now: number): { at: Date; minutes: number } | null {
  if (!result.meeting.start || round.booked || isStranger(phone)) return null;
  const at = new Date(result.meeting.start);
  const time = at.getTime();
  if (!Number.isFinite(time) || time <= now || time > now + 90 * 86_400_000) return null;
  return { at, minutes: result.meeting.minutes >= 45 ? 60 : 30 };
}

/** Whether the user lets this time be booked without being asked. */
export function bookNow(at: Date, minutes: number, now: number): boolean {
  if (!agentEnabled('booking') || state.replyRules.booking === 'ask') return false;
  return bookable(at, minutes, now) || (state.replyRules.booking === 'any' && bookableAnyDay(at, minutes, now));
}

const personName = (phone: string, from: string) => (state.replyRules.knowContacts && knownName(phone)) || cleanText(from, 40) || `+${phone}`;
const meetingTitle = (phone: string, from: string, topic: string) => {
  const about = cleanText(topic, 60);
  return `لقاء مع ${personName(phone, from)}${about ? ` · ${about}` : ''}`;
};

/** One card for the user: the answer that confirms the time, and the time for the calendar. Replaces an earlier one for this person. */
export async function offerCard(message: InboxMessage, asked: { at: Date; minutes: number }, result: Written, lang: 'ar' | 'en', now: number): Promise<void> {
  const phone = message.phone!;
  const name = personName(phone, message.from);
  for (const p of state.proposals) if (p.kind === 'whatsapp' && p.asked && p.phone === phone && p.status === 'pending') p.status = 'cancelled';
  const meeting = cardMeeting(meetingTitle(phone, message.from, result.meeting.topic), asked.at, asked.minutes);
  const when = slotLabel(asked.at, lang);
  const card: Proposal = {
    id: id(),
    kind: 'whatsapp',
    status: 'pending',
    title: `WhatsApp to ${name}`,
    toName: name,
    phone,
    body: lang === 'ar' ? `تمام، ثبتنا موعدنا ${when}.` : `Great, we are set for ${when}.`,
    canSend: true,
    asked: true,
    meeting,
  };
  state.proposals.push(card);
  save();
  audit(`Proposed a reply and a meeting with ${name}`, 'MAAI', 'done');
  await alertMessage(`meeting-ask:${phone}:${now}`, (l) => ({
    title: l === 'ar' ? `📅 ${name}: موعد ينتظر موافقتك` : `📅 ${name}: a time waiting for you`,
    body: `${slotLabel(asked.at, l)}${meeting.clash ? (l === 'ar' ? ' · عندك موعد وقتها' : ' · you have something then') : ''}${l === 'ar' ? ' · افتح الرسالة ووافق' : ' · open the message to approve'}`,
  })).catch((error: Error) => console.error('Could not send the meeting alert:', error.message));
}

/** Puts the accepted time in the calendar (and Google Calendar). Returns Google's error, if adding it there failed. */
export async function book(phone: string, from: string, at: Date, minutes: number, topic: string, summary: string, round: IntakeState): Promise<string | null> {
  const adding = putInCalendar({
    title: meetingTitle(phone, from, topic),
    start: at.toISOString(),
    minutes,
    description: [`طلبه عبر واتساب (+${phone})`, cleanText(summary, 400)].filter(Boolean).join('\n'),
  });
  audit(`Booked a meeting with ${personName(phone, from)} from WhatsApp`, 'MAAI', 'done');
  const { event, google } = await adding;
  round.booked = event.id;
  save();
  return google?.status === 'failed' ? google.error : null;
}

/** Tells the user a meeting was booked for them, and whether Google Calendar has it. */
export async function tellBooked(message: InboxMessage, at: Date, googleError: string | null, now: number): Promise<void> {
  const name = cleanText(message.from, 40) || `+${message.phone}`;
  await alertMessage(`meeting:${message.phone}:${now}`, (lang) => ({
    title: lang === 'ar' ? `📅 موعد جديد مع ${name}` : `📅 New meeting with ${name}`,
    body: `${slotLabel(at, lang)}${googleError ? (lang === 'ar' ? ' · ما انضاف لتقويم Google' : ' · not added to Google Calendar') : ''}`,
  })).catch((error: Error) => console.error('Could not send the meeting alert:', error.message));
}
