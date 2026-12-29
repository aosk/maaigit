import type { InboxMessage } from '../shared/types.js';
import { isEmail } from './mail.js';
import { cleanText } from './ai/untrusted.js';

/** What the device bot sends is checked field by field here, before any of it is used. */

export class BotInputError extends Error {}

export const str = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
export const digits = (value: unknown) => str(value, 40).replace(/\D/g, '');

export interface Incoming {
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
export const VOICE_NOTE_MARK = '[A voice note]';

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
export type Unusable = 'not an object' | 'no id' | 'no channel' | 'no text';

/** A field as text: numbers are accepted too, since some WhatsApp Web versions give ids as numbers. */
const field = (value: unknown, max: number) => (typeof value === 'number' && Number.isFinite(value) ? String(value) : str(value, max));

export function parse(raw: unknown, now: number, why?: (reason: Unusable) => void): Incoming | null {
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
