import { randomInt } from 'node:crypto';
import type { JusticePerson } from '../../shared/types.js';
import { botOnline, queueCommand, watchOtpFailures } from '../bot.js';
import { alertPlatform } from '../notify.js';
import { save, state } from '../store.js';
import { sendWhatsApp, whatsappConfigured } from '../whatsapp.js';
import { CODE_MINUTES } from './otp.js';

/** Sends a sign-in code on WhatsApp: through the user's own bot, or Twilio when the bot is not there. */

/** What the saved command says instead of the code. */
const PLACEHOLDER = 'رمز دخول';

export const canSend = (now = Date.now()): boolean => botOnline(now) || whatsappConfigured;

const pick = <T>(list: readonly T[], random: (max: number) => number): T => list[random(list.length)];

/** Fits the time of day in Riyadh, like a person would write it. */
const greetings = (now: number): string[] => {
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Riyadh', hour: 'numeric', hourCycle: 'h23' }).format(new Date(now)));
  return ['هلا', 'حياك الله', 'أهلًا', hour >= 4 && hour < 12 ? 'صباح الخير' : 'مساء الخير'];
};

/** The first name, or "أبو فلان" whole. */
const shortName = (name: string) => name.split(/\s+/).slice(0, /^(أبو|ابو|أم|ام|د\.?|م\.?)$/.test(name.split(/\s+/)[0]) ? 2 : 1).join(' ');

/** The message: worded a little differently each time, always with what it is for, the code, how long it lasts, and the warning. */
export function codeMessage(person: Pick<JusticePerson, 'name'>, code: string, now = Date.now(), random: (max: number) => number = randomInt): string {
  const what = 'منصة استراتيجية المرفق العدلي';
  const line = pick([`رمز الدخول إلى ${what}: ${code}`, `هذا رمز دخولك إلى ${what}: ${code}`, `تفضل رمز ${what}: ${code}`, `رمزك لدخول ${what} هو ${code}`], random);
  const tail = pick([`صالح ${CODE_MINUTES} دقائق. لا تشاركه مع أحد.`, `ينتهي بعد ${CODE_MINUTES} دقائق، ولا تشاركه مع أحد.`, `لا تشاركه مع أحد، وهو صالح ${CODE_MINUTES} دقائق.`], random);
  return `${pick(greetings(now), random)} ${shortName(person.name)}${pick(['،', ''], random)}\n${line}${pick(['\n', '. '], random)}${tail}`;
}

/** Keeps why the last code did not go out (never the code), and tells the user at most every half hour. */
export function sendFailed(why: string, now = Date.now()): void {
  state.justice.lastFailure = { at: new Date(now).toISOString(), why: why.slice(0, 200) };
  const key = `platform-otp:${Math.floor(now / 1_800_000)}`;
  const told = state.sentAlerts.includes(key);
  if (!told) state.sentAlerts.push(key);
  save();
  if (told) return;
  void alertPlatform(key, (lang) =>
    lang === 'ar' ? { title: 'رمز المنصة ما انرسل', body: 'زائر طلب رمز دخول وتعذر إرساله. شيّك على البوت.' } : { title: 'A platform code was not sent', body: 'A visitor asked for a sign-in code and it could not be sent. Check the bot.' },
  ).catch((error: Error) => console.error('Could not send the platform alert:', error.message));
}

watchOtpFailures((why) => sendFailed(why));

/** Hands the code over for sending. False (with the reason kept) when it could not be. */
export async function sendCode(person: JusticePerson, code: string, now = Date.now()): Promise<boolean> {
  try {
    const text = codeMessage(person, code, now);
    if (botOnline(now)) queueCommand({ kind: 'reply', phone: person.phone, toName: person.name, text: PLACEHOLDER, automatic: true, tag: 'otp' }, now, text);
    else await sendWhatsApp(person.phone, text);
    return true;
  } catch (error) {
    sendFailed((error as Error).message, now);
    return false;
  }
}
