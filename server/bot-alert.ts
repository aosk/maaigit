import { botConnected, queueCommand } from './bot.js';
import { alertWhatsAppApproval } from './notify.js';
import { state } from './store.js';

/**
 * What the WhatsApp bot's panel on the computer wants the user told: its screen turned yellow or red (or green
 * again), errors in the bot, or wrong PINs on the frozen screen. It goes to the alert number (Settings → My teams)
 * on WhatsApp, through the bot itself; when WhatsApp on the computer is the thing that is down, or no alert number
 * is set, it goes to the phones as a push instead. The bot sends facts and MAAI writes the message.
 */

export type BotAlert =
  | { kind: 'pin'; count: number; wa: boolean }
  | { kind: 'errors'; count: number; last: string; wa: boolean }
  | { kind: 'status'; tone: 'bad' | 'warn' | 'good'; items: string[]; wa: boolean };

const line = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').trim().slice(0, max) : '');
const count = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? Math.min(v, 999) : 0);

/** Reads what the bot sent; anything else is refused. */
export function readBotAlert(body: unknown): BotAlert | null {
  const b = (body ?? {}) as Record<string, unknown>;
  const wa = b.wa !== false;
  if (b.kind === 'pin') return count(b.count) ? { kind: 'pin', count: count(b.count), wa } : null;
  if (b.kind === 'errors') return count(b.count) ? { kind: 'errors', count: count(b.count), last: line(b.last, 200), wa } : null;
  if (b.kind !== 'status' || (b.tone !== 'bad' && b.tone !== 'warn' && b.tone !== 'good')) return null;
  const items = (Array.isArray(b.items) ? b.items : []).map((x) => line(x, 120)).filter(Boolean).slice(0, 6);
  return b.tone === 'good' || items.length ? { kind: 'status', tone: b.tone, items: b.tone === 'good' ? [] : items, wa } : null;
}

export function botAlertText(a: BotAlert, now = Date.now()): string {
  const time = new Intl.DateTimeFormat('ar-SA', { timeZone: 'Asia/Riyadh', hour: 'numeric', minute: '2-digit' }).format(new Date(now));
  if (a.kind === 'pin') return `🔒 ${a.count.toLocaleString('ar-SA')} محاولات خاطئة لفتح شاشة البوت المجمّدة على الكمبيوتر (${time}). إذا مو أنت، شيّك على الجهاز.`;
  if (a.kind === 'errors') return `⚠️ ${a.count === 1 ? 'خطأ' : `${a.count.toLocaleString('ar-SA')} أخطاء`} في بوت الواتساب (${time}).${a.last ? `\nآخرها: «${a.last}»` : ''}`;
  if (a.tone === 'good') return `🟢 رجع كل شي سليم في شاشة المراقبة (${time}).`;
  return `${a.tone === 'bad' ? '🔴 شاشة المراقبة صارت حمراء' : '🟡 شاشة المراقبة صارت صفراء'} (${time}):\n${a.items.map((x) => `• ${x}`).join('\n')}`;
}

/** At most this many in a day, so a bot gone wrong cannot flood the user's WhatsApp. */
const DAILY = 30;
let sentAt: number[] = [];
/** For the tests. */
export function resetBotAlerts(): void {
  sentAt = [];
}

export async function tellBotAlert(body: unknown, now = Date.now()): Promise<'whatsapp' | 'push' | 'held' | 'refused'> {
  const alert = readBotAlert(body);
  if (!alert) return 'refused';
  sentAt = sentAt.filter((at) => now - at < 24 * 3_600_000);
  if (sentAt.length >= DAILY) return 'held';
  sentAt.push(now);
  const text = botAlertText(alert, now);
  const to = state.teamSettings.alertPhone;
  if (to && alert.wa && botConnected()) {
    queueCommand({ kind: 'reply', phone: to, toName: 'MAAI', text: `🤖 MAAI\n${text}`, automatic: true, tag: 'self' }, now);
    return 'whatsapp';
  }
  await alertWhatsAppApproval(text, { ar: 'تنبيه من مكتب معي', en: 'Alert from the MAAI desk' });
  return 'push';
}
