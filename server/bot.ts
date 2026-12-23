import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { BotCommand, BotStatus, DeviceAction, InboxMessage } from '../shared/types.js';
import { config } from './config.js';
import { isEmail } from './mail.js';
import { phoneDigits } from '../shared/vcard.js';
import { agentEnabled, audit, id, save, state } from './store.js';
import { cleanText } from './ai/untrusted.js';
import { alertMessage } from './notify.js';
import { answer, answerLeftovers, replyWaitSeconds, summaryComes, tell, whyNot } from './intake.js';
import { claimInbound } from './inbound.js';

/**
 * The user's own device bot (for example a Grok bot on their computer or phone). It connects to MAAI,
 * never the other way round: every hour it delivers the WhatsApp and email it read, and every minute or so
 * it asks for commands. It proves itself with a device key that only its hash is kept of. MAAI sends it
 * only two things: the fixed WhatsApp note (once per person per 6 hours) and what the user approved.
 */

/** Delivered messages kept, newest first. */
const MAX_MESSAGES = 1000;
/** Most messages in one delivery. */
export const MAX_BATCH = 200;
/** Commands kept in the history (waiting ones are always kept). */
const MAX_COMMANDS = 200;
/** A command the bot has not picked up in this long is dropped: a reply a day late is worse than none. */
const COMMAND_TTL_MS = 24 * 3_600_000;
/** Saving a contact is as good days later: it waits for the computer to be on. */
const CONTACT_TTL_MS = 14 * 24 * 3_600_000;
/** A sign-in code not picked up in this long has expired anyway. */
const OTP_TTL_MS = 5 * 60_000;
/** Only messages this recent are answered or alerted, so reading older chats does not answer weeks of messages. */
const ACK_RECENT_MS = 30 * 60_000;
/** Connected but silent longer than this: the Inbox says the bot looks stopped. */
const STALE_MS = 2 * 3_600_000;

// ---------- The device key ----------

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

export function botStatus(now = Date.now()): BotStatus {
  const { keyHash, keyHint, device, lastSeen, lastSync } = state.bot;
  const connected = Boolean(keyHash);
  return {
    connected,
    keyHint: connected ? keyHint : undefined,
    device,
    lastSeen,
    lastSync,
    stale: connected && (!lastSeen || now - Date.parse(lastSeen) > STALE_MS),
    waiting: state.bot.commands.filter((c) => c.status === 'queued').length,
    messages: state.inbox.filter((m) => m.via === 'bot').length,
    replyMode: state.replyMode,
    replyWait: replyWaitSeconds(),
    replyRules: state.replyRules,
    contacts: state.contacts.length,
    orderPhone: state.bot.orderPhone,
    orderPin: Boolean(state.bot.orderPin),
    ...(state.bot.orderUnlockedUntil && Date.parse(state.bot.orderUnlockedUntil) > now ? { orderUnlockedUntil: state.bot.orderUnlockedUntil } : {}),
    ...(linkNeeded(now) ? { link: { ...(link!.code ? { code: link!.code } : { qr: true }), at: new Date(link!.at).toISOString() } } : {}),
  };
}

// ---------- Linking WhatsApp ----------

/** WhatsApp gives a new code every 3 minutes; an old one is not shown. */
const LINK_FRESH_MS = 4 * 60_000;
/**
 * The code that links WhatsApp on the device, while it waits. Kept in memory only (never saved or logged):
 * whoever has it can link the user's WhatsApp, so it goes no further than the signed-in app.
 */
let link: { code?: string; at: number } | null = null;
const linkNeeded = (now: number) => Boolean(link && now - link.at < LINK_FRESH_MS);

/**
 * The bot says WhatsApp needs linking ({"code": "ABCD1234"} or {"qr": true}), or is linked again ({"linked": true}).
 * The first time in a while it is needed, the user's phones are told, without the code (it would show on the lock screen).
 */
export function receiveLink(body: unknown, tell: () => Promise<void>, now = Date.now()): void {
  const b = (body ?? {}) as Record<string, unknown>;
  if (b.linked === true) {
    link = null;
    return;
  }
  const code = str(b.code, 20).replace(/[\s-]/g, '').toUpperCase();
  if (code && !/^[A-Z0-9]{8}$/.test(code)) throw new BotInputError('The code is 8 letters or digits.');
  if (!code && b.qr !== true && typeof b.lost !== 'string') throw new BotInputError('Send {"code": "..."}, {"qr": true} or {"linked": true}.');
  if (typeof b.lost === 'string' && !code) {
    console.log(`Device bot: WhatsApp disconnected (${str(b.lost, 60)})`);
    return;
  }
  const fresh = !linkNeeded(now);
  link = { ...(code ? { code } : {}), at: now };
  if (fresh) void tell().catch((error: Error) => console.error('Link alert failed:', error.message));
}

