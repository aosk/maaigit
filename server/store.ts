import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { RETENTION } from './retention.js';
import { writePrivate } from './secure-fs.js';
import { failed, ok } from './signals.js';
import type Anthropic from '@anthropic-ai/sdk';
import { config, setPlace } from './config.js';
import { calendarConfigured, googleEvents } from './gcal.js';
import { dedupeEvents } from '../shared/schedule.js';
import type { AddressCard } from '../shared/vcard.js';
import type {
  AgentSetting,
  ApiKeyEntry,
  AppAlert,
  AuditEntry,
  BotCommand,
  CalendarEvent,
  ChatTurn,
  CourierFlag,
  JusticeState,
  StoredPlatform,
  ReplyRules,
  CourierLogEntry,
  CourierSettings,
  Duty,
  InboxMessage,
  Lang,
  NewsDigest,
  NewsRaw,
  NotifyPrefs,
  ProfileFact,
  Proposal,
  Reminder,
  ReplyMode,
  Team,
  TeamMember,
  TeamSettings,
  UsageRow,
} from '../shared/types.js';

export interface IntakeState {
  /** When this round started (a new round starts a day later). */
  since: string;
  /** What MAAI sent, oldest first. */
  sent: { text: string; at: string }[];
  /** MAAI has the details it needs and stopped asking. */
  done?: boolean;
  summary?: string;
  /** A reply the user could send themselves, written with the summary, so it is ready when they open the message. */
  draft?: string;
  /** The calendar event booked in this conversation (one per conversation). */
  booked?: string;
  /** When they asked whether it is really the user: no automatic replies to them for a day after. */
  handoverAt?: string;
}

export interface Conversation {
  id: string;
  /** What was sent to and received from Claude. Old snapshots are shrunk and the oldest exchanges dropped (see ai/chat.ts). */
  apiMessages: Anthropic.Beta.Messages.BetaMessageParam[];
  /** What the app shows. */
  turns: ChatTurn[];
  /** Approval cards whose outcome Claude has already been told, so each is announced once. */
  announced?: string[];
}

