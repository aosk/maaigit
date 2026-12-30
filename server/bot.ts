import type { BotStatus, InboxMessage, UltronWord } from '../shared/types.js';
import { config } from './config.js';
import { phoneDigits } from '../shared/vcard.js';
import { RETENTION } from './retention.js';
import { audit, id, save, state } from './store.js';
import { cleanText } from './ai/untrusted.js';
import { BotInputError, digits, parse, str, VOICE_NOTE_MARK, type Incoming, type Unusable } from './bot-input.js';
import { botConnected } from './bot-key.js';
import { queueCommand } from './bot-commands.js';
import { answer, answerLeftovers, replyWaitSeconds, summaryComes, tell, whyNot } from './intake.js';
import { claimInbound } from './inbound.js';

/**
 * The user's own device bot (for example a Grok bot on their computer or phone). It connects to MAAI,
 * never the other way round: every hour it delivers the WhatsApp and email it read, and every minute or so
 * it asks for commands. It proves itself with a device key that only its hash is kept of. MAAI sends it
 * only two things: the fixed WhatsApp note (once per person per 6 hours) and what the user approved.
 */

// The key, the checks on what the bot sends and the commands have their own files; the rest of the server still imports them from here.
export { BotInputError } from './bot-input.js';
export { botConnected, createKey, keyMatches, revokeKey } from './bot-key.js';
export { botOnline, DEVICE_ACTIONS, deviceTarget, answerLaptop, finishCommand, laptopReady, queueCommand, queueLaptop, recentResults, sendingPausedUntil, takeCommands, waitForCommands, watchOtpFailures } from './bot-commands.js';

/** Most messages in one delivery. */
export const MAX_BATCH = 200;
/** Only messages this recent are answered or alerted, so reading older chats does not answer weeks of messages. */
const ACK_RECENT_MS = 30 * 60_000;
/** Connected but silent longer than this: the Inbox says the bot looks stopped. */
const STALE_MS = 2 * 3_600_000;

// ---------- Status ----------

/** Ultron on the bot's computer, as the bot says with each check-in. In memory only: after a restart it says it again. */
let ultron: { word: UltronWord; at: number } | null = null;
const ULTRON_WORDS: readonly UltronWord[] = ['none', 'off', 'starting', 'on', 'mouse'];
export function noteUltron(word: unknown, now = Date.now()): void {
  const known = ULTRON_WORDS.find((w) => w === word);
  if (known) ultron = { word: known, at: now };
}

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
    ...(connected && ultron && now - ultron.at < 2 * 60_000 ? { ultron: ultron.word } : {}),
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

/** The user's own messages are not kept; they only show which chats are already answered. Returns when the user last wrote in each. */
function markAnswered(incoming: Incoming[]): Map<string, number> {
  const answeredAt = new Map<string, number>();
  for (const m of incoming) if (m.fromMe && !m.byMaai && m.phone) answeredAt.set(m.phone, Math.max(m.at, answeredAt.get(m.phone) ?? 0));
  for (const m of state.inbox) {
    const answered = m.phone ? answeredAt.get(m.phone) : undefined;
    if (answered && Date.parse(m.receivedAt) <= answered) m.replied = true;
  }
  return answeredAt;
}

/** A delivered message as the Inbox keeps it. */
function inboxMessage(m: Incoming, answered: boolean): InboxMessage {
  return {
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
}

/**
 * The newest message from each person gets MAAI's first reply (written in the background) and an alert.
 * Counts them in the delivery, and returns why the others are not answered.
 */
function answerNewest(fresh: InboxMessage[], result: Delivery, now: number): Record<string, number> {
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
  return notAnswered;
}

/** Notes the bot's version and where voice notes stand on its computer. Returns the version, for the log. */
function noteBotState(body: unknown): string {
  const version = str((body as { version?: unknown }).version, 40);
  if (version) state.bot.version = version;
  // Where voice notes stand on the bot's computer (its own words, cleaned): for the log and the admin page.
  const v = (body as { voice?: { state?: unknown; detail?: unknown; wrote?: unknown; failed?: unknown } }).voice;
  const voice = v && typeof v === 'object' ? { state: str(v.state, 20) || 'unknown', detail: cleanText(v.detail, 160), wrote: Number(v.wrote) || 0, failed: Number(v.failed) || 0 } : undefined;
  if (voice) state.bot.voice = voice;
  if (voice && (voice.wrote || voice.failed || voice.state !== 'idle')) console.log(`Device bot voice notes: ${voice.state}; ${voice.wrote} written out, ${voice.failed} not${voice.detail ? `; ${voice.detail}` : ''}`);
  return version;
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

  const answeredAt = markAnswered(incoming);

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
    const message = inboxMessage(m, answered);
    state.inbox.push(message);
    fresh.push(message);
    result.stored += 1;
  }

  const notAnswered = answerNewest(fresh, result, now);

  pruneBotMessages(now);
  state.bot.lastSync = new Date(now).toISOString();
  const version = noteBotState(body);
  // Counts only (never names or text), so a delivery that keeps nothing can be explained from the server log.
  console.log(`Device bot${version ? ` ${version}` : ''} delivered ${list.length}: ${result.stored} new, ${result.repeats} repeats, ${result.own} own${result.orders ? `, ${result.orders} order(s)` : ''}, ${result.skipped} unusable${result.skipped ? ` (${Object.entries(reasons).map(([r, n]) => `${r}: ${n}`).join(', ')})` : ''}, ${result.noted} to answer${Object.keys(notAnswered).length ? ` (not answered: ${Object.entries(notAnswered).map(([r, n]) => `${r} ×${n}`).join('; ')})` : ''}`);
  save();
  return result;
}

/** Old delivered messages go after the days the user chose, and never more than RETENTION.botMessages are kept (the newest). */
export function pruneBotMessages(now = Date.now()): void {
  const oldest = now - config.whatsappDays * 86_400_000;
  state.inbox = state.inbox.filter((m) => m.via !== 'bot' || Date.parse(m.receivedAt) >= oldest);
  const delivered = state.inbox.filter((m) => m.via === 'bot').sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
  if (delivered.length > RETENTION.botMessages) {
    const drop = new Set(delivered.slice(0, delivered.length - RETENTION.botMessages));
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