/** Forgets the code (tests only). */
export function resetLink(): void {
  link = null;
}

export function seen(device?: string, now = Date.now()): void {
  state.bot.lastSeen = new Date(now).toISOString();
  if (device) state.bot.device = device;
  save();
}

// ---------- Messages the bot delivers ----------

export class BotInputError extends Error {}

const str = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const digits = (value: unknown) => str(value, 40).replace(/\D/g, '');

interface Incoming {
  externalId: string;
  channel: 'whatsapp' | 'email';
  from: string;
  phone?: string;
  email?: string;
  subject?: string;
  text: string;
  at: number;
  group: boolean;
  fromMe: boolean;
  /** Sent by the bot itself (MAAI's replies): neither kept nor taken as the user answering. */
  byMaai: boolean;
  /** A photo, voice note or file (its text is only a caption, if any). */
  media: boolean;
  /** What kind of attachment, when the bot says. */
  attachment?: InboxMessage['attachment'];
  /** A voice note the bot wrote out itself: the text is what was said. */
  voice: boolean;
  /** A voice note the bot could not write out: why, in words for the user. */
  voiceWhy?: string;
}

/** What the bot writes for a voice note it did not write out. */
const VOICE_NOTE_MARK = '[A voice note]';

/** Why a voice note has no words, for the user: the bot gives a short code and, sometimes, its own words. */
const VOICE_WHY: Record<string, string> = {
  installing: 'البوت يجهّز تحويل الصوت لأول مرة. جرّب بعد دقائق.',
  loading: 'نموذج الصوت يتحمّل على جهاز البوت لأول مرة. جرّب بعد دقائق.',
  off: 'تحويل الصوت متوقف على جهاز البوت.',
  model: 'نموذج الصوت ما تحمّل على جهاز البوت.',
  limit: 'وصل حد اليوم للرسائل الصوتية من هذا الشخص.',
  old: 'رسالة قديمة، ما تُحوَّل.',
  'no-file': 'البوت ما قدر ينزّل التسجيل من واتساب.',
  'too-long': 'التسجيل أطول من 3 دقائق.',
  empty: 'ما انفهم كلام في التسجيل.',
  timeout: 'التحويل أخذ أكثر من دقيقتين.',
  error: 'صار خطأ أثناء التحويل.',
};

/** "🎤 ما تحوّلت لنص: <why> (<the bot's own words>)". The bot's words are cleaned and kept short: information, never instructions. */
function voiceWhyText(code: unknown, detail: unknown): string {
  const known = typeof code === 'string' ? VOICE_WHY[code] : undefined;
  const words = cleanText(detail, 100).replace(/[<>]/g, ' ').replace(/\s+/g, ' ').trim();
  return `🎤 رسالة صوتية ما تحوّلت لنص: ${known ?? 'البوت ما ذكر السبب (حدّث البوت أو أعد تشغيله).'}${words ? ` (${words})` : ''}`;
}

/** One delivered message, checked field by field; null for something that cannot be used. */
/** Why delivered messages could not be used, counted for the server log. */
type Unusable = 'not an object' | 'no id' | 'no channel' | 'no text';

/** A field as text: numbers are accepted too, since some WhatsApp Web versions give ids as numbers. */
const field = (value: unknown, max: number) => (typeof value === 'number' && Number.isFinite(value) ? String(value) : str(value, max));

