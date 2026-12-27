import { randomInt } from 'node:crypto';
import { botConnected, queueCommand } from './bot.js';
import { state } from './store.js';

/**
 * A note on the user's own WhatsApp whenever someone signs in to the admin dashboard with the password, or gets it
 * wrong. It goes to the alert number (Settings → My teams), worded a little differently each time so it reads like a
 * person wrote it, and failures are gathered so a run of wrong tries is one message, not a flood that WhatsApp could
 * read as a machine. Face ID unlocks are not announced: the owner does those all day. All of it is off by a switch.
 */

const pick = <T>(list: readonly T[], random: (max: number) => number): T => list[random(list.length)];

/** The message for a sign-in (ok) or a run of wrong tries, worded differently each time. */
export function signInMessage(ok: boolean, count: number, now = Date.now(), random: (max: number) => number = randomInt): string {
  const time = new Intl.DateTimeFormat('ar-SA', { timeZone: 'Asia/Riyadh', hour: 'numeric', minute: '2-digit' }).format(new Date(now));
  const g = pick(['هلا', 'يا هلا', 'للعلم'], random);
  if (ok) {
    const line = pick([
      `صار دخول للوحة الإدارة الحين (${time}).`,
      `أحد فتح لوحة الإدارة الساعة ${time}.`,
      `تم تسجيل دخول للوحة «معي» قبل شوي، الساعة ${time}.`,
      `دخول جديد على الإدارة (${time}).`,
    ], random);
    return `${g}${pick(['، ', ' ', '. '], random)}${line}${pick([' إذا هو أنت تجاهل الرسالة.', ' لو مو أنت راجع الأمان.', ''], random)}`;
  }
  const n = count.toLocaleString('ar-SA');
  const many = count > 1 ? pick([`${n} محاولات دخول خاطئة`, `صار ${n} محاولات خاطئة`], random) : pick(['محاولة دخول خاطئة', 'أحد حاول يدخل برقم سري غلط'], random);
  const line = pick([
    `${many} على لوحة الإدارة، آخرها ${time}.`,
    `${many} للوحة «معي» الحين (${time}).`,
    `انتبه، ${many} على الإدارة الساعة ${time}.`,
  ], random);
  return `${g}${pick(['، ', ' '], random)}${line}${pick([' إذا مو أنت، غيّر كلمة المرور.', ' لو مو أنت الأفضل تغيّر الرقم السري.', ''], random)}`;
}

const WINDOW_MS = 15 * 60_000;
const SUCCESS_GAP_MS = 60_000;
/** Wrong tries gathered since the last message, and when each kind was last sent. */
let fails = 0;
let failSentAt = 0;
let successAt = 0;

/** For the tests. */
export function resetSignInAlert(): void {
  fails = 0;
  failSentAt = 0;
  successAt = 0;
}

const deliver = (text: string): void => {
  const to = state.teamSettings.alertPhone;
  if (!to || !botConnected()) return;
  queueCommand({ kind: 'reply', phone: to, toName: '', text, automatic: true, tag: 'self' });
};

/**
 * Called for every password sign-in to the admin dashboard, right or wrong (never when the gate is already locked, so
 * a flood cannot come through). A wrong try tells the user at once, then holds further ones for a quarter of an hour
 * and reports the run together; a right one is told at once, with a minute between repeats.
 */
export function notifySignIn(ok: boolean, now = Date.now()): void {
  if (!state.notifyPrefs.signIn) return;
  if (ok) {
    fails = 0;
    if (now - successAt < SUCCESS_GAP_MS) return;
    successAt = now;
    deliver(signInMessage(true, 1, now));
    return;
  }
  fails += 1;
  if (failSentAt && now - failSentAt < WINDOW_MS) return;
  failSentAt = now;
  const count = fails;
  fails = 0;
  deliver(signInMessage(false, count, now));
}
