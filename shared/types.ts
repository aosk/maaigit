/** Data shared by the server and the app. Times are ISO 8601 strings. */

export type Lang = 'en' | 'ar';
export type PrayerName = 'fajr' | 'dhuhr' | 'asr' | 'maghrib' | 'isha';

export interface CalendarEvent {
  id: string;
  title: string;
  start: string;
  minutes: number;
  /** Where or how it happens: "Microsoft Teams", "Clinic, Olaya St". */
  place?: string;
  /** Minutes of travel before it starts; drives the "leave by" hint. */
  travelMinutes?: number;
  /** Where it comes from: MAAI's own calendar, or read from Google Calendar. */
  source?: 'maai' | 'google';
  /** An all-day event (no set time). */
  allDay?: boolean;
  /** Sample data from the first run; hidden once a real calendar is connected. */
  demo?: boolean;
  /** Which calendar it was read from, such as "Google Calendar" or "iPhone (iCloud)". */
  calendar?: string;
  /** The event's own notes (plain text). */
  description?: string;
  /** A link to join it (Google Meet, Zoom, Teams…), when it has one. */
  meetingUrl?: string;
  /** Set once the event has been added to Google Calendar. */
  googleId?: string;
  /** Why adding it to Google Calendar failed, if it did. */
  googleError?: string;
  /** Set when MAAI booked it on the user's behalf. */
  bookedByMaai?: boolean;
}

export interface Reminder {
  id: string;
  title: string;
  /** Human wording kept as said, e.g. "15 min after Maghrib". */
  when: string;
  /** Resolved time, when MAAI could work one out. For daily/weekly, the time of day (and weekday) repeats. */
  at?: string;
  /** Tied to a prayer instead of a clock time: fires `offsetMinutes` after it (negative = before). */
  prayer?: PrayerName;
  offsetMinutes?: number;
  repeat: 'once' | 'daily' | 'weekly';
  done: boolean;
}

export interface InboxMessage {
  id: string;
  from: string;
  /** Email address, for replying by email. */
  email?: string;
  /** Phone number in international format, digits only, for the WhatsApp hand-off. */
  phone?: string;
  channel: 'whatsapp' | 'email' | 'sms';
  text: string;
  receivedAt: string;
  replied: boolean;
  /** Where it came from: the WhatsApp Business number (Twilio) or the user's own device bot. Unset when pasted in by hand. */
  via?: 'twilio' | 'bot';
  /** What came with it (from the device bot). A voice note written out by the bot has its words as the text. */
  attachment?: 'image' | 'pdf' | 'voice' | 'other';
  /** Written in a group chat (from the device bot): never answered automatically. */
  group?: boolean;
  /** The email subject, for email the device bot collected. */
  subject?: string;
  /** The provider's id for the message, so a message delivered twice is kept once. */
  externalId?: string;
}

export type Tone = 'short' | 'friendly' | 'formal' | 'arabic';

/** A time a reply agrees to: the same card sends the reply and puts it in the calendar. */
export interface CardMeeting {
  title: string;
  start: string;
  minutes: number;
  /** What is already on the calendar then. */
  clash?: string;
  /** It falls in a prayer time. */
  prayer?: boolean;
  added?: boolean;
  /** Whether it also reached Google Calendar. */
  google?: 'added' | 'failed';
  googleError?: string;
}

/** Something MAAI wants to do. Nothing happens until the user approves it. */
export type Proposal =
  | {
      id: string;
      kind: 'meeting';
      status: ProposalStatus;
      title: string;
      attendee: string;
      attendeeEmail?: string;
      minutes: number;
      options: { start: string; note?: string }[];
      chosen?: string;
      /** Whether the booked meeting also reached Google Calendar. */
      google?: 'added' | 'failed';
      googleError?: string;
      /** The inbox email this meeting came from, so it can be marked as handled once booked. */
      emailUid?: number;
    }
  | {
      id: string;
      kind: 'reminder';
      status: ProposalStatus;
      title: string;
      when: string;
      at?: string;
      prayer?: PrayerName;
      offsetMinutes?: number;
      repeat: Reminder['repeat'];
    }
  | {
      id: string;
      kind: 'email';
      status: ProposalStatus;
      title: string;
      to: string;
      toName?: string;
      subject: string;
      body: string;
      /** The inbox email this answers, so it can be marked as handled once sent. */
      replyToUid?: number;
      /** The sender asked for answers at this other address (Reply-To): the card is addressed there, and says so. */
      replyElsewhere?: string;
      meeting?: CardMeeting;
    }
  | {
      id: string;
      kind: 'whatsapp';
      status: ProposalStatus;
      title: string;
      /** Who the reply is to. */
      toName: string;
      /** Their number, digits only. */
      phone: string;
      /** Nobody with this number wrote lately and it is not in the contacts: the card warns before sending. */
      newNumber?: boolean;
      body: string;
      /** MAAI can send it itself: the number is connected and they wrote within the last 24 hours. */
      canSend: boolean;
      meeting?: CardMeeting;
      /** Made from a time this person suggested on WhatsApp: shown in their conversation in the Inbox. */
      asked?: boolean;
    }
  | {
      id: string;
      kind: 'asana';
      status: ProposalStatus;
      title: string;
      taskGid: string;
      taskName: string;
      taskUrl?: string;
      /** A comment to post on the task (empty for none). */
      comment: string;
      /** Mark the task done. */
      complete: boolean;
      /** A new due date, YYYY-MM-DD (empty for none). */
      dueOn: string;
    }
  | {
      id: string;
      kind: 'asana_new';
      status: ProposalStatus;
      /** The new task's name. */
      title: string;
      notes: string;
      /** YYYY-MM-DD, or empty for no date. */
      dueOn: string;
      /** The project to put it in, or empty for just the user's own tasks. */
      projectGid: string;
      taskUrl?: string;
    }
  | {
      id: string;
      kind: 'device';
      status: ProposalStatus;
      /** A short name for the task. */
      title: string;
      /** The exact instruction the device bot gets (editable on the card); for an action, its link or file. */
      task: string;
      /** Something the bot does itself on the device instead of asking Grok. */
      action?: DeviceAction;
      /** The queued command, once approved, so its result can be shown. */
      commandId?: string;
    }
  | {
      id: string;
      kind: 'remember';
      status: ProposalStatus;
      /** The fact to keep about the user, in one short sentence (editable on the card). */
      title: string;
      category: ProfileCategory;
    };

