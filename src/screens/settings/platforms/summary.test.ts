import { describe, expect, it } from 'vitest';
import type { JusticeView } from '../../../../shared/types';
import { strings } from '../../../i18n';
import { allowedCount, justiceSummary, siteSummary } from './summary';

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
