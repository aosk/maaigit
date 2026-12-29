import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { audit, save, state } from './store.js';

/** The device key the user's bot proves itself with. Only its hash is kept. */

const hash = (key: string) => createHash('sha256').update(key).digest();

/** Makes a new key (the old one stops working). The key is shown once; only its hash is kept. */
export function createKey(): string {
  const key = `maai_${randomBytes(32).toString('base64url')}`;
  state.bot.keyHash = hash(key).toString('hex');
  state.bot.keyHint = key.slice(0, 9);
  audit('New device bot key made (the previous one no longer works)', 'Admin', 'done');
  save();
  return key;
}

/** Disconnects the bot: its key stops working and nothing waiting is sent. */
export function revokeKey(): void {
  state.bot.keyHash = undefined;
  state.bot.keyHint = undefined;
  for (const c of state.bot.commands) if (c.status === 'queued') c.status = 'expired';
  audit('Device bot disconnected', 'Admin', 'done');
  save();
}

export function keyMatches(given: string): boolean {
  if (!state.bot.keyHash || !given) return false;
  const expected = Buffer.from(state.bot.keyHash, 'hex');
  const actual = hash(given);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export const botConnected = () => Boolean(state.bot.keyHash);