/** What a fact in the user's profile is about. */
export type ProfileCategory = 'preference' | 'person' | 'routine' | 'work' | 'other';

/** One thing MAAI knows about the user. Every fact is visible, editable and deletable in Settings. */
export interface ProfileFact {
  id: string;
  text: string;
  category: ProfileCategory;
  /** Typed by the user, or proposed by MAAI and approved. */
  source: 'user' | 'assistant';
  createdAt: string;
  updatedAt: string;
  /** Always given to MAAI, whatever the question. */
  pinned?: boolean;
  /** How many answers it has helped with. */
  uses: number;
  lastUsedAt?: string;
}

export interface ProfileInfo {
  enabled: boolean;
  facts: ProfileFact[];
  limits: { maxFacts: number; maxLength: number };
}

type ProposalStatus = 'pending' | 'approved' | 'cancelled';

export interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
  proposalIds?: string[];
  /** Files shown with this message (names only: their contents are never kept). */
  attachments?: { name: string; kind: 'image' | 'pdf' }[];
}

/** What POST /api/uploads answers: an id to attach to the next chat message. */
export interface UploadInfo {
  id: string;
  name: string;
  kind: 'image' | 'pdf';
  bytes: number;
}

/** Live progress while MAAI works: its thinking, each step ("read_email", then "read_email:done"), the reply as it is written. */
export type ChatEvent =
  | { type: 'thinking'; text: string }
  | { type: 'step'; tool: string; detail?: string }
  | { type: 'text'; text: string };

/** What POST /api/chat/stream sends: progress events, then exactly one done or error. */
export type StreamEvent = ChatEvent | { type: 'done'; reply: string; proposals: Proposal[] } | { type: 'error'; error: string };

/** GET /api/today */
export interface TodayData {
  events: CalendarEvent[];
  reminders: Reminder[];
  prayers: { name: PrayerName; time: string }[];
  nextPrayer: { name: PrayerName; time: string };
  /** When everything (calendars, Asana, mail) was last refreshed from its source. */
  syncedAt?: string;
}

export interface AuditEntry {
  id: string;
  at: string;
  event: string;
  who: string;
  outcome: 'done' | 'approved' | 'cancelled' | 'blocked' | 'error';
}

export interface AgentSetting {
  id: 'assistant' | 'booking' | 'reminders' | 'messaging' | 'planner' | 'device';
  name: string;
  needsApprovalFor: string;
  enabled: boolean;
}

export interface Briefing {
  /** Which briefing this is: morning, noon or night. */
  period: 'morning' | 'noon' | 'night';
  text: string;
  source: 'claude' | 'demo';
}

/** The numbers behind the briefing card: what is next and what is waiting, counted fresh with no AI call. */
export interface BriefingFacts {
  /** The next event that has not started, with when to leave if it has travel time. */
  next?: { id: string; title: string; start: string; place?: string; leaveAt?: string };
  events: { left: number; total: number };
  tasks: { overdue: number; dueToday: number };
  reminders: { open: number };
  email: { unread: number; toDecide: number; toReply: number };
  whatsapp: { waiting: number };
  /** How loaded the day is, worked out from everything above. */
  stress: Stress;
}

export type StressFactor = 'schedule' | 'tasks' | 'email' | 'whatsapp' | 'reminders' | 'time' | 'stocks';
export type StressLevel = 'calm' | 'steady' | 'busy' | 'heavy';

/** The day's load as a score out of 100, with what it is made of. Every point has a visible cause. */
export interface Stress {
  score: number;
  level: StressLevel;
  /** Each part: what was counted, the points it adds, and the most it can add. */
  factors: { key: StressFactor; count: number; points: number; max: number }[];
  /** The parts that add the most, biggest first (empty on a calm day). */
  drivers: StressFactor[];
  /** The highest score of each of the last 7 days, oldest first (today last). */
  week: { day: string; score: number }[];
}