function parse(raw: unknown, now: number, why?: (reason: Unusable) => void): Incoming | null {
  if (!raw || typeof raw !== 'object') return why?.('not an object'), null;
  const m = raw as Record<string, unknown>;
  const externalId = field(m.id, 128);
  const channel = m.channel === 'email' ? 'email' : m.channel === 'whatsapp' ? 'whatsapp' : null;
  if (!externalId) return why?.('no id'), null;
  if (!channel) return why?.('no channel'), null;
  const phone = digits(m.phone);
  const email = str(m.email, 320);
  const media = m.media === true;
  const text = field(m.text, 4000) || (media ? '[A photo, voice note or file: MAAI cannot read these]' : '');
  if (!text) return why?.('no text'), null;
  const at = Date.parse(str(m.at, 40));
  return {
    externalId: `bot:${externalId}`,
    channel,
    from: cleanText(m.from, 60) || (phone ? `+${phone}` : email || 'Unknown'),
    phone: phone.length >= 5 && phone.length <= 20 ? phone : undefined,
    email: email && isEmail(email) ? email : undefined,
    subject: channel === 'email' ? cleanText(m.subject, 200) || undefined : undefined,
    text,
    // A time in the future (a wrong device clock) counts as now.
    at: Number.isFinite(at) ? Math.min(at, now) : now,
    group: m.group === true,
    fromMe: m.fromMe === true,
    byMaai: m.byMaai === true,
    media,
    attachment: media && (m.mediaType === 'image' || m.mediaType === 'pdf' || m.mediaType === 'voice' || m.mediaType === 'other') ? m.mediaType : undefined,
    voice: media && m.voice === true && m.mediaType === 'voice',
    voiceWhy: media && m.mediaType === 'voice' && m.voice !== true ? voiceWhyText(m.voiceWhy, m.voiceDetail) : undefined,
  };
}

export interface Delivery {
  stored: number;
  repeats: number;
  skipped: number;
  /** People MAAI is answering by itself. */
  noted: number;
  /** The user's own messages (they only mark chats as answered). */
  own: number;
  /** Orders from the user's order number (handed to the assistant, not kept in the Inbox). */
  orders: number;
}

/** A message from the user's own order number: an instruction for the assistant, not a message to answer. */
export interface Order {
  externalId: string;
  text: string;
  at: number;
  /** A voice note (its recording), written out before it is carried out. */
  audio?: Buffer;
  /** A picture or a PDF came with it: fetched from the device bot when the order is carried out. */
  attachment?: 'image' | 'pdf';
}

/** The user's order number (digits, international form), set in the admin page; empty to stop taking orders. */
export function setOrderPhone(value: unknown): void {
  const phone = typeof value === 'string' ? phoneDigits(value) : '';
  if (phone && (phone.length < 8 || phone.length > 15)) throw new BotInputError('Give the full number with the country code, for example 9665XXXXXXXX.');
  // A new number starts a new record; saving the same number again must not let recent orders run twice.
  if (phone !== state.bot.orderPhone) state.bot.orders = [];
  state.bot.orderPhone = phone || undefined;
  save();
}

