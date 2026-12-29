import { describe, expect, it } from 'vitest';
import { movedHash, routeFromHash } from './route';

describe('routeFromHash', () => {
  it('keeps the doors of the control centre on the Settings screen', () => {
    for (const hash of ['#/settings', '#/settings/people', '#/settings/whatsapp/courier', '#/settings/nowhere']) expect(routeFromHash(hash)).toBe('settings');
  });

  it('sends the admin portal’s old platform page to «منصاتي», and leaves every other address alone', () => {
    for (const hash of ['#/admin/platform', '#platform', '#/platform']) {
      expect(movedHash(hash)).toBe('#/settings/platforms/justice');
      expect(routeFromHash(hash)).toBe('settings');
    }
    for (const hash of ['#/admin', '#/admin/usage', '#/settings/platforms', '#/today', '']) expect(movedHash(hash)).toBeUndefined();
  });

  it('opens the admin portal for every current section, by bare hash and by #/admin/<section>', () => {
    for (const section of ['usage', 'agents', 'audit']) {
      expect(routeFromHash(`#${section}`)).toBe('admin'); // the bare-hash form its sibling sections use
      expect(routeFromHash(`#/admin/${section}`)).toBe('admin');
    }
  });

  it('sends the old bots section, by every address it had, to the WhatsApp bot in the control centre', () => {
    for (const hash of ['#/admin/bots', '#bots', '#/bots', '#/admin/device', '#device']) {
      expect(movedHash(hash)).toBe('#/settings/whatsapp/bot-status');
      expect(routeFromHash(hash)).toBe('settings');
    }
  });

  it('no longer routes removed sections, and falls back to today for anything unknown', () => {
    expect(routeFromHash('#cloud')).toBe('today');
    expect(routeFromHash('#integrations')).toBe('today');
    expect(routeFromHash('#nonsense')).toBe('today');
  });

  it('keeps the top-level routes working', () => {
    expect(routeFromHash('#/inbox')).toBe('inbox');
    expect(routeFromHash('#stocks')).toBe('stocks');
    expect(routeFromHash('#/admin')).toBe('admin');
    expect(routeFromHash('')).toBe('today');
  });
});