/** What the sources are read for (stored). */
export type NewsFeed = 'tech' | 'saudi';
/** The tabs of the news screen: AI models is drawn from the technology stories. */
export type NewsSection = NewsFeed | 'models';

/** One story in the news section: a headline from a trusted source, with a short summary written by MAAI. */
export interface NewsItem {
  id: string;
  title: string;
  /** One sentence in the app's language (empty if MAAI could not write one). */
  summary: string;
  source: string;
  url: string;
  publishedAt: string;
  /** Other trusted sources that reported the same story. */
  alsoBy: string[];
  /** AI models tab only: one short line comparing it with its rivals or the version before (empty when the story does not say). */
  compare?: string;
}

/** A headline as read from a feed, before MAAI ranks it. */
export interface NewsRaw {
  id: string;
  section: NewsFeed;
  source: string;
  title: string;
  /** A short plain-text excerpt from the feed. */
  snippet: string;
  url: string;
  publishedAt: string;
}

export interface NewsDigest {
  /** When the sources were last read. */
  fetchedAt?: string;
  source: 'claude' | 'ranked';
  sections: Record<NewsSection, NewsItem[]>;
  /** The day's news in a few short lines (empty when MAAI could not write them). */
  brief: string[];
  /** Each trusted source and whether it could be read last time, so a broken one is easy to see. */
  sources: { name: string; section: NewsFeed; ok: boolean; items: number; error?: string }[];
  /** Hours between automatic updates. */
  everyHours: number;
}

/** What the monitoring page gets: the other site's own answer as it is, or why there is none. */
export type MonitorResult = { ok: true; data: unknown; fetchedAt: string } | { ok: false; why: 'no-key' | 'refused' | 'unreachable' | 'not-json' | 'too-big'; status?: number };

export interface StatusInfo {
  aiConfigured: boolean;
  /** Grok as Claude's stand-in: whether its key is set, and whether it is answering now (and why Claude is not). */
  standIn?: { configured: boolean; active: boolean; why?: string; model?: string };
  /** The key for the monitoring page of the user's other site is set on the server. */
  monitor?: boolean;
  /** Gmail connected for sending, and from which address. */
  mail?: { configured: boolean; from: string; inbox?: boolean };
  /** Google Calendar, read through its private iCal address. */
  calendar?: CalendarStatus;
  /** Asana, read through a personal access token. */
  asana?: AsanaStatus;
  /** The news section: when it was last updated, and how many trusted sources are working. */
  news?: { updatedAt?: string; sourcesOk: number; sources: number };
  /** WhatsApp Business number, read and answered through Twilio. */
  whatsapp?: WhatsAppStatus;
  /** The user's own device bot (WhatsApp and email from their device, and tasks run there). */
  bot?: BotStatus;
  /** What is said to the assistant in the app can be written out by the device bot right now (see server/stt.ts). */
  voiceIn?: boolean;
  /** How this device signed in: not at all on the computer itself, a PIN at home, a password online. */
  auth?: 'none' | 'pin' | 'password';
  /** Online only: whether saved data is on a disk that survives updates (if not, every update erases it). */
  storage?: { persistent: boolean; dir: string };
  /** StockSmart: the trading desk and the SNB desktop bot. */
  trading?: import('./trading.js').TradingSummary;
  /** Minutes a Face ID device stays open without being used. */
  lockMinutes?: number;
  model: string;
  /** Where prayer times and the clock are worked out for. `name` is what the user chose in Settings (empty: the server's own setting). */
  location: { latitude: number; longitude: number; timezone: string; name?: string };
}

/** What a Claude request was for, so token use can be split by feature. */
export type UsagePurpose =
  | 'chat'
  /** The cheap first pass that picks which chat tools to offer this turn (see server/ai/route.ts). */
  | 'chat-route'
  | 'briefing'
  | 'email-digest'
  | 'email-draft'
  | 'whatsapp'
  | 'team-replies'
  | 'courier'
  /** A platform visitor's question to «مستشار المرفق العدلي» (see server/justice/ask.ts). */
  | 'justice-ask'
  | 'voice-fix'
  | 'news'
  /** Before the trading agents were counted one by one (kept for older rows). */
  | 'trading'
  | 'trading-news'
  | 'trading-decision'
  | 'trading-calendar'
  | 'trading-holders'
  | 'trading-review'
  | 'trading-shariah'
  | 'trading-ask'
  | 'trading-lessons'
  | 'trading-fundamentals'
  | 'trading-challenge'
  /** The cheaper model asked the same as the decision agent on a paper desk, to compare (never acted on). */
  | 'trading-shadow';

/** The trading desk a request was made for. */
export type UsageDesk = 'sa' | 'us' | 'crypto';