/** Keeps what the bot delivered, marks chats the user already answered on the phone, and queues the fixed note. */
export function receiveFromBot(body: unknown, now = Date.now(), onOrder: (order: Order) => void = () => {}): Delivery {
  const list = (body as { messages?: unknown } | null)?.messages;
  if (!Array.isArray(list)) throw new BotInputError('Send {"messages": [...]}.');
  if (list.length > MAX_BATCH) throw new BotInputError(`At most ${MAX_BATCH} messages at a time.`);

  const known = new Set(state.inbox.map((m) => m.externalId).filter(Boolean));
  const reasons: Partial<Record<Unusable, number>> = {};
  const parsed = list.map((raw) => parse(raw, now, (reason) => (reasons[reason] = (reasons[reason] ?? 0) + 1)));
  const result: Delivery = { stored: 0, repeats: 0, skipped: parsed.filter((m) => !m).length, noted: 0, own: 0, orders: 0 };
  const incoming = parsed.filter((m): m is Incoming => m !== null).sort((a, b) => a.at - b.at);

  // The user's own messages are not kept; they only show which chats are already answered.
  const answeredAt = new Map<string, number>();
  for (const m of incoming) if (m.fromMe && !m.byMaai && m.phone) answeredAt.set(m.phone, Math.max(m.at, answeredAt.get(m.phone) ?? 0));
  for (const m of state.inbox) {
    const answered = m.phone ? answeredAt.get(m.phone) : undefined;
    if (answered && Date.parse(m.receivedAt) <= answered) m.replied = true;
  }

  const fresh: InboxMessage[] = [];
  for (const m of incoming) {
    if (m.fromMe) {
      result.own += 1;
      continue;
    }
    // Only a private message from exactly the order number is an order. It never reaches the Inbox or the
    // automatic replies; the assistant takes it (each message once, and only while fresh: see server/remote.ts).
    if (m.channel === 'whatsapp' && !m.group && m.phone && m.phone === state.bot.orderPhone) {
      result.orders += 1;
      onOrder({ externalId: m.externalId, text: m.media && /^\[A (photo|voice note)/.test(m.text) ? '' : m.text, at: m.at, ...(m.attachment === 'image' || m.attachment === 'pdf' ? { attachment: m.attachment } : {}) });
      continue;
    }
    if (known.has(m.externalId)) {
      result.repeats += 1;
      continue;
    }
    known.add(m.externalId);
    const answered = m.phone ? (answeredAt.get(m.phone) ?? 0) >= m.at : false;
    const message: InboxMessage = {
      id: id(),
      from: m.from,
      phone: m.phone,
      email: m.email,
      subject: m.subject,
      channel: m.channel,
      // A voice note written out by the bot is marked, so it is never mistaken for something the person typed.
      // One that could not be written out keeps its marker (other parts go by it) and says why, so it is never just silence.
      text: m.voice ? `🎤 ${m.text}`.slice(0, 4000) : m.voiceWhy && m.text === VOICE_NOTE_MARK ? `${VOICE_NOTE_MARK} ${m.voiceWhy}` : m.text,
      receivedAt: new Date(m.at).toISOString(),
      replied: answered,
      via: 'bot',
      attachment: m.attachment,
      group: m.group || undefined,
      externalId: m.externalId,
    };
    state.inbox.push(message);
    fresh.push(message);
    result.stored += 1;
  }

  // The newest message from each person gets MAAI's first reply (written in the background) and an alert.
  const newest = new Map<string, InboxMessage>();
  for (const message of fresh) if (message.channel === 'whatsapp' && !message.group && message.phone) newest.set(message.phone, message);
  const notAnswered: Record<string, number> = {};
  for (const message of newest.values()) {
    const reason = whyNot(message, now);
    if (reason) notAnswered[reason] = (notAnswered[reason] ?? 0) + 1;
    if (now - Date.parse(message.receivedAt) > ACK_RECENT_MS || message.replied) continue;
    // Told at once, in their own words, only when no reviewed summary is coming (no AI reply for this message).
    // Otherwise the user is told a moment later, with what Claude understood from it (see server/intake.ts).
    if (reason || !summaryComes()) void tell(message, {}, now);
    const reply = (text: string) => queueCommand({ kind: 'reply', phone: message.phone, toName: message.from, text, automatic: true, tag: 'reply' });
    const general = () => void answer(message, reply).catch((error: Error) => console.error('First reply failed:', error.message));
    // A person in one of the user's teams, or a delivery courier, is answered by that module instead (see server/inbound.ts).
    if (claimInbound(message, general, now)) {
      result.noted += 1;
      continue;
    }
    if (reason) continue;
    result.noted += 1;
    general();
  }

  pruneBotMessages(now);
  state.bot.lastSync = new Date(now).toISOString();
  // Counts only (never names or text), so a delivery that keeps nothing can be explained from the server log.
  const version = str((body as { version?: unknown }).version, 40);
  if (version) state.bot.version = version;
  // Where voice notes stand on the bot's computer (its own words, cleaned): for the log and the admin page.
  const v = (body as { voice?: { state?: unknown; detail?: unknown; wrote?: unknown; failed?: unknown } }).voice;
  const voice = v && typeof v === 'object' ? { state: str(v.state, 20) || 'unknown', detail: cleanText(v.detail, 160), wrote: Number(v.wrote) || 0, failed: Number(v.failed) || 0 } : undefined;
  if (voice) state.bot.voice = voice;
  if (voice && (voice.wrote || voice.failed || voice.state !== 'idle')) console.log(`Device bot voice notes: ${voice.state}; ${voice.wrote} written out, ${voice.failed} not${voice.detail ? `; ${voice.detail}` : ''}`);
  console.log(`Device bot${version ? ` ${version}` : ''} delivered ${list.length}: ${result.stored} new, ${result.repeats} repeats, ${result.own} own${result.orders ? `, ${result.orders} order(s)` : ''}, ${result.skipped} unusable${result.skipped ? ` (${Object.entries(reasons).map(([r, n]) => `${r}: ${n}`).join(', ')})` : ''}, ${result.noted} to answer${Object.keys(notAnswered).length ? ` (not answered: ${Object.entries(notAnswered).map(([r, n]) => `${r} ×${n}`).join('; ')})` : ''}`);
  save();
  return result;
}

/** Old delivered messages go after the days the user chose, and never more than MAX_MESSAGES are kept. */
export function pruneBotMessages(now = Date.now()): void {
  const oldest = now - config.whatsappDays * 86_400_000;
  state.inbox = state.inbox.filter((m) => m.via !== 'bot' || Date.parse(m.receivedAt) >= oldest);
  const delivered = state.inbox.filter((m) => m.via === 'bot').sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
  if (delivered.length > MAX_MESSAGES) {
    const drop = new Set(delivered.slice(0, delivered.length - MAX_MESSAGES));
    state.inbox = state.inbox.filter((m) => !drop.has(m));
  }
}

/** The user can answer this message from their own number through the bot (WhatsApp, one person, not a group). */
export const canSendByBot = (m: InboxMessage | undefined): boolean => Boolean(m && m.via === 'bot' && m.channel === 'whatsapp' && !m.group && m.phone && botConnected());

/** The latest WhatsApp the bot delivered from this number, if the user can answer it through the bot. */
export function botReplyTarget(phone: string): InboxMessage | undefined {
  const latest = state.inbox.filter((m) => m.via === 'bot' && m.channel === 'whatsapp' && m.phone === phone && !m.group).sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))[0];
  return canSendByBot(latest) ? latest : undefined;
}