interface State {
  events: CalendarEvent[];
  reminders: Reminder[];
  inbox: InboxMessage[];
  proposals: Proposal[];
  conversations: Conversation[];
  audit: AuditEntry[];
  agents: AgentSetting[];
  drafts: number;
  usage: { inputTokens: number; outputTokens: number; requests: number };
  /** The latest headlines read from the trusted news sources (public titles and links only). */
  news: { fetchedAt?: string; items: NewsRaw[]; sources: NewsDigest['sources'] };
  /** Face ID / fingerprint keys that can sign in without the password (the public half only). */
  passkeys: { id: string; publicKey: string; counter: number; transports?: string[]; name: string; createdAt: string; lastUsedAt?: string }[];
  /** The highest day-load score reached on each day (kept 30 days), for the trend. */
  stressDays: Record<string, number>;
  /** Inbox emails the user dealt with through MAAI (a reply sent or a meeting booked), by email number. */
  handledMail: Record<string, { how: 'replied' | 'meeting'; at: string }>;
  /** The user's corrections of "needs a reply" in the inbox, by feed key; they stop counting once the sender writes again. */
  feedLabels: Record<string, { needsReply: 'yes' | 'no'; at: string }>;
  /** Claude's last answer for each kind of summary, with the data it was based on. */
  aiCache: Record<string, { fingerprint: string; at: string; value: unknown }>;
  /** Token use per day and feature (kept 90 days). */
  usageLog: UsageRow[];
  /** The day (YYYY-MM-DD) whose first request was seen: the day before it has had its spend line logged. */
  spendLoggedFor?: string;
  /** Phones and browsers that turned on notifications. */
  subscriptions: { subscription: { endpoint: string; keys: { p256dh: string; auth: string } }; lang: Lang; createdAt: string }[];
  notifyPrefs: NotifyPrefs;
  /** Keys of alerts already sent, so each goes out once. */
  sentAlerts: string[];
  /** Recent alerts, for the banner in the open app. */
  alerts: AppAlert[];
  /** When each WhatsApp number was last sent the automatic "received" note. */
  whatsappAcks: Record<string, string>;
  /** This month's WhatsApp AI limit: which alerts went out, and when the higher limit was approved. */
  waBudget?: { month: string; told: string[]; approved?: string };
  /** Sessions signed out on one device (an id, never the cookie), with when they would have expired anyway. */
  revokedSessions: Record<string, number>;
  /** Raised by Sign out: sessions signed before it no longer work (see server/auth.ts). */
  sessionEpoch: number;
  /** What MAAI knows about the user: short facts the user wrote or approved. */
  profile: { enabled: boolean; facts: ProfileFact[] };
  /** The user's device bot: a hash of its key (never the key), when it was last heard from, and what MAAI asked it to do. */
  bot: {
    keyHash?: string;
    keyHint?: string;
    device?: string;
    version?: string;
    lastSeen?: string;
    lastSync?: string;
    commands: BotCommand[];
    /** The user's own second WhatsApp number: its private messages are orders for the assistant (see server/remote.ts). */
    orderPhone?: string;
    /** Ids of orders already carried out, so a message delivered twice runs once. */
    orders?: string[];
    /** When the last orders came, for the hourly limit. */
    orderTimes?: string[];
    /** The PIN for approving cards from the order number: a salted scrypt hash, never the PIN. */
    orderPin?: { salt: string; hash: string };
    /** Wrong PINs in a row, and since when (approving from WhatsApp locks for an hour after 3). */
    pinFails?: { count: number; since: string };
    /** The short numbers given to cards made from orders ("approve 3 …"), last day only. */
    orderCards?: { no: number; id: string; at: string; appOnly?: boolean }[];
    cardNo?: number;
    /** Until when questions and orders from the order number are taken (unlocked with the PIN, for an hour). */
    orderUnlockedUntil?: string;
    /** Where voice notes stand on the bot's computer, as it last reported (its own words, cleaned). */
    voice?: { state: string; detail: string; wrote: number; failed: number };
    /** When the \"locked\" notice was last sent on WhatsApp, so a run of messages gets it once. */
    orderLockNoticeAt?: string;
  };
  /** The teams the user follows up with, who is in them, what they owe, and how MAAI reminds them (see server/teams.ts). */
  teams: Team[];
  teamMembers: TeamMember[];
  duties: Duty[];
  teamSettings: TeamSettings;
  /** How MAAI answers delivery couriers (see server/courier.ts), and what it did. */
  courier: CourierSettings;
  courierLog: CourierLogEntry[];
  /** By phone number: what each courier was last sent (kept a day), so a restart does not reset the limits. */
  courierFlags: Record<string, CourierFlag>;
  /** By phone number: how many pictures and PDFs were read from them today (the daily limits). */
  mediaUse: Record<string, { day: string; image: number; pdf: number }>;
  /** Names and numbers from the user's phone (saved contacts, as WhatsApp on the device sees them). */
  /** `added`: saved from MAAI and not seen in the phone's own list yet, so that list does not drop it. */
  contacts: { name: string; phone: string; added?: boolean }[];
  /** Contacts the user imported from a contacts file (iCloud, Google…): names, numbers, emails, companies. */
  addressBook: { cards: AddressCard[]; importedAt?: string };
  /** Minutes MAAI stays open on a Face ID device without being used, as the user chose (else MAAI_LOCK_MINUTES). */
  lockMinutes?: number;
  /** Where the user is (chosen in Settings), for prayer times and the clock. Absent: the server's own setting. */
  location?: import('./config.js').Place;
  /** How MAAI answers new WhatsApp messages by itself (see server/intake.ts). */
  replyMode: ReplyMode;
  /** How many seconds of quiet MAAI waits after someone's message before answering, so a run of messages gets one answer (0 = answer each at once). */
  replyWaitSeconds?: number;
  /** Per number: MAAI's own first replies to that person in the last day, and what it found out. */
  intake: Record<string, IntakeState>;
  /** How the automatic replies treat people (see ReplyRules). */
  replyRules: ReplyRules;
  /** Who may enter the justice platform at /justice/, and how (see server/justice/). */
  justice: JusticeState;
  /** The platforms the user added to follow in «منصاتي» (see server/platforms.ts). */
  platforms: StoredPlatform[];
  /** Reminders to renew API keys: names and expiry dates only, never a key (see server/keys.ts). */
  keys?: ApiKeyEntry[];
}

