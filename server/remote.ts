import { randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { CardMeeting, InboxMessage, Lang, Proposal } from '../shared/types.js';
import { answering, chat, currentConversation } from './ai/chat.js';
import { approveCard, cancelCard } from './approve.js';
import { BotInputError, queueCommand, type Order } from './bot.js';
import { askForFile } from './media.js';
import { alertOrderCards, alertWhatsAppApproval } from './notify.js';
import { config } from './config.js';
import { RETENTION } from './retention.js';
import { audit, save, state } from './store.js';
import { cleanText, stripInvisible } from './ai/untrusted.js';

/**
 * Orders the user sends from their own second WhatsApp number (state.bot.orderPhone, set only in the signed-in
 * app). They go to the assistant exactly as if typed in the app, in the same conversation, and the answer goes
 * back to that number. The number is matched exactly, private chats only: a message from anyone else, a group,
 * or a forward in another chat is never an order.
 *
 * The number is locked until the PIN unlocks it ("فتح 123456" / "unlock 123456", for an hour; "قفل" / "lock"
 * locks it again), so a lost or borrowed phone can neither ask about the user's mail and calendar nor act.
 * An order sent while locked is held for a few minutes and runs once the number is unlocked.
 *
 * Anything that sends, books or changes something becomes an approval card, as in the app, approved with the
 * PIN each time: "approve 3 123456". PIN messages are handled here, before the assistant, so the PIN never
 * reaches Claude or the conversation. Wrong PINs lock the PIN for an hour, everything done with the PIN is
 * logged as made from WhatsApp, and the user's phones are told.
 */

/** At most this many orders an hour (a lost phone, or a loop with another bot, cannot run up Claude). */
const PER_HOUR = 30;
/** Only orders this fresh are carried out: older ones (read again when the bot starts) are not. */
const FRESH_MS = 10 * 60_000;
/** Longest wait for an answer the app is writing in the same conversation. */
const WAIT_MS = 2 * 60_000;
/** A card can be approved from WhatsApp only this long after it was made. */
const CARD_FRESH_MS = 30 * 60_000;
/** Wrong PINs allowed before WhatsApp approval is locked, and for how long. */
const MAX_WRONG = 3;
const LOCK_MS = 60 * 60_000;
/** How long the PIN unlocks the number for questions and orders, and how long an order sent while locked is held. */
const UNLOCK_MS = 60 * 60_000;
const HOLD_MS = 5 * 60_000;
/** Pictures and PDFs read from the user's own order number in a day. */
const OWN_FILES_PER_DAY = { image: 20, pdf: 5 };
/** What a picture or a PDF sent with no words is taken to ask. */
const FILE_ALONE = { ar: 'لخّص لي هذا في أسطر قليلة، وقل لي وش أحتاج أسوي. إذا فيه تاريخ أو موعد نهائي جهّز تذكيراً.' };

/** The order as the message it was, so the device bot can be asked for its file. */
const asMessage = (order: Order, phone: string): InboxMessage => ({ id: order.externalId, externalId: order.externalId, from: 'You', phone, channel: 'whatsapp', via: 'bot', text: order.text, receivedAt: new Date(order.at).toISOString(), replied: false, attachment: order.attachment });
/** While locked, the "send your PIN" notice goes out once in this long, however many messages arrive. */
const LOCK_NOTICE_MS = 2 * 60_000;

/** Picks one at random, so the same note to the order number is never worded the same way twice. */
const pickOne = <T>(list: readonly T[]): T => list[randomInt(list.length)];
/** A light signature that changes (and sometimes is left off), so WhatsApp does not read the replies as a machine. */
const sig = (): string => pickOne(['🤖 MAAI\n', 'MAAI\n', '🤖 MAAI · ', '🤖 ', '']);
/** Words that only ask "are you working?": answered any time, even while locked, without starting the order machinery. */
const PING = /^(?:اختبار|تجربه|تجربة|فحص|شغال|شغّال|شغاله|شغّاله|ping|test)\s*[?؟!.]*$/i;
const pingReply = (ar: boolean): string => pickOne(ar
  ? ['تمام، البوت شغّال ✅', 'جاهز وأسمعك ✅', 'شغّال تمام ✅', 'وصلتني، كل شي تمام ✅', 'إي، شغّال ومستعد ✅']
  : ['Working ✅', "I'm here and listening ✅", 'All good, up and running ✅', 'Got it — all fine ✅']);
/** Most messages kept while locked (they run together, as one order, once unlocked). */
const HELD_MAX = 10;
/**
 * Cards that can only be approved in the app: they act on the user's work computer. Opening a web link is the
 * exception (it only shows a page, and the card shows the exact address); files and other tasks stay in the app.
 */
const appOnly = (p: Proposal) => p.kind === 'device' && p.action !== 'open_url';

const arabic = (text: string) => /[؀-ۿ]/.test(text);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------- The PIN ----------

const scryptAsync = promisify(scrypt);
// Hashing is done off the event loop (async scrypt): a WhatsApp message can ask for several PIN checks at once, and
// scryptSync would block every other request for tens of milliseconds each while they run.
const hashPin = async (pin: string, salt: string): Promise<string> => ((await scryptAsync(pin, salt, 32)) as Buffer).toString('hex');

/** Sets the PIN for approving from WhatsApp (6 to 8 digits), or removes it (""). Only its salted hash is kept. */
export async function setOrderPin(value: unknown): Promise<void> {
  const pin = typeof value === 'string' ? value.trim() : '';
  if (pin && !/^\d{6,8}$/.test(pin)) throw new BotInputError('The PIN is 6 to 8 digits.');
  if (pin && /^(\d)\1+$/.test(pin)) throw new BotInputError('Choose a PIN that is not one digit repeated.');
  if (pin) {
    const salt = randomBytes(16).toString('hex');
    state.bot.orderPin = { salt, hash: await hashPin(pin, salt) };
  } else {
    delete state.bot.orderPin;
  }
  delete state.bot.pinFails;
  save();
}

async function pinMatches(pin: string): Promise<boolean> {
  const saved = state.bot.orderPin;
  if (!saved) return false;
  const given = Buffer.from(await hashPin(pin, saved.salt), 'hex');
  const expected = Buffer.from(saved.hash, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * Checks a PIN typed on WhatsApp. Null when it is right; otherwise what to answer (no PIN set, locked after
 * wrong tries, or how many tries are left). Three wrong PINs in an hour lock the PIN for an hour.
 */
async function checkPin(pin: string | undefined, ar: boolean, now: number, what: string): Promise<string | null> {
  if (!state.bot.orderPin) return ar ? 'يحتاج رمز PIN: عيّنه في MAAI ← التحكم ← الواتساب والردود ← رمز الموافقة.' : 'This needs a PIN: set it in MAAI → Control → WhatsApp & replies → Approval PIN.';
  const fails = state.bot.pinFails;
  if (fails && fails.count >= MAX_WRONG && now - Date.parse(fails.since) < LOCK_MS) {
    return ar ? 'الرمز مقفل ساعة بسبب محاولات خاطئة. استخدم التطبيق.' : 'The PIN is locked for an hour after wrong tries. Use the app.';
  }
  if (!pin) return ar ? 'أرسل الرمز مع الأمر.' : 'Send your PIN with it.';
  if (await pinMatches(pin)) {
    delete state.bot.pinFails;
    return null;
  }
  const fresh = !fails || now - Date.parse(fails.since) >= LOCK_MS;
  state.bot.pinFails = { count: fresh ? 1 : fails.count + 1, since: fresh ? new Date(now).toISOString() : fails.since };
  const left = MAX_WRONG - state.bot.pinFails.count;
  audit(`Wrong PIN from WhatsApp (${what})`, 'WhatsApp order number', 'error');
  if (left <= 0) {
    audit('WhatsApp PIN locked for an hour after wrong tries', 'WhatsApp order number', 'error');
    void alertWhatsAppApproval(ar ? 'رمز خاطئ ٣ مرات من رقم الأوامر: أُقفل الرمز ساعة' : '3 wrong PINs from the order number: the PIN is locked for an hour', { ar: 'رمز خاطئ من الواتساب', en: 'Wrong PIN from WhatsApp' }).catch(() => {});
    return ar ? 'رمز خاطئ. أُقفل الرمز ساعة.' : 'Wrong PIN. The PIN is now locked for an hour.';
  }
  return ar ? `رمز خاطئ. باقي ${left} محاولة.` : `Wrong PIN. ${left} tries left.`;
}

const unlocked = (now: number) => Boolean(state.bot.orderUnlockedUntil && Date.parse(state.bot.orderUnlockedUntil) > now);

/** Locks the order number now (also from the admin page). */
export function lockOrders(): void {
  delete state.bot.orderUnlockedUntil;
  delete state.bot.orderLockNoticeAt;
  held = null;
  save();
}

const UNLOCK = /^(?:unlock|فتح|افتح)\s+(\S+)\s*$/i;
const LOCK = /^(?:lock|قفل|اقفل)\s*$/i;

/** What was sent while the number was locked (often one request written over several messages): run together, as one order, once it is unlocked (if that is soon). */
let held: { orders: Order[]; at: number } | null = null;

// ---------- Numbered cards ----------

/**
 * Gives each card made from an order a short number to approve it by, with its full description. A card whose
 * description does not fit in the WhatsApp answer is listed by title only, and can be approved in the app only.
 */
function number(cards: Proposal[], lang: Lang, now: number): string[] {
  const list = (state.bot.orderCards ?? []).filter((c) => now - Date.parse(c.at) < 24 * 3_600_000);
  let room = ROOM_FOR_CARDS;
  const shown = cards.map((card) => {
    state.bot.cardNo = ((state.bot.cardNo ?? 0) % 999) + 1;
    const no = state.bot.cardNo;
    const full = `#${no} ${describe(card, lang)}`;
    const fits = full.length <= room;
    if (fits) room -= full.length;
    list.push({ no, id: card.id, at: new Date(now).toISOString(), ...(fits ? {} : { appOnly: true }) });
    return fits ? full : `#${no} ${cleanText(card.title, 80)} (${lang === 'ar' ? 'طويلة: وافق عليها من التطبيق' : 'too long to show here: approve it in the app'})`;
  });
  state.bot.orderCards = list.slice(-RETENTION.orderCards);
  return shown;
}

/** The calendar line of a card that sends a reply and books the time it agrees to. */
function booksToo(m: CardMeeting | undefined, when: (iso: string) => string, ar: boolean): string {
  if (!m) return '';
  const clash = m.clash ? ` ⚠️ ${ar ? 'عندك وقتها' : 'you already have'}: ${cleanText(m.clash, 80)}` : '';
  const prayer = m.prayer ? ` ⚠️ ${ar ? 'وقت صلاة' : 'prayer time'}` : '';
  return `\n📅 ${ar ? 'وينضاف لتقويمك' : 'Also added to your calendar'}: ${cleanText(m.title, 120)} · ${when(m.start)} (${m.minutes} ${ar ? 'دقيقة' : 'min'})${clash}${prayer}`;
}

/**
 * Everything a card will do, in full, so approving it from WhatsApp approves exactly what was read: the real
 * address or number (never only the name Claude gave it) and the whole text. Approval carries out the card as
 * it is, so nothing it does may be left out or shortened here.
 */
function describe(p: Proposal, lang: Lang): string {
  const when = (iso: string) => new Intl.DateTimeFormat(lang === 'ar' ? 'ar-SA' : 'en-GB', { timeZone: config.timezone, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
  const ar = lang === 'ar';
  // Names, subjects and titles can carry a stranger's words: one clean line each, so none can forge a "#N" line or hide text.
  const one = (text: string | undefined, max = 120) => cleanText(text, max);
  switch (p.kind) {
    case 'email': {
      const elsewhere = p.replyElsewhere ? `\n⚠️ ${ar ? `عنوان الرد عندهم ${one(p.replyElsewhere, 120)} وليس عنوان المرسل` : `They asked for replies at ${one(p.replyElsewhere, 120)}, not the sender's own address`}` : '';
      return `✉️ ${ar ? 'إيميل إلى' : 'Email to'} ${p.toName ? `${one(p.toName, 40)} <${one(p.to, 200)}>` : one(p.to, 200)}${elsewhere}\n${ar ? 'الموضوع' : 'Subject'}: ${one(p.subject, 200)}\n${block(p.body)}${booksToo(p.meeting, when, ar)}`;
    }
    case 'whatsapp': return `💬 ${ar ? 'واتساب إلى' : 'WhatsApp to'} ${one(p.toName, 40)} (+${one(p.phone, 20)})\n${block(p.body)}${booksToo(p.meeting, when, ar)}`;
    case 'meeting': return `📅 ${one(p.title)}${p.attendeeEmail ? ` · ${one(p.attendeeEmail, 200)}` : ''}${p.options[0] ? ` · ${when(p.options[0].start)} (${p.minutes} ${ar ? 'دقيقة' : 'min'})` : ''}${p.options.length > 1 ? (ar ? ' (الخيار الأول)' : ' (first option)') : ''}`;
    case 'reminder': return `⏰ ${one(p.title)} · ${one(p.when, 80)}`;
    case 'asana': return `✅ ${one(p.taskName)}${p.comment ? `\n${ar ? 'تعليق' : 'Comment'}: ${block(p.comment)}` : ''}${p.complete ? (ar ? '\n(إنهاء المهمة)' : '\n(mark done)') : ''}${p.dueOn ? `\n${ar ? 'الموعد' : 'Due'}: ${one(p.dueOn, 40)}` : ''}`;
    case 'asana_new': return `➕ ${one(p.title)}${p.notes ? `\n${block(p.notes)}` : ''}${p.dueOn ? `\n${ar ? 'الموعد' : 'Due'}: ${one(p.dueOn, 40)}` : ''}${p.projectGid ? `\n${ar ? 'المشروع' : 'Project'}: ${one(p.projectGid, 40)}` : ''}`;
    case 'remember': return `🧠 ${one(p.title)}`;
    case 'device': return p.action === 'open_url' ? `🌐 ${ar ? 'فتح على جهازك' : 'Open on your computer'}: ${block(p.task)}` : `🖥️ ${one(p.title)}`;
  }
}

/**
 * A longer text shown whole (a message body) without invisible or direction-changing characters. Line breaks stay, but
 * every continuation line is indented, so a line inside it can never start with "#8 ..." and pass for another card.
 */
const block = (text: string) => stripInvisible(text).split(/\r\n|\r|\n/).map((l, i) => (i ? `  ${l}` : l)).join('\n');

/** Room in one WhatsApp answer for the cards' full descriptions (the rest is the assistant's words and the how-to). */
const ROOM_FOR_CARDS = 3000;

// ---------- Approving from WhatsApp ----------

// Only these words decide a card: a casual 'yes 2' or 'لا 3' (an answer to a question) stays an order.
const APPROVE = /^(?:approve|موافق|وافق|اعتمد)\s*#?\s*(\d{1,3})(?:\s+(\S+))?\s*$/i;
/** An approval word and a card number ("موافق 3 …"): never passed to the assistant, even when the rest is not understood. */
const LOOKS_LIKE_APPROVAL = /^(?:approve|موافق|وافق|اعتمد)\s*#?\s*\d/i;

/**
 * Arabic keyboards type ٠١٢٣ (and Persian ones ۰۱۲۳): read them as 0123, and drop the invisible direction
 * marks phones add around numbers, so "موافق ١ ١٢٣٤٥٦" is read the same as "approve 1 123456".
 */
const plainDigits = (text: string) =>
  text
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/g, '')
    .trim();

/** Whether the message holds the PIN anywhere (then it is never passed to the assistant). */
// A few numbers at most: each check is a deliberately slow hash, and a long text must not stall the server.
const holdsPin = async (text: string): Promise<boolean> => {
  for (const candidate of (text.match(/\d{6,8}/g) ?? []).slice(0, 5)) if (await pinMatches(candidate)) return true;
  return false;
};
const CANCEL = /^(?:cancel|الغ|الغي|إلغاء|الغاء)\s*#?\s*(\d{1,3})\s*$/i;

/** Handles "approve 3 123456" and "cancel 3". Returns the answer, or null when the message is not one of those. */
async function approval(text: string, lang: Lang, now: number): Promise<string | null> {
  const ar = lang === 'ar';
  const approve = APPROVE.exec(text);
  const cancel = approve ? null : CANCEL.exec(text);
  if (!approve && !cancel) return null;
  const no = Number((approve ?? cancel)![1]);
  const entry = (state.bot.orderCards ?? []).find((c) => c.no === no);
  const card = entry && state.proposals.find((p) => p.id === entry.id);
  if (!card) return ar ? `ما فيه بطاقة رقم ${no}.` : `There is no card #${no}.`;
  if (card.status !== 'pending') return ar ? `البطاقة #${no} ${card.status === 'approved' ? 'تمت الموافقة عليها' : 'ملغاة'} من قبل.` : `Card #${no} is already ${card.status}.`;

  if (cancel) {
    cancelCard(card, 'You (WhatsApp)');
    return ar ? `ألغيت البطاقة #${no}.` : `Cancelled card #${no}.`;
  }

  const pinProblem = await checkPin(approve![2], ar, now, `card #${no}`);
  if (pinProblem) return approve![2] || !state.bot.orderPin ? pinProblem : ar ? `أرسل: موافق ${no} ثم رمزك` : `Send: approve ${no} and your PIN`;
  if (entry.appOnly) return ar ? `البطاقة #${no} طويلة ولم تُعرض كاملة هنا: وافق عليها من التطبيق.` : `Card #${no} was too long to show in full here: approve it in the app.`;
  if (appOnly(card)) return ar ? `البطاقة #${no} تعمل على جهازك، ووافق عليها من التطبيق فقط.` : `Card #${no} acts on your computer: approve it in the app.`;
  if (now - Date.parse(entry.at) > CARD_FRESH_MS) return ar ? `البطاقة #${no} قديمة (أكثر من ٣٠ دقيقة). وافق عليها من التطبيق.` : `Card #${no} is over 30 minutes old. Approve it in the app.`;
  try {
    // Carried out exactly as shown in full when it was made: the card's own content, nothing changed.
    const done = await approveCard(card, { ...card }, 'You (WhatsApp, with PIN)');
    void alertWhatsAppApproval(done).catch(() => {});
    return `✅ ${done}`;
  } catch (error) {
    return ar ? `ما تمت: ${(error as Error).message}` : `Not done: ${(error as Error).message}`;
  }
}

/** The bot could not get a voice note from WhatsApp (or it was too long): say so on WhatsApp. */
export function voiceFailed(reason: string): void {
  const phone = state.bot.orderPhone;
  if (!phone) return;
  const text =
    reason === 'too-long'
      ? 'الرسالة الصوتية أطول من ٣ دقائق. أرسل رسالة أقصر أو اكتبها.\nThat voice note is over 3 minutes. Send a shorter one, or type it.'
      : 'ما قدرت أقرأ رسالتك الصوتية من الواتساب. أرسلها مرة ثانية أو اكتبها.\nI could not get your voice note from WhatsApp. Send it again, or type it.';
  queueCommand({ kind: 'reply', phone, toName: 'MAAI', text: `${sig()}${text}`, automatic: true, tag: 'self' });
}

// ---------- Orders ----------

/** Orders run one after another, in the order they were sent. */
let queue: Promise<void> = Promise.resolve();

/** Takes one order (already checked to come from the order number) and answers it on WhatsApp. */
export function takeOrder(order: Order, now = Date.now()): void {
  const done = state.bot.orders ?? (state.bot.orders = []);
  if (done.includes(order.externalId) || now - order.at > FRESH_MS) return;
  done.push(order.externalId);
  // Handled order ids are remembered so a message delivered twice is carried out once; only the latest are kept.
  if (done.length > RETENTION.orderIds) done.splice(0, done.length - RETENTION.orderIds);
  save();
  // Its clock starts when it runs: an order can wait behind others for a while.
  queue = queue.then(() => carryOut(order, Date.now())).catch((error: Error) => console.error('Order failed:', error.message));
}

/** Sends one answer to the order number. */
type Reply = (text: string) => unknown;

/** Counts the order against the hour's limit. False when the limit is reached: it is not carried out. */
function withinHourLimit(lang: Lang, now: number, reply: Reply): boolean {
  const hourAgo = new Date(now - 3_600_000).toISOString();
  const recent = (state.bot.orderTimes ?? []).filter((t) => t > hourAgo);
  if (recent.length >= PER_HOUR) {
    // Said once, when the limit is reached; then quiet until the hour passes.
    if (recent.length === PER_HOUR) reply(lang === 'ar' ? `وصلت الحد (${PER_HOUR} أمر في الساعة). جرّب بعد قليل.` : `That is ${PER_HOUR} orders this hour, the limit. Try again a little later.`);
    // One entry past the limit marks that the notice was sent; more would only grow the list.
    state.bot.orderTimes = recent.length === PER_HOUR ? [...recent, new Date(now).toISOString()] : recent;
    return false;
  }
  state.bot.orderTimes = [...recent, new Date(now).toISOString()];
  return true;
}

/** "فتح 123456": checks the PIN, unlocks for an hour, and queues what was held while the number was locked. */
async function unlockWithPin(pin: string, ar: boolean, now: number, reply: Reply): Promise<void> {
  const problem = await checkPin(pin, ar, now, 'unlock');
  save();
  if (problem) {
    reply(problem);
    return;
  }
  state.bot.orderUnlockedUntil = new Date(now + UNLOCK_MS).toISOString();
  save();
  audit('Order number unlocked from WhatsApp for an hour', 'You (WhatsApp, with PIN)', 'done');
  void alertWhatsAppApproval(ar ? 'فُتح رقم الأوامر لمدة ساعة' : 'The order number was unlocked for an hour', { ar: 'فُتح من الواتساب', en: 'Unlocked from WhatsApp' }).catch(() => {});
  reply(ar ? pickOne(['🔓 مفتوح لمدة ساعة. للقفل الآن أرسل: قفل', '🔓 فتحت لك ساعة. للإقفال الحين أرسل: قفل', '🔓 تمام، مفتوح ساعة. إذا بتقفل أرسل: قفل']) : pickOne(['🔓 Unlocked for an hour. To lock now, send: lock', '🔓 Open for an hour. Send: lock to close now', '🔓 Done, open for an hour. Send lock to close.']));
  const waiting = held;
  held = null;
  delete state.bot.orderLockNoticeAt;
  if (waiting && now - waiting.at < HOLD_MS && waiting.orders.length) {
    // Several messages are one request written in pieces: they run as one order, in the order they came.
    const withFile = [...waiting.orders].reverse().find((o) => o.attachment);
    const order: Order = { ...(withFile ?? waiting.orders[waiting.orders.length - 1]), text: waiting.orders.map((o) => o.text.trim()).filter(Boolean).join('\n') };
    queue = queue.then(() => carryOut(order, Date.now())).catch((error: Error) => console.error('Order failed:', error.message));
  }
}

/** An order sent while the number is locked: held to run after unlocking, and answered with the "send your PIN" notice. */
function holdWhileLocked(order: Order, withPin: boolean, ar: boolean, now: number, reply: Reply): void {
  // Kept to run after unlocking, unless it holds the PIN (which never reaches the assistant). The reply is the same.
  if (!withPin) {
    if (!held || now - held.at >= HOLD_MS) held = { orders: [], at: now };
    held.orders = [...held.orders, order].slice(-HELD_MAX);
  }
  // Said once for a run of messages (with or without the PIN in them, so the silence tells nothing either).
  const last = Date.parse(state.bot.orderLockNoticeAt ?? '');
  if (Number.isFinite(last) && now - last < LOCK_NOTICE_MS) return;
  state.bot.orderLockNoticeAt = new Date(now).toISOString();
  save();
  reply(ar ? pickOne(['🔒 رقم الأوامر مقفل. أرسل: فتح ثم رمزك (مثال: فتح 123456)، وبنفّذ اللي أرسلته.', '🔒 الرقم مقفول حاليًا. افتحه بـ: فتح ثم رمزك، وراح أنفّذ طلبك بعدها.', '🔒 مقفول. أرسل «فتح» ومعها رمزك عشان أكمل اللي طلبته.']) : pickOne(['🔒 Locked. Send: unlock <your PIN> (e.g. unlock 123456), and what you sent runs then.', '🔒 The number is locked. Send unlock and your PIN, and I will run what you sent.', '🔒 Locked right now. Open it with: unlock <PIN>, then your message runs.']));
}

/** Puts the order to the assistant, in the conversation open in the app, and answers with its words and its numbered cards. */
async function askAssistant(order: Order, text: string, phone: string, lang: Lang, now: number, reply: Reply): Promise<void> {
  const ar = lang === 'ar';
  const conversation = currentConversation();
  for (const start = Date.now(); answering.has(conversation.id) && Date.now() - start < WAIT_MS; ) await pause(1000);
  if (answering.has(conversation.id)) {
    reply(lang === 'ar' ? 'المساعد مشغول بالرد في التطبيق. أرسل الأمر مرة ثانية بعد دقيقة.' : 'MAAI is busy answering in the app. Send the order again in a minute.');
    return;
  }
  answering.add(conversation.id);
  try {
    audit('Order from your WhatsApp number', 'You (WhatsApp)', 'done');
    // The picture or PDF is fetched only now: the number is unlocked and the order is about to run.
    const file = order.attachment ? await askForFile(asMessage(order, phone), OWN_FILES_PER_DAY) : null;
    if (order.attachment && !file) {
      reply(ar ? 'ما قدرت أجيب الملف من الواتساب (أو وصلت حد اليوم). أرسله مرة ثانية بعد قليل، أو اكتب الأمر.' : 'I could not get the file from WhatsApp (or today\'s limit is reached). Send it again in a moment, or type the order.');
      return;
    }
    const files = file ? [{ id: order.externalId, name: file.kind === 'pdf' ? 'whatsapp.pdf' : 'whatsapp-photo', kind: file.kind, mime: file.mime, bytes: file.data.length, data: file.data, at: now }] : [];
    const answer = files.length ? await chat(conversation, `(from my WhatsApp) ${text.slice(0, 4000)}`, lang, undefined, files) : await chat(conversation, `(from my WhatsApp) ${text.slice(0, 4000)}`, lang);
    const cards = number(answer.proposals, lang, now);
    const how = state.bot.orderPin
      ? ar ? 'للموافقة أرسل: موافق <الرقم> <رمزك> · للإلغاء: الغ <الرقم> · أو من التطبيق.' : 'To approve, send: approve <number> <your PIN> · to cancel: cancel <number> · or use the app.'
      : ar ? 'وافق من تطبيق MAAI (أو عيّن رمز PIN في التحكم ← الواتساب والردود لتوافق من هنا).' : 'Approve in the MAAI app (or set a PIN in Control → WhatsApp & replies to approve from here).';
    const waiting = cards.length ? `\n\n📝 ${ar ? 'بانتظار موافقتك:' : 'Waiting for your approval:'}\n${cards.join('\n\n')}\n\n${how}` : '';
    // Names offered to choose from: numbered, so the answer is one digit.
    const names = answer.choices?.length ? `\n\n${answer.choices.map((c, i) => `${i + 1}. ${c.label}`).join('\n')}\n${ar ? 'رد برقم الاسم.' : 'Answer with the number.'}` : '';
    reply(`${answer.text}${names}${waiting}`);
    if (cards.length) await alertOrderCards(cards.length);
  } catch (error) {
    reply(lang === 'ar' ? `ما قدرت أنفّذ الأمر: ${(error as Error).message}` : `Could not carry out the order: ${(error as Error).message}`);
  } finally {
    answering.delete(conversation.id);
    save();
  }
}

async function carryOut(order: Order, now: number): Promise<void> {
  const phone = state.bot.orderPhone;
  if (!phone) return;
  const lang: Lang = arabic(order.text) ? 'ar' : 'en';
  const reply = (text: string) => queueCommand({ kind: 'reply', phone, toName: 'MAAI', text: `${sig()}${text}`.slice(0, 4000), automatic: true, tag: 'self' });

  // A recording that reaches here is one the device bot could not write out (it does that itself, on the user's
  // computer; the first note only starts the set-up). Nothing outside is used to hear it: say so, and offer both ways on.
  if (order.audio) {
    reply('ما قدرت أحوّل التسجيل لنص الآن. جرّب بعد دقائق، أو اكتب الأمر.\nI could not turn that voice note into text just now. Try again in a few minutes, or type the order.');
    return;
  }

  // "اختبار" / "ping": a quick are-you-alive check. Answered whatever the lock state, and it never uses up an order.
  if (PING.test(plainDigits((order.text ?? '').trim()))) {
    reply(pingReply(arabic(order.text)));
    return;
  }

  if (!withinHourLimit(lang, now, reply)) return;

  // A picture or a PDF with no words is an order too: "tell me what this is and what I need to do".
  const text = order.text.trim() || (order.attachment ? FILE_ALONE.ar : '');
  if (!text) {
    // No words to tell the language by: both.
    reply('ما قدرت أقرأ هذي الرسالة (ملف من نوع ما أقراه). اكتب الأمر، أو أرسله تسجيلاً صوتياً أو صورة أو PDF.\nI could not read that message (a kind of file I do not read). Type the order, or send it as a voice note, a picture or a PDF.');
    return;
  }

  const plain = plainDigits(text);
  const ar = lang === 'ar';

  // "فتح 123456" unlocks for an hour (and runs an order held while locked); "قفل" locks again.
  if (LOCK.test(plain)) {
    lockOrders();
    audit('Order number locked from WhatsApp', 'You (WhatsApp)', 'done');
    reply(ar ? pickOne(['🔒 قفلت رقم الأوامر.', '🔒 تم القفل.', '🔒 أقفلت الرقم الحين.']) : pickOne(['🔒 Locked.', '🔒 Locked it now.', '🔒 Order number locked.']));
    return;
  }
  const unlock = UNLOCK.exec(plain);
  if (unlock) {
    await unlockWithPin(unlock[1], ar, now, reply);
    return;
  }

  // "approve 3 123456" / "cancel 3" never go to the assistant: the PIN stays out of Claude and the history.
  const decided = await approval(plain, lang, now).finally(save);
  if (decided) {
    reply(decided);
    return;
  }
  // An approval or unlock MAAI could not read, or anything with the PIN in it, stays out of the assistant too.
  // While the number is locked, a number in the message is not checked against the PIN here: the answer would
  // differ when it matched, letting someone holding the phone test five guesses a message past the three-tries lock.
  const withPin = await holdsPin(plain);
  if (LOOKS_LIKE_APPROVAL.test(plain) || /^(?:unlock|فتح|افتح)\s*\d/i.test(plain) || (withPin && unlocked(now))) {
    reply(lang === 'ar' ? 'ما فهمت الموافقة. اكتبها هكذا: موافق 3 ثم رمزك (مثال: موافق 3 123456).' : 'I could not read that approval. Write it like: approve 3 and your PIN (for example: approve 3 123456).');
    return;
  }

  // Questions and orders need the number unlocked: a phone in someone else's hand learns nothing.
  if (!unlocked(now)) {
    holdWhileLocked(order, withPin, ar, now, reply);
    return;
  }

  await askAssistant(order, text, phone, lang, now, reply);
}
