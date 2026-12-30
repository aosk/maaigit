// ---------- The device bot: commands, replies and its status ----------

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

/** What an order to the laptop can turn into: these and nothing else (see server/laptop.ts; the bot checks them again). */
export const LAPTOP_DOES = ['play', 'youtube', 'search', 'site', 'app', 'close', 'media', 'file', 'freeze', 'ultron'] as const;
export interface LaptopStep {
  do: (typeof LAPTOP_DOES)[number];
  /** What to play or search for, the address, the program, the key, the file's name, or the words for Ultron. */
  value: string;
}

export interface BotCommand {
  id: string;
  /** reply: send a WhatsApp message from the user's own number; task: an instruction the user approved; restart: start the bot again (asked in Admin); media: hand over the picture or PDF of the message whose id is in `text`; stt: write out the app recording whose id is in `text`; contact: save `phone` as `toName` in the phone's contacts; ultron: an order the user wrote for Ultron on their computer (only ever from the signed-in app, never from the assistant or a message). */
  kind: 'reply' | 'task' | 'restart' | 'media' | 'stt' | 'contact' | 'ultron';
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
  /** For an order to the laptop: Ultron answered it, which does not say that it did anything. */
  answered?: boolean;
  /** An order to the laptop, as MAAI understood it. Unset: the bot reads the words by its own fixed rules. */
  steps?: LaptopStep[];
  /** It closes something: it waits for the user's yes, and is dropped without one. */
  needsYes?: boolean;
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

/** Ultron on the user's computer, as the bot last saw it: not installed, stopped, starting, ready, or ready with control of the mouse (then it is given no orders). */
export type UltronWord = 'none' | 'off' | 'starting' | 'on' | 'mouse';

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
  /** Ultron on that computer; missing when the bot is older or away. */
  ultron?: UltronWord;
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