export const DEFAULT_PREFS: NotifyPrefs = { reminders: true, leave: true, events: false, eventMinutes: 10, prayers: false, prayerMinutes: 10, briefing: false, briefingTime: '07:00', messages: true, health: true, signIn: true };

const DATA_FILE = process.env.MAAI_DATA_FILE ?? path.join(config.dataDir, 'store.json');

export const id = () => randomUUID().slice(0, 8);

function at(dayOffset: number, hour: number, minute: number): string {
  const d = new Date();
  d.setDate(d.getDate() + dayOffset);
  d.setHours(hour, minute, 0, 0);
  return d.toISOString();
}

/** A believable first day, so every screen has something on it. */
function seed(): State {
  return {
    events: [
      { id: id(), title: 'Team stand-up', start: at(0, 9, 0), minutes: 15, place: 'Microsoft Teams' , demo: true },
      { id: id(), title: 'Call with Sara', start: at(0, 11, 30), minutes: 30, place: 'Phone', bookedByMaai: true , demo: true },
      { id: id(), title: 'Dentist appointment', start: at(0, 16, 0), minutes: 45, place: 'Clinic', travelMinutes: 18 , demo: true },
      { id: id(), title: 'Q4 report review', start: at(1, 10, 0), minutes: 60, place: 'Office' , demo: true },
    ],
    reminders: [
      { id: id(), title: 'Pay the electricity bill', when: 'Today, 20:00', at: at(0, 20, 0), repeat: 'once', done: false },
      { id: id(), title: 'Call my mother', when: 'Every day, 15 min after Maghrib', prayer: 'maghrib', offsetMinutes: 15, repeat: 'daily', done: false },
    ],
    inbox: [
      {
        id: id(),
        from: 'Ahmed',
        channel: 'whatsapp',
        text: 'Are we still on for 4pm? I can come to your office instead if easier.',
        receivedAt: at(0, 8, 12),
        replied: false,
      },
      {
        id: id(),
        from: 'Noura (HR)',
        email: 'noura.hr@example.com',
        channel: 'email',
        text: 'Please confirm your attendance for the training session next Sunday at 10am.',
        receivedAt: at(0, 7, 40),
        replied: false,
      },
    ],
    proposals: [],
    conversations: [],
    audit: [],
    agents: [
      { id: 'assistant', name: 'Assistant', needsApprovalFor: '—', enabled: true },
      { id: 'booking', name: 'Booking', needsApprovalFor: 'Every booking and invite', enabled: true },
      { id: 'reminders', name: 'Reminders', needsApprovalFor: 'Every new reminder', enabled: true },
      { id: 'messaging', name: 'Messaging', needsApprovalFor: 'Every message and email (you tap Send)', enabled: true },
      { id: 'planner', name: 'Day planner', needsApprovalFor: 'Adding suggested blocks', enabled: true },
      { id: 'device', name: 'Device bot', needsApprovalFor: 'Every task sent to your device', enabled: true },
    ],
    drafts: 0,
    usage: { inputTokens: 0, outputTokens: 0, requests: 0 },
    usageLog: [],
    aiCache: {},
    handledMail: {},
    feedLabels: {},
    stressDays: {},
    passkeys: [],
    news: { items: [], sources: [] },
    subscriptions: [],
    notifyPrefs: { ...DEFAULT_PREFS },
    sentAlerts: [],
    alerts: [],
    whatsappAcks: {},
    profile: { enabled: true, facts: [] },
    bot: { commands: [] },
    replyMode: 'smart',
    intake: {},
    replyRules: { knowContacts: true, shareBusy: true, answerNew: true, booking: 'hours', quiet: [] },
    teams: [],
    teamMembers: [],
    duties: [],
    teamSettings: { enabled: true, fromHour: 8, toHour: 21, hoursBetween: 4 },
    courier: { enabled: false, shortAddress: '', fullDetails: '', doorPhotoPath: '' },
    courierLog: [],
    courierFlags: {},
    mediaUse: {},
    contacts: [],
    addressBook: { cards: [] },
    sessionEpoch: 0,
    revokedSessions: {},
    justice: { open: false, sessionHours: 24, people: [], log: [], revoked: {}, ask: { perDay: 30, monthlyUsd: 10, otherDailyUsd: 10, used: {} } },
    platforms: [],
  };
}