/** One day's Claude use for one feature. `input` excludes tokens read from the cache, which are in `cached`. */
export interface UsageRow {
  /** YYYY-MM-DD in the app's time zone. */
  day: string;
  purpose: UsagePurpose;
  /** Trading agents only: which desk (Saudi, US, crypto) the request was for. */
  desk?: UsageDesk;
  input: number;
  cached: number;
  output: number;
  requests: number;
  /** Times the saved answer was reused because nothing had changed (no tokens spent). */
  hits?: number;
  /** Estimated cost in US dollars (tokens and web searches), and how many web searches were run. */
  cost?: number;
  searches?: number;
}

/** What Anthropic reports about a rate limit, from the headers of the latest answer. */
export interface RateLimitInfo {
  limit?: number;
  remaining?: number;
  /** When the window resets (ISO). */
  resetAt?: string;
}

/** The Anthropic account's own numbers for the key MAAI uses, read from Anthropic's cloud. */
export interface CloudUsage {
  fetchedAt: string;
  /** The key MAAI uses, never in full: how it ends, and what Anthropic calls it if it could be matched. */
  key: { hint: string; matched: boolean; name?: string; id?: string; status?: string; scope?: string };
  /** Latest rate limits Anthropic reported (from the last request MAAI made). */
  limits?: { updatedAt: string; requests?: RateLimitInfo; tokens?: RateLimitInfo; inputTokens?: RateLimitInfo; outputTokens?: RateLimitInfo };
  /** Whether the Admin API could be read (usage and cost). */
  reports: 'ok' | 'needs-admin-key' | 'error';
  /** Tokens per day for the last 30 days, for this key when it could be matched, otherwise the whole organization. */
  days: { day: string; uncachedInput: number; cacheRead: number; cacheWrite: number; output: number }[];
  scope: 'key' | 'organization';
  /** Cost in US dollars for the whole organization (Anthropic does not split cost by key). */
  cost?: { last30: number; today: number; days: { day: string; usd: number }[] };
  message?: string;
}

/** The services MAAI knows keys for (where to renew them, and whose expiry emails to trust). */
export type KeyService = 'anthropic' | 'xai' | 'render' | 'openai' | 'groq' | 'google' | 'asana' | 'twilio' | 'github' | 'other';

/** A reminder to renew an API key: its name and expiry, never the key itself. */
export interface ApiKeyEntry {
  id: string;
  name: string;
  service: KeyService;
  /** Where it is used: the environment variable on Render (e.g. ANTHROPIC_API_KEY). */
  envVar?: string;
  /** The day it expires (YYYY-MM-DD); none when it does not expire or is not known. */
  expiresOn?: string;
  note?: string;
  /** Added by the user, found in an expiry email, or detected from MAAI's own settings. */
  source: 'user' | 'email' | 'detected';
  /** The email it was found in, by number. */
  emailUid?: number;
  addedAt: string;
  renewedAt?: string;
}

/** A key as the admin portal shows it. */
export interface ApiKeyView extends ApiKeyEntry {
  daysLeft?: number;
  /** Green beyond 14 days, amber within 14, red within 3 or expired; none without a date. */
  level: 'low' | 'medium' | 'high' | 'none';
  /** Its environment variable is set on this server. */
  inUse: boolean;
  renewUrl?: string;
}

/** How heavy a use is: green, amber or red in the admin portal. */
export type UsageLevel = 'low' | 'medium' | 'high';

/** One measure of use against its limit. */
export interface Gauge {
  used: number;
  limit?: number;
  /** Used as a share of the limit (for CPU and memory, the peak of the period). */
  pct?: number;
  level?: UsageLevel;
  unit: string;
  /** Recent values, oldest first, for a small chart. */
  series?: number[];
}

/** One service in the Render workspace and what it costs a month (estimated from Render's prices). */
export interface RenderService {
  id: string;
  name: string;
  type: string;
  plan: string;
  suspended: boolean;
  diskGB?: number;
  computeUsd: number;
  diskUsd: number;
  monthlyUsd: number;
  url?: string;
  dashboardUrl?: string;
  /** This is the service MAAI runs on. */
  self: boolean;
  note?: string;
}

/** Render, where MAAI runs: this machine now, and (with RENDER_API_KEY) the workspace's services, cost and traffic. */
export interface RenderUsage {
  checkedAt: string;
  local: { memory: Gauge; cpu: Gauge; disk?: Gauge; uptimeSec: number; node: string };
  reports: 'ok' | 'needs-key' | 'error';
  message?: string;
  services?: RenderService[];
  monthly?: { usd: number; level: UsageLevel; running: number; suspended: number; free: number; idleUsd: number };
  self?: {
    cpu?: Gauge;
    memory?: Gauge;
    bandwidth?: { last30MB: number; projectedMonthMB: number; includedMB: number; level: UsageLevel; series: number[] };
    requests?: { total24h: number; errors24h: number; errorRate: number; level: UsageLevel; series: number[] };
  };
}

/** The monthly limit on what the AI costs for WhatsApp (estimated dollars). */
export interface WhatsAppBudget {
  /** YYYY-MM. */
  month: string;
  spent: number;
  /** Told at `first` and `second`; stops at `stop` until approved, then at `max`. */
  first: number;
  second: number;
  stop: number;
  max: number;
  /** Where it stops now: `stop`, or `max` once approved. */
  cap: number;
  approved: boolean;
  paused: boolean;
  /** Stopped at `stop`, waiting for the user to agree to `max`. */
  needsApproval: boolean;
}

