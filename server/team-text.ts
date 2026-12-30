import type { Duty, TeamMember } from '../shared/types.js';
import { oneOf } from './vary.js';

/**
 * What MAAI says to the people in the user's teams: fixed texts, Arabic first (English for anyone who writes in it),
 * with the title the user gave. No model writes to them, so nothing a stranger types can become a message to a team.
 * Each text has a few wordings, written by hand, so a person is not sent the very same lines every time.
 */

const isEnglish = (lang: string): boolean => !/^ar/i.test(lang);

/** Every message to the team says it is automatic, in one of a few wordings. */
const TAGS = {
  ar: ['🤖 تذكير آلي من مساعد عبدالرحمن', '🤖 رسالة آلية من مساعد عبدالرحمن', '🤖 مساعد عبدالرحمن (رسالة آلية)'],
  en: ["🤖 Automated reminder from Abdulrahman's assistant", "🤖 Automated message from Abdulrahman's assistant", "🤖 Abdulrahman's assistant (automated message)"],
};
const tagFor = (en: boolean, turn?: number) => oneOf(en ? TAGS.en : TAGS.ar, turn);

/** A due time the way a person says it: weekday, date and time in Riyadh (digits stay Latin so they read the same everywhere). */
export function dueText(iso: string, lang: string): string {
  const at = new Date(iso);
  const locale = isEnglish(lang) ? 'en-GB' : 'ar-SA-u-nu-latn-ca-gregory';
  const day = new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Riyadh' }).format(at);
  const time = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Riyadh' }).format(at);
  return `${day} ${isEnglish(lang) ? 'at' : 'الساعة'} ${time}`;
}

/**
 * The nth reminder: 1 the first, 2 the second, 3 when it falls due. `turn` is how many messages this person got
 * before: the wording moves on with it, so two reminders in a row never read the same.
 */
export function reminderText(n: 1 | 2 | 3, duty: Duty, member: Pick<TeamMember, 'name' | 'lang'>, turn?: number): string {
  const en = isEnglish(member.lang);
  const when = dueText(duty.due, member.lang);
  const name = member.name;
  const title = duty.title;
  const ar: Record<1 | 2 | 3, string[]> = {
    1: [
      `السلام عليكم ${name}،\nتذكير: ${title}\nالموعد: ${when}\nأكّد لي بكلمة «تم» لما تنجزه، أو اكتب لي لو عندك عائق.`,
      `السلام عليكم ${name}، حياك الله.\nللتذكير: ${title}، وموعده ${when}.\nبانتظار كلمة «تم» بعد الإنجاز، ولو فيه عائق خبّرني.`,
      `هلا ${name}، السلام عليكم.\nعندك: ${title}\nموعده: ${when}\nإذا خلص اكتب «تم»، وإذا فيه شي معطّله اكتب لي.`,
      `السلام عليكم ورحمة الله ${name}،\nأذكّرك بـ: ${title}\nالموعد ${when}.\nكلمة «تم» تكفي بعد الإنجاز، أو وضّح لي لو فيه عائق.`,
    ],
    2: [
      `${name}، تذكير ثاني: ${title} (الموعد ${when}). تم؟`,
      `${name}، للتذكير مرة ثانية: ${title}، موعده ${when}. وش صار عليه؟`,
      `السلام عليكم ${name}، ما وصلني رد على: ${title} (الموعد ${when}). تم؟`,
      `${name}، أذكّرك مرة ثانية بـ: ${title}، الموعد ${when}. بانتظار ردّك.`,
    ],
    3: [
      `${name}، حان موعد: ${title}. تم؟ أو اكتب لي لو بيتأخر.`,
      `${name}، اليوم موعد: ${title}. خلص؟ ولو بيتأخر عطني خبر.`,
      `السلام عليكم ${name}، وصل موعد: ${title}. تم؟ أو اكتب لي متى يجهز.`,
      `${name}، موعده الحين: ${title}. تم؟ ولو فيه تأخير بلّغني.`,
    ],
  };
  const english: Record<1 | 2 | 3, string[]> = {
    1: [
      `Peace be upon you ${name},\nReminder: ${title}\nDue: ${when}\nReply "done" when it is finished, or tell me if something is in the way.`,
      `Hello ${name}, peace be upon you.\nA reminder about: ${title}, due ${when}.\nA "done" from you is enough once it is finished; tell me if anything blocks it.`,
      `Peace be upon you ${name},\nYou have: ${title}\nIt is due ${when}.\nWrite "done" when it is finished, or let me know what is holding it up.`,
    ],
    2: [
      `${name}, a second reminder: ${title} (due ${when}). Done?`,
      `${name}, reminding you once more: ${title}, due ${when}. How is it going?`,
      `Hello ${name}, I have no answer yet about: ${title} (due ${when}). Done?`,
    ],
    3: [
      `${name}, it is due now: ${title}. Done? Or tell me if it will be late.`,
      `${name}, today is the day for: ${title}. Finished? If it will be late, let me know.`,
      `Hello ${name}, the time has come for: ${title}. Done? Or tell me when it will be ready.`,
    ],
  };
  return `${oneOf(en ? english[n] : ar[n], turn)}\n\n${tagFor(en, turn)}`;
}

/** Most follow-ups named in one message; the rest come in the next one. */
export const DIGEST_MOST = 8;

