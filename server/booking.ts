import type { CalendarEvent, CardMeeting } from '../shared/types.js';
import { mirrorToGoogle } from './gwrite.js';
import { prayerAt, overlapping } from './meeting-slots.js';
import { id, save, state } from './store.js';

/** Putting agreed times in the calendar: from an approval card, a WhatsApp conversation or the assistant. */

/** The time a reply's card puts in the calendar, with what the user should know first (something else then, a prayer). */
export function cardMeeting(title: string, start: Date, minutes: number): CardMeeting {
  const clash = overlapping(start, minutes)?.title;
  return { title, start: start.toISOString(), minutes, ...(clash ? { clash } : {}), ...(prayerAt(start, minutes) ? { prayer: true } : {}) };
}

/** Adds a meeting to MAAI's calendar, and to Google Calendar when it is connected. */
export async function putInCalendar(event: Omit<CalendarEvent, 'id' | 'bookedByMaai'>): Promise<{ event: CalendarEvent; google: Awaited<ReturnType<typeof mirrorToGoogle>> }> {
  const added: CalendarEvent = { ...event, id: id(), bookedByMaai: true };
  state.events.push(added);
  save();
  return { event: added, google: await mirrorToGoogle(added) };
}
