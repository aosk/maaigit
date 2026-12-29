import type { HealthCheck, HealthLevel } from '../shared/types.js';

/**
 * The words of the health checks in both languages. Every check says what it found (and what to do about it)
 * in English and in Arabic, so the screen, the laptop's panel and the alerts each show the reader's language.
 * Text that comes from outside (an error a service returned, a key's name) is kept as it came.
 */

export interface Said {
  en: string;
  ar: string;
}

export const say = (en: string, ar: string): Said => ({ en, ar });

/** One check, with its lines in both languages. */
export function made(id: string, name: string, status: HealthLevel, detail: Said, fix?: Said): HealthCheck {
  return { id, name, status, detail: detail.en, fix: fix?.en, ar: { detail: detail.ar, fix: fix?.ar } };
}

/** The Arabic lines of a check, or its English ones when it has none. */
export const arabic = (c: HealthCheck): Said => ({ en: c.detail, ar: c.ar?.detail ?? c.detail });

/** A count with its noun, as Arabic says it: one, two, a few (3 to 10), many. */
const counted = (n: number, one: string, two: string, few: string, many: string) => (n === 1 ? one : n === 2 ? two : n <= 10 ? `${n} ${few}` : `${n} ${many}`);

export const daysAr = (n: number) => counted(n, 'يوم', 'يومين', 'أيام', 'يوم');

/** How long a stretch of time is, in Arabic: seconds, then minutes, hours and days. */
export function spanAr(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 1) return 'لحظة';
  if (s < 90) return counted(s, 'ثانية', 'ثانيتين', 'ثواني', 'ثانية');
  if (s < 5400) return counted(Math.round(s / 60), 'دقيقة', 'دقيقتين', 'دقايق', 'دقيقة');
  if (s < 172_800) return counted(Math.round(s / 3600), 'ساعة', 'ساعتين', 'ساعات', 'ساعة');
  return daysAr(Math.round(s / 86_400));
}

/** "5 minutes ago" in Arabic, or "never". */
export const agoAr = (iso: string | undefined, now = Date.now()) => (iso ? `قبل ${spanAr(now - Date.parse(iso))}` : 'ولا مرة');