// ---------- Commands ----------

/** Tells a bot that is waiting for commands that one is ready (see waitForCommands). */
const queuedSignal = new EventEmitter();
queuedSignal.setMaxListeners(20);

/**
 * Commands for the bot, waiting up to `ms` for one to be queued if there are none yet, so a reply MAAI writes
 * reaches the bot the moment it is ready instead of at the bot's next check. `onGone` registers a callback for
 * when the bot hangs up: then nothing is taken, so no command is marked sent without reaching it.
 */
export function waitForCommands(ms: number, onGone: (gone: () => void) => void): Promise<ReturnType<typeof takeCommands>> {
  const ready = takeCommands();
  if (ready.length || ms <= 0) return Promise.resolve(ready);
  return new Promise((resolve) => {
    let done = false;
    const finish = (take: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      queuedSignal.off('queued', onQueued);
      resolve(take ? takeCommands() : []);
    };
    const onQueued = () => finish(true);
    const timer = setTimeout(onQueued, ms);
    queuedSignal.on('queued', onQueued);
    onGone(() => finish(false));
  });
}

export const DEVICE_ACTIONS: readonly DeviceAction[] = ['open_url', 'open_path', 'send_file'];

/**
 * The link or file an action works on, cleaned, or a BotInputError saying what is wrong. Links are web pages
 * only (no file:, javascript: or app links, no passwords in them). A file is a name or a path: the bot itself
 * only opens or sends files inside the folders the user allowed on the device, and never runs a program.
 */
