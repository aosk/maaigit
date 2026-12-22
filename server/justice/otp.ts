import { createHmac, randomBytes, randomInt } from 'node:crypto';
import { sameText } from './people.js';

/**
 * The six-digit codes and every limit around them. All of it lives in memory: a restart only means asking for a new
 * code. A code is kept as a hash, works once, for five minutes, and is dropped after five wrong tries.
 */

export const CODE_MINUTES = 5;
export const MAX_TRIES = 5;
export const RESEND_SECONDS = 60;
export const PER_PHONE_HOUR = 5;
/** Codes sent in an hour, for everyone together: they go out from the user's own WhatsApp number. */
export const SERVICE_HOUR = 30;
export const STARTS_PER_IP_HOUR = 20;
export const CHECKS_PER_IP_HOUR = 60;
const HOUR = 3_600_000;
/** Most numbers and addresses remembered, so made-up ones cannot fill the memory. */
const MAX_KEYS = 5000;

const key = randomBytes(32);
const hash = (phone: string, code: string) => createHmac('sha256', key).update(`${phone}|${code}`).digest('hex');

const codes = new Map<string, { hash: string; expires: number; tries: number }>();
const times = new Map<string, number[]>();

const recent = (name: string, now: number) => (times.get(name) ?? []).filter((t) => t > now - HOUR);

function mark(name: string, now: number): void {
  const list = [...recent(name, now), now];
  times.delete(name); // re-added last, so the oldest used are first
  times.set(name, list);
  if (times.size > MAX_KEYS) for (const [k, v] of times) {
    if (times.size <= MAX_KEYS && v[v.length - 1] > now - HOUR) break;
    if (k !== 'service') times.delete(k);
  }
}

/** Seconds until this may happen again under a limit of `most` an hour, or 0 when it may now. */
const waitFor = (name: string, most: number, now: number): number => {
  const list = recent(name, now);
  return list.length < most ? 0 : Math.ceil((list[list.length - most] + HOUR - now) / 1000);
};

/**
 * Whether a code may be asked for now (0) or in how many seconds. Counted the same for every number, on the list or
 * not, so the answer never tells a stranger which numbers are.
 */
export function startWait(phone: string, ip: string, now = Date.now()): number {
  const last = recent(`phone:${phone}`, now).at(-1);
  const wait = Math.max(waitFor(`start:${ip}`, STARTS_PER_IP_HOUR, now), waitFor(`phone:${phone}`, PER_PHONE_HOUR, now), last ? Math.ceil((last + RESEND_SECONDS * 1000 - now) / 1000) : 0);
  if (wait > 0) return wait;
  mark(`start:${ip}`, now);
  mark(`phone:${phone}`, now);
  return 0;
}

/** Takes one of the hour's sends for the whole service; false when they are used up. */
export function takeServiceSend(now = Date.now()): boolean {
  if (waitFor('service', SERVICE_HOUR, now)) return false;
  mark('service', now);
  return true;
}

export function checkWait(ip: string, now = Date.now()): number {
  const wait = waitFor(`check:${ip}`, CHECKS_PER_IP_HOUR, now);
  if (!wait) mark(`check:${ip}`, now);
  return wait;
}

/** A new code for this number; an older one stops working. */
export function newCode(phone: string, now = Date.now()): string {
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  codes.set(phone, { hash: hash(phone, code), expires: now + CODE_MINUTES * 60_000, tries: 0 });
  return code;
}

/** True once for the right code. */
export function useCode(phone: string, code: string, now = Date.now()): boolean {
  const kept = codes.get(phone);
  const right = sameText(hash(phone, code), kept?.hash ?? hash('', ''));
  if (!kept) return false;
  if (kept.expires <= now) {
    codes.delete(phone);
    return false;
  }
  if (right) {
    codes.delete(phone);
    return true;
  }
  kept.tries += 1;
  if (kept.tries >= MAX_TRIES) codes.delete(phone);
  return false;
}

/** For the tests: forget every code and count. */
export function resetOtp(): void {
  codes.clear();
  times.clear();
}