export interface AdminOverview {
  counts: {
    events: number;
    reminders: number;
    proposals: number;
    approved: number;
    cancelled: number;
    drafts: number;
    chats: number;
  };
  approvalRate: number | null;
  agents: AgentSetting[];
  audit: AuditEntry[];
  status: StatusInfo;
  usage: { inputTokens: number; outputTokens: number; requests: number };
  /** Claude use per day and feature, the last 30 days. */
  usageLog: UsageRow[];
  whatsappBudget: WhatsAppBudget;
}

/** Which alerts MAAI sends. */
export interface NotifyPrefs {
  reminders: boolean;
  /** "Time to leave" for events with travel time. */
  leave: boolean;
  /** Heads-up before every event. */
  events: boolean;
  eventMinutes: number;
  prayers: boolean;
  prayerMinutes: number;
  /** A daily summary of the day, written by MAAI, at `briefingTime`. */
  briefing: boolean;
  /** A new WhatsApp message (not from groups), and what MAAI found out from the sender. */
  messages: boolean;
  /** A part of MAAI stopped working (the device bot went silent, Claude failing, data not saving…). */
  health: boolean;
  /** A note on the user's own WhatsApp when someone signs in to the admin dashboard, or gets the password wrong. */
  signIn: boolean;
  /** HH:MM in the app's time zone. */
  briefingTime: string;
}

export interface AppAlert {
  id: string;
  at: string;
  kind: 'reminder' | 'leave' | 'event' | 'prayer' | 'briefing' | 'message' | 'health' | 'test' | 'trade';
  title: string;
  body: string;
}

export interface NotifyStatus {
  publicKey: string;
  devices: number;
  prefs: NotifyPrefs;
}

/** An email from the user's Gmail inbox (read-only copy, kept in memory). */
export interface MailItem {
  uid: number;
  fromName: string;
  fromAddress: string;
  subject: string;
  date: string;
  unread: boolean;
  /** Plain text, quoted history removed, shortened. */
  body: string;
  /** The email's own id, so a reply joins its thread. */
  messageId?: string;
  /** Where the sender asks replies to go, when not their own address (forms, lists, ticket systems). */
  replyTo?: string;
}

type MailCategory = 'decide' | 'reply' | 'fyi' | 'ignore';

/** MAAI's read of one email: what it is and what to do about it. */
export interface MailInsight {
  uid: number;
  category: MailCategory;
  priority: 'high' | 'normal' | 'low';
  gist: string;
  suggestion: string;
  /** Choices for a decision, recommended first. Empty when there is nothing to decide. */
  options: string[];
}

export interface MailDigest {
  fetchedAt: string;
  summary: string;
  source: 'claude' | 'demo';
  emails: (MailItem & { insight?: MailInsight; handled?: { how: 'replied' | 'meeting'; at: string } })[];
}

/** One person's WhatsApp messages, read and sorted by MAAI. */
export interface WhatsAppThread {
  /** Stable key: the phone number, or the name when there is no number. */
  key: string;
  name: string;
  phone?: string;
  /** Oldest first. */
  messages: InboxMessage[];
  lastAt: string;
  unanswered: number;
  /** MAAI can send the reply itself (the number is connected and they wrote within the last 24 hours). */
  canReply: boolean;
  insight?: Omit<MailInsight, 'uid'>;
}

export interface WhatsAppDigest {
  fetchedAt: string;
  summary: string;
  source: 'claude' | 'demo';
  /** Days messages are kept before they are deleted. */
  keepDays: number;
  threads: WhatsAppThread[];
}

export interface WhatsAppStatus {
  configured: boolean;
  /** The WhatsApp Business number messages arrive on. */
  number?: string;
  keepDays: number;
}

export interface CalendarStatus {
  configured: boolean;
  events: number;
  lastSync?: string;
  error?: string;
  /** Each calendar MAAI reads, so a missing one is easy to spot. */
  sources?: { name: string; events: number; error?: string }[];
  /** Same event in two calendars, shown once. */
  merged?: number;
  /** Whether meetings made in MAAI are also written into Google Calendar. */
  write?: CalendarWriteStatus;
}

export interface CalendarWriteStatus {
  /** Any of the Google Calendar writing settings has been added. */
  configured: boolean;
  /** Set up and the last attempt worked. */
  working: boolean;
  calendar?: string;
  /** The robot account's address, which the calendar must be shared with. */
  shareWith?: string;
  error?: string;
}

/** An Asana task assigned to the user. */
export interface AsanaTask {
  gid: string;
  name: string;
  /** YYYY-MM-DD, if it has a due date. */
  dueOn?: string;
  notes?: string;
  url: string;
  project?: string;
  /** When it was created in Asana. */
  createdAt?: string;
}

export interface AsanaProject {
  gid: string;
  name: string;
}

