import { describe, expect, it } from 'vitest';
import type { HealthCheck, HealthReport, StatusInfo } from '../../../shared/types';
import { strings } from '../../i18n';
import { connStates, headline, healthCount, linksCount, needsOf } from './attention';
import { DOORS, ITEMS, findItems, hrefOf, itemAt, pushRecent, readDoor } from './doors';

const { cc } = strings.en;
const ar = strings.ar.cc;
const status = (more: Partial<StatusInfo> = {}): StatusInfo => ({ aiConfigured: true, model: 'm', location: { latitude: 0, longitude: 0, timezone: 'UTC' }, ...more });
const check = (id: string, s: HealthCheck['status'], more: Partial<HealthCheck> = {}): HealthCheck => ({ id, name: id, status: s, detail: `${id} detail`, ...more });
const report = (checks: HealthCheck[]): HealthReport => ({ status: 'ok', checkedAt: '', startedAt: '', checks });

describe('control centre: the doors and their search', () => {
  it('gives every item a door that exists, a title in both languages, and an address', () => {
    for (const item of ITEMS) {
      expect(DOORS).toContain(item.door);
      expect(cc.items[item.id]).toBeTruthy();
      expect(ar.items[item.id]).toBeTruthy();
      expect(hrefOf(item)).toMatch(/^#\//);
    }
    expect(Object.keys(cc.items).sort()).toEqual(ITEMS.map((i) => i.id).sort());
  });

  it('finds an item by its title, by another word for it, and by its door, in Arabic or English', () => {
    const ids = (q: string, words = cc) => findItems(q, words).map((i) => i.id);
    expect(ids('courier')[0]).toBe('courier');
    expect(ids('مندوب', ar)[0]).toBe('courier');
    expect(ids('المناديب', ar)).toContain('courier');
    expect(ids('face id')[0]).toBe('security');
    expect(ids('هدوء', ar)).toEqual(['reply']);
    expect(ids('الإشعارات', ar)[0]).toBe('notifications');
    expect(ids('اشعارات', ar)[0]).toBe('notifications');
    expect(ids('dark')).toEqual(['look']);
    expect(ids('منصاتي', ar)[0]).toBe('platforms');
    expect(ids('العدلية', ar)[0]).toBe('justice');
    expect(ids('visitors')).toEqual(['site']);
    expect(ids('أضف منصة', ar)[0]).toBe('addPlatform');
    expect(hrefOf(ITEMS.find((i) => i.id === 'addPlatform')!)).toBe('#/settings/platforms/add');
    expect(ids('رقم الطلب', ar)).toEqual(['botOrder']);
    expect(ids('رمز الموافقة', ar)[0]).toBe('botPin');
    expect(ids('مفتاح البوت', ar)[0]).toBe('botKey');
    expect(ids('pairing code')).toEqual(['botLink']);
    expect(ids('المفاتيح', ar)[0]).toBe('keys');
    expect(ids('سجل العمليات', ar)[0]).toBe('audit');
    expect(ids('الوكلاء', ar)[0]).toBe('agents');
    expect(ids('trading bot')[0]).toBe('tradingBot');
    expect(ids('whatsapp')).toEqual(expect.arrayContaining(['reply', 'courier', 'connections']));
  });

  it('puts a match in the title before a match in the other words, and finds nothing for nothing', () => {
    expect(findItems('contacts', cc)[0].id).toBe('contacts');
    expect(findItems('', cc)).toEqual([]);
    expect(findItems('   ', cc)).toEqual([]);
    expect(findItems('zzzz', cc)).toEqual([]);
  });

  it('needs every word typed', () => {
    expect(findItems('team reminders', cc).map((i) => i.id)).toEqual(['teamReminders']);
    expect(findItems('team zzzz', cc)).toEqual([]);
  });

  it('sends an item to its door’s page with its section, or to its own address', () => {
    const by = (id: string) => ITEMS.find((i) => i.id === id)!;
    expect(hrefOf(by('people'))).toBe('#/settings/people');
    expect(hrefOf(by('justice'))).toBe('#/settings/platforms/justice');
    expect(hrefOf(by('site'))).toBe('#/settings/platforms/site');
    expect(hrefOf(by('courier'))).toBe('#/settings/whatsapp/courier');
    expect(hrefOf(by('profile'))).toBe('#/profile');
  });

  it('keeps everything the old admin page had inside the doors: nothing points outside the control centre', () => {
    for (const item of ITEMS) expect(hrefOf(item).startsWith('#/settings/') || hrefOf(item) === '#/profile', item.id).toBe(true);
    const at = (id: string) => hrefOf(ITEMS.find((i) => i.id === id)!);
    // The WhatsApp bot and its budget, the keys and the trading bot, the audit log, usage and the agents.
    expect(['botSetup', 'botLink', 'botKey', 'botOrder', 'botPin', 'waBudget'].map(at)).toEqual(['bot-status', 'bot-link', 'bot-key', 'bot-order', 'bot-pin', 'wa-budget'].map((g) => `#/settings/whatsapp/${g}`));
    expect([at('keys'), at('tradingBot')]).toEqual(['#/settings/links/keys', '#/settings/links/trading-bot']);
    expect(at('audit')).toBe('#/settings/alerts/audit');
    expect(['parts', 'usage', 'activity', 'tokens', 'claudeUsage', 'agents', 'stockAgents'].map(at)).toEqual(['mo-parts', 'usage-hosting', 'usage-activity', 'usage-tokens', 'usage-claude', 'agents', 'stock-agents'].map((g) => `#/settings/monitor/${g}`));
  });

  it('reads the door and the section from the address, and the home from anything else', () => {
    expect(readDoor('#/settings')).toEqual({ door: '', open: '' });
    expect(readDoor('#/settings/people')).toEqual({ door: 'people', open: '' });
    expect(readDoor('#/settings/whatsapp/courier')).toEqual({ door: 'whatsapp', open: 'courier' });
    expect(readDoor('#/settings/nowhere/x')).toEqual({ door: '', open: '' });
    expect(readDoor('')).toEqual({ door: '', open: '' });
  });

  it('remembers what was opened lately, the newest first, each once, four at most', () => {
    expect(pushRecent(['a', 'b'], 'b')).toEqual(['b', 'a']);
    expect(pushRecent(['a', 'b', 'c', 'd'], 'e')).toEqual(['e', 'a', 'b', 'c']);
    expect(itemAt('whatsapp', 'courier')?.id).toBe('courier');
    expect(itemAt('platforms', 'justice')?.id).toBe('justice');
    expect(itemAt('platforms', '')?.id).toBe('platforms');
    expect(itemAt('people', '')?.id).toBe('people');
    expect(itemAt('monitor', '')?.id).toBe('health');
    expect(itemAt('look', 'nowhere')).toBeUndefined();
  });
});

describe('control centre: what needs the user', () => {
  it('says all is well when nothing is wrong', () => {
    const needs = needsOf({ status: status(), health: report([check('server', 'ok'), check('gmail', 'off')]), pending: 0 }, cc);
    expect(needs).toEqual([]);
    expect(headline(needs, cc)).toEqual({ level: 'ok', text: 'Everything is working' });
  });

  it('says what to do in the reader’s language', () => {
    const keys = check('keys', 'warn', { fix: 'Renew it.', ar: { detail: 'قرب ينتهي.', fix: 'جدده.' } });
    expect(needsOf({ health: report([keys]) }, ar, 'ar')[0].detail).toBe('جدده.');
    expect(needsOf({ health: report([keys]) }, cc, 'en')[0].detail).toBe('Renew it.');
    expect(needsOf({ health: report([check('bot', 'fail', { ar: { detail: 'ما يرد.' } })]) }, ar, 'ar')[0].detail).toBe('ما يرد.');
  });

  it('lists what fails before what needs a look, each with where to put it right, then the waiting cards', () => {
    const needs = needsOf({ health: report([check('keys', 'warn', { fix: 'Renew it.' }), check('bot', 'fail'), check('calendar', 'warn')]), pending: 2 }, cc);
    expect(needs.map((n) => [n.id, n.level, n.href])).toEqual([
      ['bot', 'bad', '#/settings/whatsapp/bot-status'],
      ['keys', 'warn', '#/settings/links/keys'],
      ['calendar', 'warn', '#/settings/links/connections'],
      ['pending', 'warn', '#/assistant'],
    ]);
    expect(needs[1].detail).toBe('Renew it.');
    expect(needs[2].detail).toBe('calendar detail');
    expect(needs[0].text).toBe('The WhatsApp bot: not working');
    expect(headline(needs, cc)).toEqual({ level: 'bad', text: 'One thing is not working' });
  });

  it('counts the things that need a look when nothing is broken', () => {
    expect(headline(needsOf({ health: report([check('keys', 'warn')]), pending: 1 }, cc), cc)).toEqual({ level: 'warn', text: '2 things need a look' });
    expect(headline(needsOf({ health: report([check('keys', 'warn')]) }, ar), ar).text).toBe('شي واحد يحتاج نظرة');
  });

  it('falls back to the connections when the health report could not be read', () => {
    const needs = needsOf({ status: status({ calendar: { configured: true, error: 'x' } as StatusInfo['calendar'], bot: { connected: true, stale: true } as StatusInfo['bot'] }), health: null }, cc);
    expect(needs.map((n) => n.id).sort()).toEqual(['bot', 'calendar']);
    expect(needs.every((n) => n.level === 'bad')).toBe(true);
  });

  it('names a check it has no word for by the server’s own name', () => {
    expect(needsOf({ health: report([check('brand-new', 'fail', { name: 'Brand new part' })]) }, cc)[0].text).toBe('Brand new part: not working');
  });

  it('sends the platform’s consultant to its page in «منصاتي»', () => {
    expect(needsOf({ health: report([check('platform-ai', 'warn')]) }, cc)[0].href).toBe('#/settings/platforms/justice');
  });

  it('reads each connection as working, not set up or failing', () => {
    expect(connStates(status())).toEqual({ claude: 'on', gmail: 'off', calendar: 'off', asana: 'off', bot: 'off', whatsapp: 'off' });
    const s = status({ aiConfigured: true, standIn: { configured: true, active: true }, mail: { configured: true, from: '' }, storage: { persistent: false, dir: '' } });
    expect(connStates(s)).toMatchObject({ claude: 'bad', gmail: 'on', storage: 'bad' });
    expect(linksCount(s)).toEqual({ on: 1, all: 3, bad: 2 });
  });

  it('counts the working parts among those set up', () => {
    expect(healthCount(report([check('a', 'ok'), check('b', 'warn'), check('c', 'off'), check('d', 'fail')]))).toEqual({ ok: 1, all: 3 });
  });
});
