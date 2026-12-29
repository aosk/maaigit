import { describe, expect, it } from 'vitest';
import type { HealthCheck, HealthLevel, HealthReport } from '../../../../shared/types';
import { AREAS, LINKS, areaOf, areaView, dayPart, fixLink, headline, healthParts, lastSeen, lastSeenFrom, markSeen, said } from './health';

const check = (id: string, status: HealthLevel, more: Partial<HealthCheck> = {}): HealthCheck => ({ id, name: id, status, detail: 'Sample detail.', ...more });
const report = (checks: HealthCheck[], status: HealthReport['status'] = 'ok'): HealthReport => ({ status, checkedAt: '2026-11-02T10:00:00Z', startedAt: '2026-11-01T10:00:00Z', checks });

describe('monitoring: the parts in numbers', () => {
  it('counts what works, what needs the user and what is not set up, with the share working of those set up', () => {
    const parts = healthParts(report([check('server', 'ok'), check('claude', 'ok'), check('keys', 'warn'), check('bot', 'fail'), check('whatsapp', 'off')], 'fail'));
    expect(parts).toMatchObject({ working: 2, off: 1, pct: 50 });
  });

  it('puts what has stopped before what only needs a look', () => {
    const parts = healthParts(report([check('keys', 'warn'), check('bot', 'fail'), check('news', 'warn')], 'fail'));
    expect(parts.needs.map((c) => c.id)).toEqual(['bot', 'keys', 'news']);
  });

  it('is whole before anything was read and when nothing is set up', () => {
    expect(healthParts(null)).toEqual({ needs: [], working: 0, off: 0, pct: 100 });
    expect(healthParts(report([check('whatsapp', 'off')]))).toMatchObject({ working: 0, off: 1, pct: 100 });
  });
});

describe('monitoring: the one sentence', () => {
  it('is still looking before the report arrives', () => {
    expect(headline(null)).toEqual({ kind: 'looking' });
  });

  it('says how many parts work when all do', () => {
    expect(headline(report([check('server', 'ok'), check('claude', 'ok'), check('whatsapp', 'off')]))).toEqual({ kind: 'all', working: 2 });
  });

  it('names the one thing that needs the user', () => {
    expect(headline(report([check('server', 'ok'), check('keys', 'warn')], 'warn'))).toMatchObject({ kind: 'one', check: { id: 'keys' } });
  });

  it('counts several, and says whether anything has stopped', () => {
    expect(headline(report([check('keys', 'warn'), check('news', 'warn')], 'warn'))).toEqual({ kind: 'many', count: 2, stopped: false });
    expect(headline(report([check('keys', 'warn'), check('bot', 'fail')], 'fail'))).toEqual({ kind: 'many', count: 2, stopped: true });
  });
});

