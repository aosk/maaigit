import { describe, expect, it } from 'vitest';
import type { JusticeView, PlatformView } from '../../../../shared/types';
import { strings } from '../../../i18n';
import { addedSummary, allowedCount, dayStats, justiceSummary, minutesSince, siteSummary } from './summary';

const { pf } = strings.en;
const answer = (data: unknown) => ({ ok: true as const, data, fetchedAt: '2026-11-02T10:00:00Z' });
const person = (enabled: boolean, active: boolean) => ({ id: `${enabled}${active}`, name: 'Sample', org: '', phone: '966500000001', enabled, active, inContacts: true, logins: 0, addedAt: '' });
const view = (more: Partial<JusticeView> = {}): JusticeView =>
  ({
    open: true,
    sessionHours: 12,
    people: [person(true, true), person(true, false), person(false, true)],
    log: [],
    ask: { perDay: 50, monthlyUsd: 20, spent: 3, ready: true, otherDailyUsd: 2, other: { dayUsd: 0, usd: 0, questions: 0 } },
    channel: { botOnline: true, twilio: false },
    files: { ready: true, count: 1 },
    skill: { ready: false },
    ...more,
  }) as JusticeView;

describe('my platforms: the site’s card', () => {
  it('says it is not set up without the key, and reading while it is asked', () => {
    expect(siteSummary(undefined, false, pf)).toMatchObject({ level: 'off', state: 'Not set up', nums: [] });
    expect(siteSummary(undefined, true, pf)).toMatchObject({ level: 'off', state: 'Reading…' });
  });

  it('is red when the site does not answer, whatever the reason', () => {
    expect(siteSummary({ ok: false, why: 'unreachable' }, true, pf)).toMatchObject({ level: 'bad', state: 'No answer' });
    expect(siteSummary(null, true, pf)).toMatchObject({ level: 'bad', state: 'No answer' });
  });

  it('shows a working site with its visitors today', () => {
    const s = siteSummary(answer({ status: 'ok', visitors: { today: 1200 } }), true, pf);
    expect(s.level).toBe('ok');
    expect(s.state).toBe('Working');
    expect(s.nums[0]).toEqual({ value: '1,200', label: 'visitors today' });
    expect(s.line).toBe('Working · 1,200 visitors today');
  });

  it('is red when the site says it is down, and amber when one of its parts is', () => {
    expect(siteSummary(answer({ status: 'down' }), true, pf)).toMatchObject({ level: 'bad', state: 'Not working', line: 'Not working' });
    expect(siteSummary(answer({ status: 'ok', health: { database: 'failing' } }), true, pf)).toMatchObject({ level: 'warn', state: 'Needs a look' });
  });

  it('takes an answer of another shape as working, with no numbers', () => {
    expect(siteSummary(answer({ anything: 1 }), true, pf)).toMatchObject({ level: 'ok', state: 'Working', nums: [] });
  });
});

describe('my platforms: the justice platform’s card', () => {
  it('counts only the people who can get a code today', () => {
    expect(allowedCount(view())).toBe(1);
  });

  it('is green when open and able to work, with the allowed people and the month’s spending', () => {
    const s = justiceSummary(view(), pf);
    expect(s).toMatchObject({ level: 'ok', state: 'Open', line: 'Open · one person allowed' });
    expect(s.nums).toEqual([{ value: '1', label: 'allowed' }, { value: '$3.00', label: 'of $20 this month' }]);
  });

  it('is grey when closed on purpose, and keeps its numbers', () => {
    const s = justiceSummary(view({ open: false }), pf);
    expect(s).toMatchObject({ level: 'off', state: 'Closed', line: 'Closed' });
    expect(s.nums).toHaveLength(2);
  });

  it('is amber when open but no code can be sent, nobody can answer, or the other key fails', () => {
    expect(justiceSummary(view({ channel: { botOnline: false, twilio: false } }), pf).level).toBe('warn');
    expect(justiceSummary(view({ channel: { botOnline: false, twilio: true } }), pf).level).toBe('ok');
    expect(justiceSummary(view({ ask: { ...view().ask, ready: false } }), pf).level).toBe('warn');
    expect(justiceSummary(view({ ask: { ...view().ask, provider: { name: 'Other', problem: 'bad key' } } }), pf)).toMatchObject({ level: 'warn', state: 'Needs a look' });
  });

  it('says reading before the answer, and no answer when it could not be read', () => {
    expect(justiceSummary(undefined, pf)).toMatchObject({ level: 'off', state: 'Reading…' });
    expect(justiceSummary(null, pf)).toMatchObject({ level: 'bad', state: 'No answer' });
  });

  it('speaks Arabic with the right number forms', () => {
    const ar = strings.ar.pf;
    expect(justiceSummary(view(), ar).line).toBe('مفتوحة · شخص واحد مسموح له');
    expect(ar.count(2)).toBe('منصتين');
  });
});

