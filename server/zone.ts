import { config } from './config.js';

/** The user's time zone: MAAI_TIMEZONE, Riyadh unless it is set. */
export const ZONE = config.timezone;
/** The zone as the prompts name it. */
export const ZONE_WORDS = ZONE === 'Asia/Riyadh' ? 'Riyadh time' : `${ZONE} time`;

/** How far a zone is ahead of UTC at a moment, in milliseconds (Riyadh: three hours all year, no daylight saving). */
export function zoneOffsetMs(at: number | Date = Date.now(), timeZone = ZONE): number {
  const utc = Math.floor(new Date(at).getTime() / 1000) * 1000;
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(utc));
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second')) - utc;
}
