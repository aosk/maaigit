import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { JusticeAttempt, JusticePerson } from '../../shared/types.js';
import { cleanText } from '../ai/untrusted.js';
import { RETENTION } from '../retention.js';
import { id, save, state } from '../store.js';
import { normalizePhone } from '../teams.js';
import { dayKey } from '../usage.js';

/** Who may enter the justice platform, and the sessions they hold. Nothing here opens MAAI itself. */

export class JusticeInputError extends Error {}

const MAX_PEOPLE = 500;
const GUEST_COOKIE = 'maai_guest';

const person = (personId: string): JusticePerson => {
  const p = state.justice.people.find((x) => x.id === personId);
  if (!p) throw new JusticeInputError('That person is not on the list.');
  return p;
};

/** Allowed in now: switched on, and not past their last day (which counts in full, Riyadh time). */
export const isActive = (p: JusticePerson, now = Date.now()): boolean => p.enabled && (!p.expiresOn || dayKey(new Date(now), 'Asia/Riyadh') <= p.expiresOn);

export const allowed = (phone: string, now = Date.now()): JusticePerson | undefined => state.justice.people.find((p) => p.phone === phone && isActive(p, now));

interface PersonInput {
  name?: unknown;
  org?: unknown;
  phone?: unknown;
  enabled?: unknown;
  expiresOn?: unknown;
}

/** Checks everything first, so a wrong field changes nothing. */
function read(body: PersonInput, self?: JusticePerson): Partial<JusticePerson> {
  const out: Partial<JusticePerson> = {};
  if (body.name !== undefined || !self) {
    out.name = cleanText(typeof body.name === 'string' ? body.name : '', 60);
    if (!out.name) throw new JusticeInputError('Write the name.');
  }
  if (body.org !== undefined || !self) out.org = cleanText(typeof body.org === 'string' ? body.org : '', 80);
  if (body.phone !== undefined || !self) {
    const phone = normalizePhone(body.phone);
    if (!phone) throw new JusticeInputError('That mobile number does not look right.');
    if (state.justice.people.some((p) => p.phone === phone && p !== self)) throw new JusticeInputError('That number is already on the list.');
    out.phone = phone;
  }
  if (typeof body.enabled === 'boolean') out.enabled = body.enabled;
  if (body.expiresOn !== undefined) {
    const day = body.expiresOn;
    if (day === '' || day === null) out.expiresOn = undefined;
    else if (typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day))) out.expiresOn = day;
    else throw new JusticeInputError('Choose a proper end date.');
  }
  return out;
}

export function addPerson(body: PersonInput): JusticePerson {
  if (state.justice.people.length >= MAX_PEOPLE) throw new JusticeInputError(`At most ${MAX_PEOPLE} people.`);
  const p: JusticePerson = { id: id(), name: '', org: '', phone: '', enabled: true, logins: 0, rev: 0, ...read(body) };
  state.justice.people.push(p);
  save();
  return p;
}

export function updatePerson(personId: string, body: PersonInput): JusticePerson {
  const p = person(personId);
  const change = read(body, p);
  // Another number, or switched off: whoever was signed in as this person is signed out.
  if ((change.phone && change.phone !== p.phone) || change.enabled === false) p.rev += 1;
  Object.assign(p, change);
  save();
  return p;
}

export function removePerson(personId: string): JusticePerson {
  const p = person(personId);
  state.justice.people = state.justice.people.filter((x) => x !== p);
  delete state.justice.ask.used[personId];
  save();
  return p;
}

export function endSessions(personId: string): JusticePerson {
  const p = person(personId);
  p.rev += 1;
  save();
  return p;
}

export function note(what: JusticeAttempt['what'], phone: string, now = Date.now()): void {
  const name = state.justice.people.find((p) => p.phone === phone)?.name;
  state.justice.log = [{ at: new Date(now).toISOString(), phone, ...(name ? { name } : {}), what }, ...state.justice.log].slice(0, RETENTION.justiceLog);
  save();
}

// ---------- Sessions ----------

export function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * The visitor's cookie: "person.expiry.rev.random.signature". Signed with the same secret file as MAAI's own cookie
 * but under its own label, so neither can ever pass for the other. It is not renewed by use.
 */
export function guestSessions(secret: string) {
  const sign = (body: string) => createHmac('sha256', secret).update(`justice-guest|${body}`).digest('hex');
  const attributes = 'Path=/justice; HttpOnly; Secure; SameSite=Strict';

  /** The person behind a request, with their session's id and end; undefined when there is no good session. */
  function check(cookieHeader: string | undefined, now = Date.now()): { person: JusticePerson; session: string; expires: number } | undefined {
    const value = (cookieHeader ?? '').match(new RegExp(`(?:^|;\\s*)${GUEST_COOKIE}=([\\w.-]+)`))?.[1] ?? '';
    const [personId = '', expiresText = '', rev = '', random = '', signature = '', ...rest] = value.split('.');
    if (rest.length || !sameText(signature, sign([personId, expiresText, rev, random].join('.')))) return undefined;
    const expires = Number(expiresText);
    const p = state.justice.people.find((x) => x.id === personId);
    if (!state.justice.open || !p || !isActive(p, now) || String(p.rev) !== rev || !(expires > now) || state.justice.revoked[random]) return undefined;
    return { person: p, session: random, expires };
  }

  return {
    check,
    /** Signs the person in; returns the Set-Cookie value. */
    issue(p: JusticePerson, now = Date.now()): string {
      const seconds = state.justice.sessionHours * 3600;
      const body = [p.id, now + seconds * 1000, p.rev, randomBytes(9).toString('hex')].join('.');
      p.lastLogin = new Date(now).toISOString();
      p.logins += 1;
      save();
      return `${GUEST_COOKIE}=${body}.${sign(body)}; ${attributes}; Max-Age=${seconds}`;
    },
    /** Signs this device out for good (even a copy of its cookie); returns the Set-Cookie value that clears it. */
    end(cookieHeader: string | undefined, now = Date.now()): string {
      const found = check(cookieHeader, now);
      if (found) {
        for (const [key, until] of Object.entries(state.justice.revoked)) if (until < now) delete state.justice.revoked[key];
        state.justice.revoked[found.session] = found.expires;
        save();
      }
      return `${GUEST_COOKIE}=; ${attributes}; Max-Age=0`;
    },
  };
}