export function deviceTarget(action: DeviceAction, value: unknown): string {
  const target = str(value, 2000).replace(/\p{Cc}/gu, '');
  if (!target) throw new BotInputError(action === 'open_url' ? 'Give the link to open.' : 'Give the file or folder name.');
  if (action === 'open_url') {
    let url: URL;
    try {
      // "example.com/page" is a web page; "file:", "javascript:" and app links keep their scheme, and are refused below.
      url = new URL(/^[a-z][\w+.-]*:(?:\/\/|(?!\d))/i.test(target) ? target : `https://${target}`);
    } catch {
      throw new BotInputError('That is not a web link.');
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new BotInputError('Only web links (https://…) can be opened.');
    if (url.username || url.password) throw new BotInputError('Links with a password in them are not opened.');
    return url.href;
  }
  if (target.length > 300) throw new BotInputError('Keep the file name or path under 300 characters.');
  return target;
}

/** A picture path for a reply: a plain string, no "..", at most 400 characters, a picture extension. The bot checks the rest. */
const validAttachment = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 400 && !/\p{Cc}/u.test(value) && !value.includes('..') && /\.(jpe?g|png|webp)$/i.test(value);

/**
 * The real text of a sign-in code message, by command id: kept in memory only, never in the saved data, and forgotten
 * once the bot has it. The command itself only ever says "رمز دخول".
 */
const secretTexts = new Map<string, string>();
/** Called when the bot says a sign-in code did not go out (see server/justice/send.ts). */
let otpFailed: ((why: string) => void) | undefined;
export function watchOtpFailures(fn: (why: string) => void): void {
  otpFailed = fn;
}
/** Whether the bot is there now: it asks for work at least every half minute while it runs. */
export const botOnline = (now = Date.now()): boolean => botConnected() && now - Date.parse(state.bot.lastSeen ?? '') < 2 * 60_000;

export function queueCommand(command: Pick<BotCommand, 'kind' | 'text' | 'phone' | 'toName' | 'automatic' | 'action' | 'attachment' | 'tag'>, now = Date.now(), secretText?: string): BotCommand {
  if (!botConnected()) throw new BotInputError('The device bot is not connected. Make a device key in the admin page first.');
  if (command.attachment !== undefined && !validAttachment(command.attachment)) throw new BotInputError('The attachment must be a plain picture path (jpg, jpeg, png or webp, no "..").');
  const queued: BotCommand = { id: id(), ...command, status: 'queued', createdAt: new Date(now).toISOString() };
  if (secretText !== undefined) secretTexts.set(queued.id, secretText);
  state.bot.commands.push(queued);
  queuedSignal.emit('queued');
  const finished = state.bot.commands.filter((c) => c.status !== 'queued');
  if (finished.length > MAX_COMMANDS) {
    const drop = new Set(finished.slice(0, finished.length - MAX_COMMANDS));
    state.bot.commands = state.bot.commands.filter((c) => !drop.has(c));
  }
  save();
  return queued;
}

/** What the bot gets: each waiting command, once. A command handed over is never handed over again, so nothing is sent twice. */
type HandedOver = Pick<BotCommand, 'id' | 'kind' | 'phone' | 'toName' | 'text' | 'action' | 'attachment' | 'automatic' | 'tag'>;
export function takeCommands(now = Date.now()): HandedOver[] {
  const out: HandedOver[] = [];
  for (const c of state.bot.commands) {
    if (c.status !== 'queued') continue;
    const secret = secretTexts.get(c.id);
    secretTexts.delete(c.id);
    // A code whose text was lost in a restart, or that came too late, is not sent.
    if (now - Date.parse(c.createdAt) > (c.tag === 'otp' ? OTP_TTL_MS : c.kind === 'contact' ? CONTACT_TTL_MS : COMMAND_TTL_MS) || (c.tag === 'otp' && secret === undefined)) {
      c.status = 'expired';
      continue;
    }
    // A switch turned off after a command was queued still stops it (sign-in codes are not the messaging agent's).
    if ((c.kind === 'reply' && c.tag !== 'otp' && !agentEnabled('messaging')) || (c.kind === 'task' && !agentEnabled('device'))) {
      c.status = 'expired';
      continue;
    }
    c.status = 'sent';
    c.sentAt = new Date(now).toISOString();
    out.push({ id: c.id, kind: c.kind, phone: c.phone, toName: c.toName, text: secret ?? c.text, ...(c.action ? { action: c.action } : {}), ...(c.attachment ? { attachment: c.attachment } : {}), ...(c.automatic ? { automatic: true } : {}), ...(c.tag ? { tag: c.tag } : {}) });
  }
  if (out.length) save();
  return out;
}

export function finishCommand(commandId: string, body: unknown, now = Date.now()): BotCommand | null {
  const c = state.bot.commands.find((x) => x.id === commandId);
  if (!c) return null;
  if (c.status !== 'sent') throw new BotInputError(`This command is ${c.status}, not waiting for a result.`);
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.ok !== 'boolean') throw new BotInputError('Send {"ok": true or false, "output": "..."}.');
  c.status = b.ok ? 'done' : 'failed';
  c.finishedAt = new Date(now).toISOString();
  c.result = str(b.output, 4000) || undefined;
  // The bot's words about a sign-in code are kept without any code in them.
  if (c.tag === 'otp') c.result = c.result?.replace(/\d{4,}/g, '…');
  // Why something failed goes to the server log too (the bot's own error words: no message text is in them).
  if (!b.ok) console.log(`Device bot could not do ${c.kind}${c.action ? ` ${c.action}` : ''}${c.automatic ? ' (automatic)' : ''}: ${(c.result ?? 'no reason given').slice(0, 200)}`);
  // Whether the person saw "typing…" (or why not): only the bot can tell, and this is where it can be read from afar.
  if (b.ok && c.automatic && c.result?.startsWith('typing')) console.log(`Device bot reply sent; ${c.result.slice(0, 200)}`);
  if (!b.ok && c.tag === 'otp') otpFailed?.(c.result ?? 'no reason given');
  if (!c.automatic) audit(`Device bot ${b.ok ? 'did' : 'could not do'}: ${c.kind === 'reply' ? `the WhatsApp reply to ${c.toName ?? c.phone}` : c.text.slice(0, 80)}`, 'Device bot', b.ok ? 'done' : 'error');
  // Kept in MAAI either way; the user is told when the phone itself did not get it, so they can save it there.
  if (!b.ok && c.kind === 'contact') {
    void alertMessage(`contact:${c.id}`, (lang) => ({
      title: lang === 'ar' ? 'ما انحفظ الرقم في جوالك' : 'Not saved on your phone',
      body: lang === 'ar' ? `${c.toName}: محفوظ في معي فقط. احفظه في جوالك بنفسك.` : `${c.toName} is saved in MAAI only. Save it on your phone yourself.`,
    })).catch((error: Error) => console.error('Could not send the contact alert:', error.message));
  }
  save();
  return c;
}

