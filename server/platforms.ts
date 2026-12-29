import { randomInt } from 'node:crypto';
import type { MonitorResult, PlatformInput, PlatformView, StoredPlatform } from '../shared/types.js';
import { botConnected } from './bot.js';
import { alertAddedPlatform } from './notify.js';
import { OutsideError, askOnce, probe, readTarget, type AskOptions, type Probe } from './outside.js';
import { queueOwnerNotice } from './owner-notice.js';
import { id, save, state } from './store.js';

/**
 * «منصاتي»: the platforms the user added to follow. Every few minutes each one's address is asked: does it answer,
 * and how fast. After two checks in a row with no answer the user is told (their phones, and their own WhatsApp when
 * the bot is connected), and told once more when it answers again. A platform can also have its own monitoring page,
 * read with a key that stays on the server (PLATFORM_KEY_<n>), as the user's first site is.
 */

const MAX_PLATFORMS = 12;
const EVERY_MS = 5 * 60_000;
/** A day of checks. */
const KEEP = 288;
const FAILS_BEFORE_TELLING = 2;
const KEY_NAME = /^PLATFORM_KEY_[1-9][0-9]?$/;

export class PlatformError extends Error {}

interface Last extends Probe {
  at: number;
}
/** In memory only: they fill again within minutes of a restart. */
const checks = new Map<string, { at: number; ms: number | null }[]>();
const last = new Map<string, Last>();
const fails = new Map<string, number>();

const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').trim().slice(0, max) : '');
const find = (platformId: string): StoredPlatform => {
  const found = state.platforms.find((p) => p.id === platformId);
  if (!found) throw new PlatformError('Not found');
  return found;
};

/** The address as kept: whole, and one the server may ask. */
function address(raw: unknown, httpsOnly = false): string {
  try {
    const url = readTarget(raw);
    if (httpsOnly && url.protocol !== 'https:') throw new PlatformError('The monitoring address must start with https://');
    return url.toString();
  } catch (error) {
    if (error instanceof PlatformError) throw error;
    throw new PlatformError('That does not look like a site address.');
  }
}

/** The first free PLATFORM_KEY_<n>. */
const freeKeyName = (): string => {
  const used = new Set(state.platforms.map((p) => p.keyName));
  for (let n = 1; n < 100; n++) if (!used.has(`PLATFORM_KEY_${n}`)) return `PLATFORM_KEY_${n}`;
  throw new PlatformError('No more key names.');
};
const keyOf = (p: StoredPlatform): string => (p.keyName && KEY_NAME.test(p.keyName) ? process.env[p.keyName]?.trim() ?? '' : '');

export function addPlatform(input: PlatformInput, now = new Date()): StoredPlatform {
  if (state.platforms.length >= MAX_PLATFORMS) throw new PlatformError(`No more than ${MAX_PLATFORMS} platforms.`);
  const url = address(input.url);
  if (state.platforms.some((p) => p.url === url)) throw new PlatformError('This address is already in your platforms.');
  const platform: StoredPlatform = { id: id(), name: clean(input.name, 60) || new URL(url).hostname, url, addedAt: now.toISOString(), alert: input.alert !== false };
  state.platforms.push(platform);
  save();
  return platform;
}

export function updatePlatform(platformId: string, input: PlatformInput): StoredPlatform {
  const p = find(platformId);
  if (input.name !== undefined) {
    const name = clean(input.name, 60);
    if (!name) throw new PlatformError('Give it a name.');
    p.name = name;
  }
  if (input.url !== undefined) {
    const url = address(input.url);
    if (state.platforms.some((x) => x !== p && x.url === url)) throw new PlatformError('This address is already in your platforms.');
    if (url !== p.url) {
      p.url = url;
      forget(p);
    }
  }
  if (input.alert !== undefined) p.alert = input.alert === true;
  if (input.numbersUrl !== undefined) {
    if (clean(input.numbersUrl, 300)) {
      p.numbersUrl = address(input.numbersUrl, true);
      p.keyName ??= freeKeyName();
    } else delete p.numbersUrl;
    for (const key of numbers.keys()) if (key.startsWith(`${p.id}:`)) numbers.delete(key);
  }
  save();
  return p;
}