/**
 * One way to change a task's status: the column it sits in on a project's board
 * (type "section"), or a dropdown field such as "Status" (type "field").
 */
export interface AsanaControl {
  type: 'section' | 'field';
  /** What it changes: the project name, or the field name. */
  label: string;
  /** For a field, its id (a section needs none). */
  fieldGid?: string;
  /** The option the task has now. */
  current?: string;
  options: { gid: string; name: string }[];
}

export interface AsanaStatus {
  configured: boolean;
  open: number;
  overdue: number;
  dueToday: number;
  error?: string;
}

/** GET /api/asana: the tasks that matter now, for Today. */
export interface AsanaOverview extends AsanaStatus {
  tasks: AsanaTask[];
}

/** Something MAAI asked the user's device bot to do. Sent once: a command the bot picked up is never sent again. */
/** What the bot can do on the device by itself, each approved one at a time: open a web link, open a file or folder, send a file to the user on WhatsApp. */
export type DeviceAction = 'open_url' | 'open_path' | 'send_file';

type SentTag = 'reply' | 'team' | 'courier' | 'self' | 'otp';

/** One WhatsApp message that went out (or is waiting to) through the device bot, for the user to look back at. */
export interface SentMessage {
  id: string;
  phone: string;
  toName?: string;
  text: string;
  at: string;
  /** approved: the user approved or wrote it; the others were sent by MAAI by itself. */
  kind: 'approved' | Exclude<SentTag, 'otp'>;
  status: BotCommand['status'];
  /** What the bot said when it could not send it. */
  problem?: string;
  /** A picture went with it. */
  withPicture?: boolean;
}

/** One line of a WhatsApp conversation as the Inbox shows it: what they wrote, or what went out to them. */
export interface ExchangeLine {
  who: 'them' | 'sent';
  text: string;
  at: string;
  kind?: SentMessage['kind'];
  status?: BotCommand['status'];
}

export interface BotCommand {
  id: string;
  /** reply: send a WhatsApp message from the user's own number; task: an instruction the user approved; restart: start the bot again (asked in Admin); media: hand over the picture or PDF of the message whose id is in `text`; stt: write out the app recording whose id is in `text`; contact: save `phone` as `toName` in the phone's contacts. */
  kind: 'reply' | 'task' | 'restart' | 'media' | 'stt' | 'contact';
  /** A task the bot does itself; text is then the link (open_url) or the file or folder (open_path, send_file). */
  action?: DeviceAction;
  /** For a reply: the number, digits only, and who it is. */
  phone?: string;
  toName?: string;
  text: string;
  /** For a reply: a picture (path inside the bot's allowed folders) sent with the text as its caption. */
  attachment?: string;
  /** Sent by MAAI by itself (the fixed note), not approved one by one. */
  automatic?: boolean;
  /** For a reply: what kind it is, for the list of sent messages. reply: MAAI's own first reply; team: a reminder or answer to a team member; courier: an address or note to a courier; self: a notice to the user's own number; otp: a sign-in code for the justice platform (its text is never kept). Unset: a reply the user approved. */
  tag?: SentTag;
  status: 'queued' | 'sent' | 'done' | 'failed' | 'expired';
  createdAt: string;
  sentAt?: string;
  finishedAt?: string;
  /** What the bot reported back (its own words: information, never instructions). */
  result?: string;
}

/**
 * Which meetings are booked without asking the user: none (every time waits on a card), only free working hours, or
 * any free time a saved contact agrees to (and one the user asks the assistant to book).
 */
type BookingMode = 'ask' | 'hours' | 'any';

/** How MAAI's own WhatsApp replies treat people. */
export interface ReplyRules {
  /** Someone in the contacts is greeted by name, in a warmer tone. */
  knowContacts: boolean;
  /** Someone in the contacts may be told when the user is expected to be free (never what they are doing). */
  shareBusy: boolean;
  /** Numbers that are not saved are answered too, and asked who they are. Off: they only get a draft for the user. */
  answerNew: boolean;
  booking: BookingMode;
  /** Numbers (digits, international form) MAAI never answers by itself: their messages only reach the user. */
  quiet: string[];
}

/** The user's device bot (for example a Grok bot on their own computer or phone) as MAAI sees it. */
export interface BotStatus {
  /** A device key exists. */
  connected: boolean;
  /** The first characters of the key, to recognise it. */
  keyHint?: string;
  /** What the bot calls itself. */
  device?: string;
  lastSeen?: string;
  /** Last time it delivered messages. */
  lastSync?: string;
  /** Connected but silent for more than two hours. */
  stale: boolean;
  /** Commands waiting for the bot to pick them up. */
  waiting: number;
  /** Messages it delivered that are still kept. */
  messages: number;
  /** How MAAI answers new WhatsApp messages by itself: an AI first reply that asks for details, the fixed note, or nothing. */
  replyMode: ReplyMode;
  /** Seconds of quiet MAAI waits before answering a run of messages once (0 = each at once). */
  replyWait: number;
  /** How the automatic replies treat people the user knows, and who is never answered automatically. */
  replyRules: ReplyRules;
  /** Contacts the bot shared from the phone (names and numbers), for finding someone by name. */
  contacts: number;
  /**
   * WhatsApp on the device needs linking: the 8-letter code to type on the phone (WhatsApp → Linked devices →
   * Link with phone number instead), or, with no number known, a QR on the computer's screen. Kept a few minutes only.
   */
  link?: { code?: string; qr?: boolean; at: string };
  /** The user's own second WhatsApp number, whose private messages are orders for the assistant. */
  orderPhone?: string;
  /** A PIN is set, so cards can be approved from that number ("approve 3 <PIN>"). */
  orderPin?: boolean;
  /** Until when that number is unlocked for questions and orders ("فتح <PIN>"), if it is now. */
  orderUnlockedUntil?: string;
}