/** The first-run sample events, so copies saved before they were marked can still be recognised. */
const SAMPLE_EVENTS = new Set(['Team stand-up|Microsoft Teams', 'Call with Sara|Phone', 'Dentist appointment|Clinic', 'Q4 report review|Office']);

const DAMAGED_KEEP_MS = 30 * 86_400_000;

/**
 * At start-up: the copies kept beside the store (the last good one, and damaged ones) are owner-only like the store,
 * and damaged copies older than 30 days are deleted (each holds a full copy of the data, so they should not pile up).
 */
export function tidyCopies(file = DATA_FILE, now = Date.now()): void {
  const dir = path.dirname(file);
  const base = path.basename(file);
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return; // no folder yet: nothing to tidy
  }
  for (const name of names) {
    const isDamaged = name.startsWith(`${base}.damaged-`);
    if (!isDamaged && name !== `${base}.bak`) continue;
    const full = path.join(dir, name);
    try {
      if (isDamaged && now - fs.statSync(full).mtimeMs > DAMAGED_KEEP_MS) fs.rmSync(full, { force: true });
      else fs.chmodSync(full, 0o600);
    } catch {
      /* a copy that cannot be changed is left as it is; starting matters more */
    }
  }
}

/** The saved data, null on a first run, and null (with the unreadable file kept aside) if it is damaged. */
function readSaved(): Partial<State> | null {
  tidyCopies();
  let text: string;
  try {
    text = fs.readFileSync(DATA_FILE, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; // nothing saved yet
    // Any other failure (permissions, a failing disk) must not look like a first run: the next save would overwrite the real data.
    throw new Error(`The saved data at ${DATA_FILE} could not be opened (${(error as Error).message}). MAAI is stopping rather than replace it.`, { cause: error });
  }
  const backup = `${DATA_FILE}.bak`;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    // The file read well: keep a copy as it stood at this start, in case a later one cannot be read.
    try {
      writePrivate(backup, text);
    } catch {
      /* the copy is a precaution: a full disk must not stop MAAI from starting */
    }
    return parsed;
  } catch (error) {
    // Starting fresh would overwrite the damaged file on the next save, so keep a copy first.
    const kept = `${DATA_FILE}.damaged-${Date.now()}`;
    writePrivate(kept, text);
    // Better the data as it stood at the last good start than none: passkeys, chats and reminders survive.
    try {
      const older: unknown = JSON.parse(fs.readFileSync(backup, 'utf8'));
      if (older !== null && typeof older === 'object' && !Array.isArray(older)) {
        console.error(`\n  The saved data could not be read (${(error as Error).message}). A copy was kept at ${kept}; starting from the last good copy (${backup}).\n`);
        return older;
      }
    } catch {
      /* no usable copy either */
    }
    console.error(`\n  The saved data could not be read (${(error as Error).message}). A copy was kept at ${kept}; starting with fresh data.\n`);
    return null;
  }
}

