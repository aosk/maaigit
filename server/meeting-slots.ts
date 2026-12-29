import { ZONE, zoneOffsetMs } from './zone.js';
import { clashesWithPrayer, prayersFor } from '../shared/prayer.js';
import type { CalendarEvent } from '../shared/types.js';
import { config } from './config.js';
import { allEvents } from './store.js';

/**
 * Free times the WhatsApp replies may offer someone who asks to meet. Only times: never what the user has on.
 * Working days Sunday to Thursday, meetings starting between 10:00 and 16:00 Riyadh time, offered at least two
 * hours ahead, clear of every calendar event (with a gap around it) and of prayer times.
 */

const FIRST_HOUR = 10;
const LAST_HOUR = 16;
/** Kept free before and after each event. */
const GAP_MS = 15 * 60_000;
/** The longest meeting booked this way; every offered time has this much room. */
const MEETING_MINUTES = 60;
const DAYS_AHEAD = 7;
/** Times offered are at least two hours away; one accepted a little later (the person took time to answer) is still booked. */
const OFFER_LEAD_MS = 2 * 3_600_000;
const BOOK_LEAD_MS = 60 * 60_000;
const PER_DAY = 2;

export interface Slot {
  /** ISO start (UTC), exactly as the reply must give it back to book it. */
  start: string;
  /** How a person reads it, in Riyadh time. */
  label: string;
}

const label = (at: Date, lang: 'ar' | 'en') =>
  new Intl.DateTimeFormat(lang === 'ar' ? 'ar-SA-u-ca-gregory-nu-latn' : 'en-US', { timeZone: ZONE, weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' }).format(at);

/** What is on the calendar in [start, start+minutes), `gap` around it included. */
export function overlapping(start: Date, minutes: number, gap = 0): CalendarEvent | undefined {
  const from = start.getTime() - gap;
  const to = start.getTime() + minutes * 60_000 + gap;
  return allEvents().find((e) => {
    // All-day entries (birthdays, reminders, holidays) do not block hours.
    if (e.demo || e.allDay) return false;
    const s = Date.parse(e.start);
    return s < to && s + e.minutes * 60_000 > from;
  });
}

export const prayerAt = (start: Date, minutes: number): boolean => Boolean(clashesWithPrayer(start, minutes, prayersFor(start, config.latitude, config.longitude)));

/** Whether [start, start+minutes) is clear of the calendar (with the gap) and of prayers. */
const isFree = (start: Date, minutes: number): boolean => !overlapping(start, minutes, GAP_MS) && !prayerAt(start, minutes);

/** Whether a time is still to come (within a year) and free, whatever the day or hour. */
export function freeAt(start: Date, minutes: number, now = Date.now()): boolean {
  return start.getTime() > now && start.getTime() < now + 365 * 86_400_000 && isFree(start, minutes);
}

/** Any day, from 8 in the morning to 11 at night: what someone may be given when the user lets any free time be booked. */
export function bookableAnyDay(start: Date, minutes: number, now = Date.now()): boolean {
  const hour = new Date(start.getTime() + zoneOffsetMs(start)).getUTCHours();
  return freeAt(start, minutes, now + BOOK_LEAD_MS) && hour >= 8 && hour < 23;
}

/** Whether a time is one the replies may book: a working hour, far enough ahead, and still free. */
export function bookable(start: Date, minutes: number, now = Date.now(), lead = BOOK_LEAD_MS): boolean {
  if (!Number.isFinite(start.getTime()) || start.getTime() < now + lead || start.getTime() > now + DAYS_AHEAD * 86_400_000) return false;
  const local = new Date(start.getTime() + zoneOffsetMs(start));
  const day = local.getUTCDay();
  const hour = local.getUTCHours() + local.getUTCMinutes() / 60;
  if (day === 5 || day === 6 || hour < FIRST_HOUR || hour > LAST_HOUR || local.getUTCMinutes() % 30) return false;
  return isFree(start, minutes);
}

/** Up to `count` free times over the next week, at most two a day, spread across the day. */
export function freeSlots(lang: 'ar' | 'en', now = Date.now(), count = 6): Slot[] {
  const slots: Slot[] = [];
  const todayLocal = Math.floor((now + zoneOffsetMs(now)) / 86_400_000) * 86_400_000;
  for (let d = 0; d <= DAYS_AHEAD && slots.length < count; d++) {
    const dayStart = todayLocal + d * 86_400_000 - zoneOffsetMs(todayLocal + d * 86_400_000);
    const found: Date[] = [];
    for (let h = FIRST_HOUR; h <= LAST_HOUR && found.length < PER_DAY; h += 0.5) {
      const at = new Date(dayStart + h * 3_600_000);
      // A second time the same day is at least two hours after the first, so the person gets a real choice.
      if (found.length && at.getTime() - found[0].getTime() < 2 * 3_600_000) continue;
      if (bookable(at, MEETING_MINUTES, now, OFFER_LEAD_MS)) found.push(at);
    }
    for (const at of found) if (slots.length < count) slots.push({ start: at.toISOString(), label: label(at, lang) });
  }
  return slots;
}

export const slotLabel = label;