/** Several follow-ups for one person, as one message and not one each. */
export function digestText(items: { n: 1 | 2 | 3; duty: Duty }[], member: Pick<TeamMember, 'name' | 'lang'>, turn?: number): string {
  const en = isEnglish(member.lang);
  const name = member.name;
  const mark = (n: 1 | 2 | 3) => (n === 3 ? (en ? ' (due now)' : ' (حان موعده)') : n === 2 ? (en ? ' (second reminder)' : ' (تذكير ثاني)') : '');
  const lines = items.map(({ n, duty }) => `• ${duty.title} — ${dueText(duty.due, member.lang)}${mark(n)}`).join('\n');
  const count = items.length === 2 ? 'متابعتين' : `${items.length} متابعات`;
  const body = en
    ? oneOf(
        [
          `Peace be upon you ${name},\nYou have ${items.length} follow-ups:\n${lines}\nTell me which one is finished, or write "all done". If something is in the way, let me know.`,
          `Hello ${name}, peace be upon you.\nA reminder about these follow-ups:\n${lines}\nWrite the name of any that is finished, or "all done" when they all are.`,
          `Peace be upon you ${name},\nThese are with you:\n${lines}\nAnswer with what is finished, or "all done"; tell me if anything is stuck.`,
        ],
        turn,
      )
    : oneOf(
        [
          `السلام عليكم ${name}،\nعندك ${count}:\n${lines}\nاكتب لي اسم اللي خلص منها، أو «كلها تم»، ولو فيه عائق خبّرني.`,
          `هلا ${name}، السلام عليكم.\nللتذكير بهذي المتابعات:\n${lines}\nاللي ينتهي منها اكتب لي اسمه، أو «كلها تم» إذا خلصت كلها.`,
          `السلام عليكم ${name}، حياك الله.\nهذي المتابعات اللي عندك:\n${lines}\nردّ علي باللي تم منها، أو «كلها تم»، ولو شي متعطّل وضّح لي.`,
        ],
        turn,
      );
  return `${body}\n\n${tagFor(en, turn)}`;
}

/** What they are told after they answer. `turn` moves the wording on, as for the reminders. */
export function ackText(kind: 'done' | 'doneAll' | 'ack' | 'moved' | 'passed' | 'received', duty: Duty, member: Pick<TeamMember, 'name' | 'lang'>, turn?: number): string {
  const en = isEnglish(member.lang);
  const name = member.name;
  const when = dueText(duty.due, member.lang);
  const ar: Record<typeof kind, string[]> = {
    done: [`تم تسجيله، شكراً ${name} 🙏`, `سجّلته، يعطيك العافية ${name} 🙏`, `ممتاز، تم التسجيل. شكراً ${name}`, `وصل وتم تسجيله، مشكور ${name} 🙏`],
    doneAll: [`تم تسجيلها كلها، شكراً ${name} 🙏`, `سجّلتها كلها، يعطيك العافية ${name} 🙏`, `ممتاز، كلها تسجّلت. شكراً ${name}`],
    ack: ['تمام 👍', 'تمام، مشكور 👍', 'وصل 👍', 'زين، بالتوفيق 👍'],
    moved: [`تمام، سجلت الموعد الجديد: ${when}.`, `زين، عدّلت الموعد إلى ${when}.`, `تم، الموعد الجديد ${when}.`],
    passed: ['وصلني، أبلّغ عبدالرحمن وأرد عليك.', 'تمام، بوصّلها لعبدالرحمن وأرجع لك.', 'وصلت، أبلّغ عبدالرحمن وأخبرك.'],
    received: ['وصلت رسالتك لعبدالرحمن.', 'تم، رسالتك وصلت لعبدالرحمن.', 'وصلت، وبلّغت عبدالرحمن.'],
  };
  const english: Record<typeof kind, string[]> = {
    done: [`Recorded, thank you ${name} 🙏`, `Noted as done. Thanks ${name} 🙏`, `Got it, recorded. Thank you ${name}`],
    doneAll: [`All recorded, thank you ${name} 🙏`, `Noted, all of them are done. Thanks ${name} 🙏`],
    ack: ['Noted 👍', 'Got it, thanks 👍', 'Received 👍'],
    moved: [`Noted, the new date is ${when}.`, `Fine, I moved it to ${when}.`, `Done, it is now due ${when}.`],
    passed: ['Got it, I will tell Abdulrahman and come back to you.', 'Understood, I will pass it to Abdulrahman and get back to you.', 'Received. I will let Abdulrahman know and tell you.'],
    received: ['Your message reached Abdulrahman.', 'Done, your message is with Abdulrahman.', 'Received, and Abdulrahman has been told.'],
  };
  return `${oneOf(en ? english[kind] : ar[kind], turn)}\n\n${tagFor(en, turn)}`;
}

/** What the user is told when someone does not answer. */
export function escalationText(duty: Duty, lang: 'ar' | 'en' = 'ar'): string {
  return lang === 'en'
    ? `⏰ ${duty.name} has not answered two reminders: ${duty.title} (due ${dueText(duty.due, 'en')}). Tell me what to do.`
    : `⏰ ${duty.name} ما رد على تذكيرين: ${duty.title} (الموعد ${dueText(duty.due, 'ar')}). تبي أتصرف؟`;
}
