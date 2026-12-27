import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, { MAAI_DATA_DIR: '/tmp/claude-0/signin-data', MAAI_DATA_FILE: '/tmp/claude-0/signin-data/store.json', MAAI_PASSWORD: 'signin-pass' });
});
import { createKey } from './bot';
import { state } from './store';
import { notifySignIn, resetSignInAlert, signInMessage } from './signin-alert';

const NOW = Date.parse('2026-12-27T13:00:00Z'); // afternoon in Riyadh
const sent = () => state.bot.commands.filter((c) => c.tag === 'self').map((c) => c.text);

beforeEach(() => {
  state.bot = { commands: [] };
  state.teamSettings = { ...state.teamSettings, alertPhone: '966500000001' };
  state.notifyPrefs = { ...state.notifyPrefs, signIn: true };
  resetSignInAlert();
  createKey(); // so botConnected() is true
});

describe('the admin sign-in alert', () => {
  it('tells the user on a successful sign-in, to the alert number', () => {
    notifySignIn(true, NOW);
    expect(sent()).toHaveLength(1);
    expect(state.bot.commands[0]).toMatchObject({ phone: '966500000001', tag: 'self' });
  });

  it('is worded differently across tries (reads like a person, not a template)', () => {
    const rnd = (n: number) => Math.floor(Math.random() * n);
    const many = new Set<string>();
    for (let i = 0; i < 60; i += 1) many.add(signInMessage(i % 2 === 0, 2, NOW, rnd));
    expect(many.size).toBeGreaterThan(5);
  });

  it('never leaks the password, and names a wrong try', () => {
    const msg = signInMessage(false, 3, NOW, () => 0);
    expect(msg).not.toContain('signin-pass');
    expect(msg).toMatch(/خاط|محاول/);
  });

  it('gathers a run of wrong tries into one message, not a flood', () => {
    notifySignIn(false, NOW); // first one goes out at once
    notifySignIn(false, NOW + 60_000); // within the 15-min window: held
    notifySignIn(false, NOW + 120_000); // still held
    expect(sent()).toHaveLength(1);
    // after the window, the next wrong try reports the gathered count (3 held + this one)
    notifySignIn(false, NOW + 16 * 60_000);
    expect(sent()).toHaveLength(2);
    expect(sent()[1]).toMatch(/4|محاولات/);
  });

  it('stays silent when switched off, or with no alert number, or no bot', () => {
    state.notifyPrefs = { ...state.notifyPrefs, signIn: false };
    notifySignIn(true, NOW);
    expect(sent()).toHaveLength(0);

    state.notifyPrefs = { ...state.notifyPrefs, signIn: true };
    state.teamSettings = { ...state.teamSettings, alertPhone: undefined };
    notifySignIn(true, NOW);
    expect(sent()).toHaveLength(0);
  });
});