describe('monitoring: every part by area', () => {
  it('puts each check under its area, and one it does not know with the core', () => {
    expect(areaOf(check('gmail', 'ok')).id).toBe('messages');
    expect(areaOf(check('asana', 'ok')).id).toBe('calendar');
    expect(areaOf(check('snb-bot', 'ok')).id).toBe('stocks');
    expect(areaOf(check('something-new', 'ok')).id).toBe('core');
  });

  it('has every check in one area only', () => {
    const ids = AREAS.flatMap((a) => a.ids);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('splits an area into what is set up (what is wrong first) and what is not, with its worst state', () => {
    const v = areaView(report([check('gmail', 'ok'), check('bot', 'fail'), check('replies', 'warn'), check('whatsapp', 'off'), check('server', 'ok')], 'fail'), 'messages');
    expect(v?.set.map((c) => c.id)).toEqual(['bot', 'replies', 'gmail']);
    expect(v?.notSet.map((c) => c.id)).toEqual(['whatsapp']);
    expect(v).toMatchObject({ worst: 'fail', issues: 2 });
  });

  it('is working when all that is set up works, and not set up when nothing is', () => {
    expect(areaView(report([check('calendar', 'ok'), check('asana', 'off')]), 'calendar')).toMatchObject({ worst: 'ok', issues: 0 });
    expect(areaView(report([check('asana', 'off')]), 'calendar')).toMatchObject({ worst: 'off', issues: 0, set: [] });
  });

  it('has nothing to show for an area with no parts', () => {
    expect(areaView(report([check('server', 'ok')]), 'stocks')).toBeNull();
  });
});

describe('monitoring: where each check is fixed', () => {
  it('sends the hosting and the server to usage, the keys to their list, and the bot and its replies to the bots', () => {
    expect(fixLink(check('render', 'warn'))).toBe('#/settings/monitor/usage-hosting');
    expect(fixLink(check('server', 'fail'))).toBe('#/settings/monitor/usage-hosting');
    expect(fixLink(check('keys', 'warn'))).toBe('#/settings/links/keys');
    expect(fixLink(check('bot', 'fail'))).toBe('#/settings/whatsapp/bot-status');
    expect(fixLink(check('replies', 'warn'))).toBe('#/settings/whatsapp/whatsapp');
  });

  it('sends the news to the news and the platform’s AI to the justice platform', () => {
    expect(fixLink(check('news', 'warn'))).toBe('#/news');
    expect(fixLink(check('platform-ai', 'warn'))).toBe('#/settings/platforms/justice');
  });

  it('sends the rest to where their area is managed, and the core parts with no page nowhere', () => {
    expect(fixLink(check('gmail', 'warn'))).toBe(LINKS.bot);
    expect(fixLink(check('whatsapp', 'warn'))).toBe(LINKS.bot);
    expect(fixLink(check('calendar', 'warn'))).toBe('#/settings/links');
    expect(fixLink(check('asana', 'warn'))).toBe('#/settings/links');
    expect(fixLink(check('stocksmart-prices', 'warn'))).toBe('#/stocks');
    expect(fixLink(check('snb-bot', 'fail'))).toBe('#/stocks');
    expect(fixLink(check('claude', 'fail'))).toBeUndefined();
    expect(fixLink(check('storage', 'fail'))).toBeUndefined();
    expect(fixLink(check('push', 'warn'))).toBeUndefined();
  });
});

describe('monitoring: the greeting', () => {
  it('follows the hour of the day', () => {
    expect([0, 4].map(dayPart)).toEqual(['night', 'night']);
    expect([5, 11].map(dayPart)).toEqual(['morning', 'morning']);
    expect([12, 16].map(dayPart)).toEqual(['afternoon', 'afternoon']);
    expect([17, 23].map(dayPart)).toEqual(['evening', 'evening']);
  });
});

describe('monitoring: since you last looked', () => {
  const now = Date.parse('2026-11-02T10:00:00Z');
  const hour = 3_600_000;

  it('looks back to the last visit', () => {
    expect(lastSeenFrom(String(now - 3 * hour), now)).toBe(now - 3 * hour);
  });

  it('looks back a day at most', () => {
    expect(lastSeenFrom(String(now - 72 * hour), now)).toBe(now - 24 * hour);
  });

  it('looks back twelve hours when no visit was saved or what was saved is not a time', () => {
    expect(lastSeenFrom(null, now)).toBe(now - 12 * hour);
    expect(lastSeenFrom('', now)).toBe(now - 12 * hour);
    expect(lastSeenFrom('not a time', now)).toBe(now - 12 * hour);
    expect(lastSeenFrom('0', now)).toBe(now - 12 * hour);
  });

  it('still answers where nothing can be saved on the device', () => {
    expect(() => markSeen(now)).not.toThrow();
    expect(lastSeen(now)).toBe(now - 12 * hour);
  });
});

describe('the language of a check', () => {
  const both = { detail: 'Not connected.', fix: 'Link it.', ar: { detail: 'غير مربوط.', fix: 'اربطه.' } };
  it('shows Arabic to an Arabic reader and English to an English one', () => {
    expect(said(both, 'ar')).toEqual({ detail: 'غير مربوط.', fix: 'اربطه.' });
    expect(said(both, 'en')).toEqual({ detail: 'Not connected.', fix: 'Link it.' });
  });
  it('falls back to English when an older server sent no Arabic', () => {
    expect(said({ detail: 'Not connected.', fix: 'Link it.' }, 'ar')).toEqual({ detail: 'Not connected.', fix: 'Link it.' });
    expect(said({ detail: 'Fine.', ar: { detail: 'تمام.' } }, 'ar')).toEqual({ detail: 'تمام.', fix: undefined });
  });
});