describe('my platforms: a platform the user added', () => {
  const NOW = Date.parse('2026-11-02T10:00:00Z');
  const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();
  const added = (more: Partial<PlatformView> = {}): PlatformView => ({ id: 'p1', name: 'Shop', url: 'https://example.com/', addedAt: at(600), alert: true, state: 'up', status: 200, ms: 320, checkedAt: at(1), checks: [], ...more });

  it('adds up the last day: the share that answered, the average and the slowest', () => {
    expect(dayStats([])).toEqual({ count: 0 });
    expect(dayStats([{ at: at(15), ms: 100 }, { at: at(10), ms: null }, { at: at(5), ms: 300 }, { at: at(0), ms: 200 }])).toEqual({ count: 4, uptime: 75, average: 200, slowest: 300 });
    expect(dayStats([{ at: at(5), ms: null }, { at: at(0), ms: null }])).toEqual({ count: 2, uptime: 0, average: undefined, slowest: undefined });
  });

  it('counts whole minutes, never below zero', () => {
    expect(minutesSince(at(12), NOW)).toBe(12);
    expect(minutesSince(new Date(NOW + 90_000).toISOString(), NOW)).toBe(0);
  });

  it('is green with its speed while it answers', () => {
    const s = addedSummary(added({ ms: 1320, checks: [{ at: at(5), ms: 300 }, { at: at(0), ms: 1320 }] }), pf, NOW);
    expect(s).toMatchObject({ id: 'p1', level: 'ok', state: 'Working', line: 'Working · 1,320 ms' });
    expect(s.nums).toEqual([{ value: '1,320', label: 'ms to answer' }, { value: '100%', label: 'answered' }]);
  });

  it('is red with how long it has been down', () => {
    const s = addedSummary(added({ state: 'down', ms: undefined, why: 'timeout', downSince: at(25), checks: [{ at: at(25), ms: null }, { at: at(20), ms: null }] }), pf, NOW);
    expect(s).toMatchObject({ level: 'bad', state: 'Not working', line: 'No answer for 25 minutes' });
    expect(s.nums).toEqual([{ value: '0%', label: 'answered' }]);
    expect(addedSummary(added({ state: 'down', ms: undefined }), pf, NOW).line).toBe('Not working');
  });

  it('is grey before its first check', () => {
    expect(addedSummary(added({ state: 'unknown', ms: undefined, status: undefined, checkedAt: undefined }), pf, NOW)).toMatchObject({ level: 'off', state: 'Not checked yet', nums: [] });
  });

  it('speaks Arabic with the right forms of minutes', () => {
    const a = strings.ar.pf.a;
    expect([0, 1, 2, 5, 11, 45, 120, 180, 600, 720, 2880, 4320, 20160].map((n) => a.minutes(n))).toEqual(['أقل من دقيقة', 'دقيقة', 'دقيقتين', '5 دقايق', '11 دقيقة', '45 دقيقة', 'ساعتين', '3 ساعات', '10 ساعات', '12 ساعة', 'يومين', '3 أيام', '14 يوم']);
    expect(addedSummary(added({ state: 'down', ms: undefined, downSince: at(2) }), strings.ar.pf, NOW).line).toBe('ما يرد من دقيقتين');
  });
});