/** The device bot's recent task results, newest first, for the assistant. */
export function recentResults(now = Date.now(), within = 24 * 3_600_000): BotCommand[] {
  return state.bot.commands
    .filter((c) => c.kind === 'task' && c.finishedAt && now - Date.parse(c.finishedAt) < within)
    .sort((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? ''))
    .slice(0, 5);
}

// ---------- Contacts ----------

/** Most contacts kept. */
const MAX_CONTACTS = 5000;

/** Replaces the saved contacts with what the bot sent: names and numbers only. */
export function receiveContacts(body: unknown): number {
  const list = (body as { contacts?: unknown } | null)?.contacts;
  if (!Array.isArray(list)) throw new BotInputError('Send {"contacts": [{"name": "...", "phone": "9665..."}]}.');
  if (list.length > MAX_CONTACTS) throw new BotInputError(`At most ${MAX_CONTACTS} contacts.`);
  const seen = new Set<string>();
  const contacts: { name: string; phone: string }[] = [];
  for (const raw of list) {
    const c = (raw ?? {}) as Record<string, unknown>;
    const name = str(c.name, 80).replace(/\p{Cc}|[<>]/gu, '');
    const phone = digits(c.phone);
    if (!name || phone.length < 8 || phone.length > 15 || seen.has(phone)) continue;
    seen.add(phone);
    contacts.push({ name, phone });
  }
  // Numbers saved from MAAI that the phone's list does not have yet are kept.
  state.contacts = [...contacts, ...state.contacts.filter((c) => c.added && !seen.has(c.phone))];
  save();
  console.log(`Device bot sent ${contacts.length} contacts`);
  return contacts.length;
}

/**
 * Saves the number of someone who wrote under a name the user gave: known to MAAI at once, and saved in the phone's
 * own contacts by the device bot when it is linked. Returns whether the phone will get it.
 */
export function saveContact(message: InboxMessage, rawName: unknown): { name: string; onPhone: boolean } {
  const name = cleanText(rawName, 60).replace(/[<>]/g, '').trim();
  const phone = digits(message.phone);
  if (message.channel !== 'whatsapp' || message.group || phone.length < 8 || phone.length > 15) throw new BotInputError('This message has no WhatsApp number to save.');
  if (!/\p{L}/u.test(name)) throw new BotInputError('Write the name first.');
  state.contacts = [...state.contacts.filter((c) => c.phone !== phone), { name, phone, added: true }];
  for (const m of state.inbox) if (m.phone === message.phone && m.channel === 'whatsapp' && !m.group) m.from = name;
  const onPhone = botConnected();
  if (onPhone) queueCommand({ kind: 'contact', phone, toName: name, text: `Save ${name} in the phone's contacts` });
  audit(`Saved ${name} in the contacts`, 'User', 'done');
  save();
  return { name, onPhone };
}

/** After a restart: answers, once, the recent messages that were still waiting for their answer when MAAI stopped. */
export function answerLeftoverMessages(): number {
  return answerLeftovers((phone, name, text) => queueCommand({ kind: 'reply', phone, toName: name, text, automatic: true, tag: 'reply' }));
}