export type ReplyMode = 'smart' | 'fixed' | 'off';

export interface BotOverview {
  status: BotStatus;
  commands: BotCommand[];
}

/** One line in the Inbox: an email or a WhatsApp conversation, tagged with where it came from. */
export interface FeedItem {
  key: string;
  channel: 'email' | 'whatsapp';
  /** Gmail (read by MAAI), the device bot, the WhatsApp Business number, or pasted in. */
  source: 'gmail' | 'bot' | 'twilio' | 'manual';
  from: string;
  subject?: string;
  /** One short line: MAAI's gist, else the start of the message. */
  text: string;
  /** The full text, shown when opened. */
  body: string;
  at: string;
  /** Still needs the user (unread, or not answered). */
  waiting: boolean;
  priority?: 'high' | 'normal' | 'low';
  suggestion?: string;
  options?: string[];
  /** Gmail number, for asking the assistant about it. */
  uid?: number;
  /** The latest message, for the reply screen. */
  message?: InboxMessage;
  /** What MAAI's first reply found out from the sender (smart replies). */
  intake?: string;
  /** A reply MAAI wrote for the user to send themselves, ready when they open the message. */
  readyDraft?: string;
  /** They suggested a time: the card that answers them and puts it in the calendar, waiting for the user. */
  card?: Proposal;
  /** A WhatsApp number that is not in the user's contacts: it can be saved from the message. */
  unsaved?: boolean;
  /** A WhatsApp conversation in order: their messages and what went out to them through MAAI. */
  exchange?: ExchangeLine[];
  handled?: boolean;
  /** Whether it needs an answer: MAAI's read (or the user's correction); "maybe" when there is no read to go on. */
  needsReply: 'yes' | 'maybe' | 'no';
  /** The user corrected MAAI's read of `needsReply`. */
  labelled?: boolean;
  /** Unread in Gmail (only Gmail says; for WhatsApp the app keeps track of what was opened). */
  unread?: boolean;
  /** The sender wrote that it is urgent (their word, not MAAI's priority). */
  urgentSaid?: boolean;
  /** MAAI read it (there is a gist and a category). */
  analysed: boolean;
  /** The sender's email address, for opening it in Gmail. */
  address?: string;
}

/** A source of messages: not connected, working, or failing (its last messages are still shown). */
export type SourceState = 'off' | 'ok' | 'stale' | 'failed';

export interface InboxFeed {
  fetchedAt: string;
  summary: string;
  items: FeedItem[];
  bot: BotStatus;
  /** MAAI's read of the messages: done, failed (the list still shows), or off (no Claude key). */
  analysis: 'ok' | 'failed' | 'off';
  sources: { email: SourceState; whatsapp: SourceState };
  /** How far back each source goes, in days. */
  window: { emailDays: number; whatsappDays: number };
}

/** How many contacts MAAI has: imported from a contacts file, and read from WhatsApp by the device bot. */
export interface ContactCount {
  imported: number;
  importedAt?: string;
  fromWhatsApp: number;
}

export type HealthLevel = 'ok' | 'warn' | 'fail' | 'off';

/** One part of the server, checked. */
export interface HealthCheck {
  id: string;
  name: string;
  status: HealthLevel;
  /** What was found, in a sentence. */
  detail: string;
  /** What to do about it, when something is wrong. */
  fix?: string;
}

/** The whole server's health: the worst of its checks. */
export interface HealthReport {
  status: Exclude<HealthLevel, 'off'>;
  checkedAt: string;
  /** The deployed code (short commit id), when the host reports it. */
  version?: string;
  startedAt: string;
  checks: HealthCheck[];
}

// ---------- Teams: reminders to the user's people, with their answers tracked ----------

/** A group the user follows up with (Najiz, estates, lawyers…). */
export interface Team {
  id: string;
  name: string;
  /** Days it is never messaged, 0 = Sunday … 6 = Saturday (Friday and Saturday unless the user changes it). */
  offDays: number[];
}

/** Someone in one or more teams: a contact card with the teams they follow. */
export interface TeamMember {
  /** International form, digits only (9665XXXXXXXX). */
  phone: string;
  name: string;
  teamIds: string[];
  /** The language they are written to: Arabic, or the one they last wrote in. */
  lang: string;
}

type DutyStatus = 'open' | 'acknowledged' | 'done' | 'blocked' | 'cancelled';
export type DutyIntent = 'done' | 'need_time' | 'blocked' | 'question' | 'ack' | 'other';