/** What was learnt about its old address no longer holds. */
function forget(p: StoredPlatform): void {
  checks.delete(p.id);
  last.delete(p.id);
  fails.delete(p.id);
  delete p.downSince;
  delete p.alerted;
}

export function removePlatform(platformId: string): StoredPlatform {
  const p = find(platformId);
  forget(p);
  for (const key of numbers.keys()) if (key.startsWith(`${p.id}:`)) numbers.delete(key);
  state.platforms = state.platforms.filter((x) => x !== p);
  save();
  return p;
}

// ---------- Checking ----------

type Look = (address: string) => Promise<Probe>;
type Random = (max: number) => number;

const DOWN_AR = ['«{name}» ما يرد من {mins}.', 'تنبيه: «{name}» واقف، ما يرد من {mins}.', '«{name}» متوقف الحين (من {mins}).'];
const BACK_AR = ['«{name}» رجع يشتغل. وقف {mins}.', 'تمام، «{name}» رجع يرد بعد {mins}.', '«{name}» شغال من جديد (كان واقف {mins}).'];
const hoursAr = (h: number) => (h === 2 ? 'ساعتين' : h <= 10 ? `${h} ساعات` : h < 48 ? `${h} ساعة` : `${Math.round(h / 24)} يوم`);
const minutesAr = (n: number) => (n <= 1 ? 'دقيقة' : n === 2 ? 'دقيقتين' : n <= 10 ? `${n} دقايق` : n < 120 ? `${n} دقيقة` : hoursAr(Math.round(n / 60)));
const minutesEn = (n: number) => (n < 120 ? `${Math.max(1, n)} min` : `${Math.round(n / 60)} h`);

/** Tells the user: their phones, and their own WhatsApp when the bot can carry it. A failure to tell never stops the checks. */
async function tell(p: StoredPlatform, what: 'down' | 'back', minutes: number, now: number, random: Random): Promise<void> {
  const variants = what === 'down' ? DOWN_AR : BACK_AR;
  const whatsapp = variants[random(variants.length)].replace('{name}', p.name).replace('{mins}', minutesAr(minutes));
  try {
    if (botConnected()) queueOwnerNotice(whatsapp, '', now);
  } catch {
    // the bot left between the look and the send: the phones are still told
  }
  await alertAddedPlatform(`platform:${p.id}:${what}:${now}`, p.id, (lang) =>
    lang === 'ar'
      ? { title: what === 'down' ? `${p.name}: متوقف` : `${p.name}: رجع يشتغل`, body: what === 'down' ? `ما يرد من ${minutesAr(minutes)}.` : `كان واقف ${minutesAr(minutes)}.` }
      : { title: what === 'down' ? `${p.name} is not answering` : `${p.name} answers again`, body: what === 'down' ? `No answer for ${minutesEn(minutes)}.` : `It was down for ${minutesEn(minutes)}.` },
  ).catch(() => {});
}

/** One check of one platform: kept, and the user told when it has stopped or come back. */
export async function checkPlatform(p: StoredPlatform, now = Date.now(), look: Look = probe, random: Random = randomInt): Promise<void> {
  const result = await look(p.url);
  // Removed, or given another address, while it was being asked.
  if (!state.platforms.includes(p)) return;
  const kept = checks.get(p.id) ?? [];
  kept.push({ at: now, ms: result.up ? result.ms ?? 0 : null });
  checks.set(p.id, kept.slice(-KEEP));
  last.set(p.id, { ...result, at: now });

  if (result.up) {
    fails.set(p.id, 0);
    if (!p.downSince) return;
    const minutes = Math.round((now - Date.parse(p.downSince)) / 60_000);
    const told = p.alerted;
    delete p.downSince;
    delete p.alerted;
    save();
    if (told && p.alert) await tell(p, 'back', minutes, now, random);
    return;
  }
  const count = (fails.get(p.id) ?? 0) + 1;
  fails.set(p.id, count);
  if (!p.downSince) {
    p.downSince = new Date(now).toISOString();
    save();
  }
  if (count >= FAILS_BEFORE_TELLING && p.alert && !p.alerted) {
    p.alerted = true;
    save();
    await tell(p, 'down', Math.round((now - Date.parse(p.downSince)) / 60_000), now, random);
  }
}