/** Top-level fields that must be arrays; a saved store that drifted one to another shape would crash the load. */
const ARRAY_FIELDS = ['events', 'reminders', 'inbox', 'proposals', 'conversations', 'audit', 'agents', 'usageLog', 'passkeys', 'subscriptions', 'sentAlerts', 'alerts', 'platforms'] as const;

function load(): State {
  const saved = { ...seed(), ...readSaved() };
  // A store that still parses as an object but whose fields drifted to the wrong shape (an old file, a hand-edit, a
  // partial corruption) must not crash start-up: a null `events` here would throw before readSaved()'s quarantine can
  // help, failing every restart. Coerce each collection back to an array; the seed defaults cover what is missing.
  for (const key of ARRAY_FIELDS) if (!Array.isArray(saved[key])) (saved as Record<string, unknown>)[key] = [];
  for (const e of saved.events) if (SAMPLE_EVENTS.has(`${e.title}|${e.place}`)) e.demo = true;
  // Settings added after the file was saved get their defaults.
  saved.notifyPrefs = { ...DEFAULT_PREFS, ...saved.notifyPrefs };
  saved.sessionEpoch = Number.isInteger(saved.sessionEpoch) && saved.sessionEpoch > 0 ? saved.sessionEpoch : 0;
  saved.profile = { enabled: saved.profile?.enabled !== false, facts: saved.profile?.facts ?? [] };
  saved.bot = { ...saved.bot, commands: saved.bot?.commands ?? [] };
  saved.replyMode = saved.replyMode === 'fixed' || saved.replyMode === 'off' ? saved.replyMode : 'smart';
  if (saved.replyWaitSeconds !== undefined && ![0, 30, 45, 60].includes(saved.replyWaitSeconds)) delete saved.replyWaitSeconds;
  saved.intake = saved.intake ?? {};
  // No longer kept: MAAI now answers every new message, even in a conversation the user is writing in.
  delete (saved as { youWrote?: unknown }).youWrote;
  saved.contacts = saved.contacts ?? [];
  saved.teams = Array.isArray(saved.teams) ? saved.teams : [];
  saved.teamMembers = Array.isArray(saved.teamMembers) ? saved.teamMembers : [];
  saved.duties = Array.isArray(saved.duties) ? saved.duties : [];
  saved.replyRules = {
    knowContacts: saved.replyRules?.knowContacts !== false,
    shareBusy: saved.replyRules?.shareBusy !== false,
    answerNew: saved.replyRules?.answerNew !== false,
    booking: ['ask', 'hours', 'any'].includes(saved.replyRules?.booking) ? saved.replyRules.booking : 'hours',
    quiet: Array.isArray(saved.replyRules?.quiet) ? saved.replyRules.quiet.filter((x: unknown): x is string => typeof x === 'string' && /^\d{8,15}$/.test(x)).slice(0, 200) : [],
  };
  saved.teamSettings = { enabled: saved.teamSettings?.enabled !== false, alertPhone: saved.teamSettings?.alertPhone, fromHour: saved.teamSettings?.fromHour ?? 8, toHour: saved.teamSettings?.toHour ?? 21, hoursBetween: saved.teamSettings?.hoursBetween ?? 4 };
  saved.courier = { enabled: saved.courier?.enabled === true, shortAddress: saved.courier?.shortAddress ?? '', fullDetails: saved.courier?.fullDetails ?? '', doorPhotoPath: saved.courier?.doorPhotoPath ?? '' };
  saved.courierLog = Array.isArray(saved.courierLog) ? saved.courierLog.slice(-RETENTION.courierLog) : [];
  saved.mediaUse = saved.mediaUse && typeof saved.mediaUse === 'object' && !Array.isArray(saved.mediaUse) ? saved.mediaUse : {};
  saved.courierFlags = saved.courierFlags && typeof saved.courierFlags === 'object' && !Array.isArray(saved.courierFlags) ? saved.courierFlags : {};
  saved.revokedSessions = saved.revokedSessions ?? {};
  const justice = seed().justice;
  saved.justice = { ...justice, ...saved.justice, ask: { ...justice.ask, ...saved.justice?.ask } };
  saved.addressBook = { cards: saved.addressBook?.cards ?? [], importedAt: saved.addressBook?.importedAt };
  // Agents added after the file was saved appear in the admin list, switched on.
  for (const agent of seed().agents) if (!saved.agents.some((a) => a.id === agent.id)) saved.agents.push(agent);
  return saved;
}