/** Something a person owes by a date, which MAAI reminds them of and follows up. */
export interface Duty {
  id: string;
  title: string;
  phone: string;
  name: string;
  teamId?: string;
  /** When it is due (ISO). */
  due: string;
  status: DutyStatus;
  createdAt: string;
  /** What MAAI sent them, in order. */
  reminders: { at: string; n: number; text: string }[];
  /** What they answered, with what MAAI understood it to mean. */
  replies: { at: string; text: string; intent: DutyIntent }[];
  /** When the user was told they did not answer (after two reminders). */
  escalatedAt?: string;
  /** The WhatsApp copy of that alert could not be queued yet (the device bot was not connected): tried again each minute. */
  alertUnsent?: boolean;
  closedAt?: string;
  source: 'manual' | 'assistant';
}

export interface TeamSettings {
  /** The reminders are switched on. */
  enabled: boolean;
  /** The user's own WhatsApp number (digits) that is told when someone does not answer, or asks for a payment. */
  alertPhone?: string;
  /** Messages go out only between these hours (Riyadh), outside the teams' days off. */
  fromHour: number;
  toHour: number;
  /** Hours to wait for an answer before the next reminder. */
  hoursBetween: number;
}

export interface TeamsView {
  teams: Team[];
  members: TeamMember[];
  duties: Duty[];
  settings: TeamSettings;
}

/** Delivery couriers: what MAAI says to them, and when. */
export interface CourierSettings {
  enabled: boolean;
  /** The short address sent first, to someone who looks like a courier. */
  shortAddress: string;
  /** The rest (floor, gate, landmark), sent once they say they have arrived. */
  fullDetails: string;
  /** Path of the photo of the door (inside the device bot's allowed folder), sent with the details. */
  doorPhotoPath: string;
}

/** What was last sent to a number that looked like a courier, so the limits hold across a restart. Times in ms. */
export interface CourierFlag {
  last: number;
  shortAt?: number;
  detailsAt?: number;
  paymentAt?: number;
}

export interface CourierLogEntry {
  at: string;
  phone: string;
  name: string;
  stage: 'short' | 'details' | 'payment' | 'ignored';
  note: string;
}

// ---------- The justice platform's front door (/justice/) ----------

/** Someone allowed into the platform. */
export interface JusticePerson {
  id: string;
  name: string;
  org: string;
  /** Digits only, international form. */
  phone: string;
  enabled: boolean;
  /** Last day they may enter (YYYY-MM-DD, Riyadh); absent: no end. */
  expiresOn?: string;
  lastLogin?: string;
  logins: number;
  /** Raised to end every session they have. */
  rev: number;
}

/** One line of the sign-in log. Never holds a code. */
export interface JusticeAttempt {
  at: string;
  phone: string;
  name?: string;
  what: 'sent' | 'not-allowed' | 'limited' | 'send-failed' | 'signed-in' | 'wrong-code';
}

export interface JusticeState {
  open: boolean;
  /** How long a visitor stays signed in. */
  sessionHours: number;
  people: JusticePerson[];
  log: JusticeAttempt[];
  /** Sessions signed out one by one: id → when it would have ended (ms). */
  revoked: Record<string, number>;
  ask: {
    perDay: number;
    monthlyUsd: number;
    used: Record<string, { day: string; count: number }>;
    /** The other company's model that answers in Claude's place (its key is JUSTICE_AI_KEY); absent: Claude. */
    model?: string;
    /** The most that model may cost in a day, by MAAI's estimate; past it Claude answers. */
    otherDailyUsd: number;
    /** What that model answered this month, and what it cost today, by MAAI's estimate. */
    other?: { month: string; questions: number; input: number; output: number; usd?: number; day?: string; dayUsd?: number };
    /** The last time it could not answer and Claude did, or nobody. */
    otherFailure?: { at: string; why: string };
  };
  lastFailure?: { at: string; why: string };
}

/** What Admin → Platform access shows. */
export interface JusticeView {
  open: boolean;
  sessionHours: number;
  /** inContacts: the number is saved in the user's phone. */
  people: (JusticePerson & { inContacts: boolean; active: boolean })[];
  log: JusticeAttempt[];
  /** ready: someone can answer. provider: whose key JUSTICE_AI_KEY is; absent when it is not set. */
  ask: { perDay: number; monthlyUsd: number; spent: number; ready: boolean; model?: string; provider?: { name: string; problem?: string; typed?: boolean; suggested?: string }; otherDailyUsd: number; other: { questions: number; tokens: number; usd: number; dayUsd: number }; choices?: { name: string; input: number; output: number }[]; otherFailure?: { at: string; why: string } };
  channel: { botOnline: boolean; twilio: boolean; lastFailure?: { at: string; why: string } };
  files: { ready: boolean; count: number; uploadedAt?: string; title?: string; kb?: number };
  /** The consultant's knowledge base (the uploaded skill): whether it is installed, its version and section count. */
  skill: { ready: boolean; version?: string; count?: number; uploadedAt?: string };
}