let running = false;
/** Every platform, one after another; a round still going is not started again. */
export async function checkAllPlatforms(now = Date.now(), look: Look = probe): Promise<void> {
  if (running) return;
  running = true;
  try {
    for (const p of [...state.platforms]) await checkPlatform(p, now, look).catch((error: Error) => console.error(`Platforms: check failed (${error.name})`));
  } finally {
    running = false;
  }
}

/** Starts the checks; the first round is half a minute after start. */
export function startPlatformWatch(): void {
  setTimeout(() => void checkAllPlatforms(), 30_000).unref();
  setInterval(() => void checkAllPlatforms(), EVERY_MS).unref();
}

// ---------- What the app shows ----------

export function platformView(p: StoredPlatform): PlatformView {
  const l = last.get(p.id);
  const kept = checks.get(p.id) ?? [];
  const answered = kept.filter((c) => c.ms !== null).length;
  return {
    id: p.id,
    name: p.name,
    url: p.url,
    addedAt: p.addedAt,
    alert: p.alert,
    state: !l ? (p.downSince ? 'down' : 'unknown') : l.up ? 'up' : 'down',
    status: l?.status,
    ms: l?.up ? l.ms : undefined,
    why: l && !l.up ? l.why : undefined,
    checkedAt: l ? new Date(l.at).toISOString() : undefined,
    downSince: p.downSince,
    checks: kept.map((c) => ({ at: new Date(c.at).toISOString(), ms: c.ms })),
    uptime: kept.length ? Math.round((answered / kept.length) * 1000) / 10 : undefined,
    numbers: p.numbersUrl && p.keyName ? { url: p.numbersUrl, keyName: p.keyName, keySet: Boolean(keyOf(p)) } : undefined,
  };
}
export const platformsView = (): PlatformView[] => state.platforms.map(platformView);
export const platformById = (platformId: string): StoredPlatform => find(platformId);

// ---------- Its own numbers ----------

const NUMBERS_CACHE_MS = 5 * 60_000;
const MAX_BYTES = 1_000_000;
const DAYS = [1, 7, 30, 90];
const numbers = new Map<string, { at: number; result: MonitorResult }>();
type Ask = (target: URL, o: AskOptions) => ReturnType<typeof askOnce>;

/** The platform's own monitoring answer, as it is: asked with its key, kept a few minutes, never saved. No redirect is followed, so the key goes nowhere else. */
export async function platformNumbers(platformId: string, days: number, fresh = false, ask: Ask = askOnce, now = Date.now()): Promise<MonitorResult> {
  const p = find(platformId);
  if (!p.numbersUrl) throw new PlatformError('This platform has no monitoring address.');
  const key = keyOf(p);
  if (!key) return { ok: false, why: 'no-key' };
  const span = DAYS.includes(days) ? days : 30;
  const cacheKey = `${p.id}:${span}`;
  const kept = numbers.get(cacheKey);
  if (kept && !fresh && now - kept.at < NUMBERS_CACHE_MS) return kept.result;
  let result: MonitorResult;
  try {
    const url = new URL(p.numbersUrl);
    url.searchParams.set('days', String(span));
    const answer = await ask(url, { headers: { authorization: `Bearer ${key}`, accept: 'application/json' }, maxBytes: MAX_BYTES, timeoutMs: 15_000 });
    if (answer.status < 200 || answer.status >= 300) result = { ok: false, why: 'refused', status: answer.status };
    else if (answer.cut) result = { ok: false, why: 'too-big' };
    else {
      try {
        result = { ok: true, data: JSON.parse(answer.body) as unknown, fetchedAt: new Date(now).toISOString() };
      } catch {
        result = { ok: false, why: 'not-json' };
      }
    }
  } catch (error) {
    console.log(`Platforms: could not read the numbers (${error instanceof OutsideError ? error.why : (error as Error).name})`);
    result = { ok: false, why: 'unreachable' };
  }
  // A failure is kept only briefly, so a fixed key shows at the next look.
  numbers.set(cacheKey, { at: result.ok ? now : now - NUMBERS_CACHE_MS + 20_000, result });
  return result;
}

/** For the tests. */
export function resetPlatforms(): void {
  checks.clear();
  last.clear();
  fails.clear();
  numbers.clear();
  running = false;
}
