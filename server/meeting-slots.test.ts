import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, { MAAI_DATA_DIR: '/tmp/claude-0/meeting-slots-data', MAAI_DATA_FILE: '/tmp/claude-0/meeting-slots-data/store.json' });
});

import { bookable, bookableAnyDay, freeAt, freeSlots, overlapping } from './meeting-slots';
import { state } from './store';

/** A moment written as a clock in Riyadh. */
const at = (riyadh: string) => new Date(`${riyadh}+03:00`);
const NOW = at('2026-11-16T08:00:00').getTime(); // a Monday
const HOUR = 3_600_000;

beforeEach(() => {
  state.events = [];
});

describe('meeting slots: the times a reply may book', () => {
  it('takes working days only, Sunday to Thursday', () => {
    const days = ['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-21', '2026-11-22'];
    expect(days.map((d) => bookable(at(`${d}T10:30:00`), 30, NOW))).toEqual([true, true, true, true, false, false, true]);
  });

  it('takes 10 to 4 on the hour or the half hour, by the clock in Riyadh and not the server', () => {
    const clock = (t: string) => bookable(at(`2026-11-17T${t}:00`), 30, NOW);
    expect(['09:30', '10:00', '10:30', '16:00', '16:30', '10:15', '10:45'].map(clock)).toEqual([false, true, true, true, false, false, false]);
    // The same moment given in UTC is the same answer: 07:00Z is 10:00 in Riyadh.
    expect(bookable(new Date('2026-11-17T07:00:00Z'), 30, NOW)).toBe(true);
    expect(bookable(new Date('2026-11-17T10:00:00Z'), 30, NOW)).toBe(true);
    expect(bookable(new Date('2026-11-17T06:00:00Z'), 30, NOW)).toBe(false);
  });

  it('refuses a time too soon, more than a week off, or not a time at all', () => {
    expect(bookable(at('2026-11-16T10:00:00'), 30, at('2026-11-16T09:30:00').getTime())).toBe(false);
    expect(bookable(at('2026-11-16T10:30:00'), 30, at('2026-11-16T09:30:00').getTime())).toBe(true);
    expect(bookable(at('2026-11-24T10:00:00'), 30, NOW)).toBe(false);
    expect(bookable(new Date('nonsense'), 30, NOW)).toBe(false);
  });

  it('keeps a quarter of an hour clear on both sides of what is on the calendar', () => {
    state.events = [{ id: 'e1', title: 'Busy', start: at('2026-11-17T10:30:00').toISOString(), minutes: 30 }];
    const clock = (t: string) => bookable(at(`2026-11-17T${t}:00`), 30, NOW);
    expect(['10:00', '10:30', '11:00'].map(clock)).toEqual([false, false, false]);
    expect(overlapping(at('2026-11-17T10:00:00'), 30)).toBeUndefined();
    expect(overlapping(at('2026-11-17T10:00:00'), 30, 15 * 60_000)?.id).toBe('e1');
  });

  it('does not let an all-day entry or a sample event block an hour', () => {
    state.events = [
      { id: 'd1', title: 'Holiday', start: at('2026-11-17T00:00:00').toISOString(), minutes: 1440, allDay: true },
      { id: 'd2', title: 'Sample', start: at('2026-11-17T10:00:00').toISOString(), minutes: 60, demo: true },
    ];
    expect(bookable(at('2026-11-17T10:00:00'), 30, NOW)).toBe(true);
  });

  it('with any free time allowed, takes weekends too, from 8 in the morning to 11 at night, an hour ahead at least', () => {
    const clock = (t: string) => bookableAnyDay(at(`2026-11-20T${t}:00`), 30, NOW); // a Friday
    expect(['07:30', '08:00', '22:30', '23:00'].map(clock)).toEqual([false, true, true, false]);
    expect(bookableAnyDay(at('2026-11-16T08:30:00'), 30, NOW)).toBe(false);
    expect(freeAt(at('2026-11-16T08:30:00'), 30, NOW)).toBe(true);
    expect(freeAt(at('2026-11-16T07:30:00'), 30, NOW)).toBe(false);
  });
});

describe('meeting slots: the times offered', () => {
  it('offers at most two a day, two hours apart, each at least two hours away and bookable', () => {
    const slots = freeSlots('en', NOW, 6);
    expect(slots).toHaveLength(6);
    const perDay = new Map<string, number[]>();
    for (const s of slots) {
      const t = Date.parse(s.start);
      expect(t - NOW).toBeGreaterThanOrEqual(2 * HOUR);
      expect(bookable(new Date(t), 60, NOW)).toBe(true);
      const day = new Date(t + 3 * HOUR).toISOString().slice(0, 10);
      perDay.set(day, [...(perDay.get(day) ?? []), t]);
    }
    for (const times of perDay.values()) {
      expect(times.length).toBeLessThanOrEqual(2);
      if (times.length === 2) expect(times[1] - times[0]).toBeGreaterThanOrEqual(2 * HOUR);
    }
    expect([...perDay.keys()].some((d) => d === '2026-11-20' || d === '2026-11-21')).toBe(false);
  });

  it('labels a time by the clock in Riyadh, in the language asked for', () => {
    const [first] = freeSlots('en', NOW, 1);
    expect(first.start).toBe(at('2026-11-16T10:00:00').toISOString());
    expect(first.label).toMatch(/Monday/);
    expect(first.label).toMatch(/10:00/);
    expect(freeSlots('ar', NOW, 1)[0].label).toMatch(/الاثنين/);
  });
});