export const state: State = load();
if (state.location) setPlace(state.location);

let saveTimer: NodeJS.Timeout | undefined;
/** Writes at most twice a second; a restart picks up where it left off. */
export function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(flushSave, 500);
}

/** Keeps the saved file from growing for ever: old finished cards and old chat turns are let go (how many stay: see retention.ts). */
function tidy() {
  const finished = state.proposals.filter((p) => p.status !== 'pending');
  if (finished.length > RETENTION.finishedProposals) {
    const drop = new Set(finished.slice(0, finished.length - RETENTION.finishedProposals));
    state.proposals = state.proposals.filter((p) => !drop.has(p));
  }
  for (const c of state.conversations) if (c.turns.length > RETENTION.chatTurns) c.turns = c.turns.slice(-RETENTION.chatTurns);
}

/** What this process last wrote to the data file: a hash of the text (not the text, which can be large), and how the file looked just after. */
let written: { hash: string; mark: string } | undefined;

/** The data file's size and time of last change; empty when it is not there or cannot be looked at. */
function fileMark(): string {
  try {
    const found = fs.statSync(DATA_FILE);
    return `${found.size}:${found.mtimeMs}`;
  } catch {
    return '';
  }
}

/**
 * Writes any change not yet written, now (used when the server is told to stop). A failed write is tried again, not fatal.
 * When the text is the very one this process last wrote, and the file is still as that write left it, the disk is left alone:
 * a save that changed nothing costs no write. The first save after a start always writes.
 */
export function flushSave() {
  if (!saveTimer) return;
  clearTimeout(saveTimer);
  saveTimer = undefined;
  try {
    tidy();
    const text = JSON.stringify(state, null, 2);
    const hash = createHash('sha256').update(text).digest('hex');
    // A file removed or changed from outside no longer has the mark, and is written again as before.
    const unchanged = written !== undefined && written.hash === hash && written.mark !== '' && written.mark === fileMark();
    if (!unchanged) {
      writePrivate(DATA_FILE, text);
      written = { hash, mark: fileMark() };
    }
    // Reported either way: the data is on disk, and the health check shows when that was last so.
    ok('storage');
  } catch (error) {
    // Nothing counts as written after a failure: the next try writes, whatever the text is by then.
    written = undefined;
    failed('storage', error);
    // A full disk or a brief I/O error must not take the server down or lose what is in memory: log it and try again soon.
    console.error(`MAAI could not save its data (${(error as Error).message}). Trying again in 30 seconds.`);
    saveTimer = setTimeout(flushSave, 30_000);
    saveTimer.unref();
  }
}

export function audit(event: string, who: string, outcome: AuditEntry['outcome']) {
  state.audit.unshift({ id: id(), at: new Date().toISOString(), event, who, outcome });
  state.audit.length = Math.min(state.audit.length, RETENTION.audit);
  save();
}

export function agentEnabled(agentId: AgentSetting['id']): boolean {
  return state.agents.find((a) => a.id === agentId)?.enabled ?? true;
}

/** MAAI's own events plus those read from your calendars, in time order, each meeting once. */
export function allEvents(): CalendarEvent[] {
  // The sample events only fill an empty app; a real calendar replaces them.
  const own = state.events.filter((e) => !(e.demo && calendarConfigured));
  return dedupeEvents([...own, ...googleEvents()]).events.sort((a, b) => a.start.localeCompare(b.start));
}
