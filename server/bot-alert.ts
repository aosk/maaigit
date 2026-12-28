import { randomInt } from 'node:crypto';
import { botConnected, queueCommand } from './bot.js';
import { alertWhatsAppApproval } from './notify.js';
import { state } from './store.js';

/**
 * What the WhatsApp bot's panel on the computer wants the user told: its screen turned yellow or red (or green
 * again), errors in the bot, or wrong PINs on the frozen screen. It goes to the alert number (Settings → My teams)
 * on WhatsApp, through the bot itself; when WhatsApp on the computer is the thing that is down, or no alert number
 * is set, it goes to the phones as a push instead. The bot sends facts and MAAI writes the message, worded a little
 * differently each time (as the sign-in note is) so it reads like a person wrote it and not like a machine's
 * template; the bot shows "typing…" before it, as for any message it writes.
 */

export type BotAlert =
  | { kind: 'test'; wa: boolean }
  | { kind: 'pin'; count: number; wa: boolean }
  | { kind: 'errors'; count: number; last: string; wa: boolean }
  | { kind: 'status'; tone: 'bad' | 'warn' | 'good'; items: string[]; wa: boolean };

const line = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').trim().slice(0, max) : '');
const count = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? Math.min(v, 999) : 0);

/** Reads what the bot sent; anything else is refused. */
export function readBotAlert(body: unknown): BotAlert | null {
  const b = (body ?? {}) as Record<string, unknown>;
  const wa = b.wa !== false;
  if (b.kind === 'test') return { kind: 'test', wa };
  if (b.kind === 'pin') return count(b.count) ? { kind: 'pin', count: count(b.count), wa } : null;
  if (b.kind === 'errors') return count(b.count) ? { kind: 'errors', count: count(b.count), last: line(b.last, 200), wa } : null;
  if (b.kind !== 'status' || (b.tone !== 'bad' && b.tone !== 'warn' && b.tone !== 'good')) return null;
  const items = (Array.isArray(b.items) ? b.items : []).map((x) => line(x, 120)).filter(Boolean).slice(0, 6);
  return b.tone === 'good' || items.length ? { kind: 'status', tone: b.tone, items: b.tone === 'good' ? [] : items, wa } : null;
}

type Random = (max: number) => number;
const pick = <T>(list: readonly T[], random: Random): T => list[random(list.length)];

export function botAlertText(a: BotAlert, now = Date.now(), random: Random = randomInt): string {
  const clock = new Intl.DateTimeFormat('ar-SA', { timeZone: 'Asia/Riyadh', hour: 'numeric', minute: '2-digit' }).format(new Date(now));
  const hi = pick(['', 'هلا، ', 'يا هلا. ', 'للعلم، '], random);
  const when = pick([` (${clock})`, ` الساعة ${clock}`, `، ${clock}`], random);
  if (a.kind === 'test') {
    return `🔔 ${hi}${pick(['هذا تنبيه تجريبي من مكتب معي، كل شي واصل', 'تجربة تنبيه: إذا وصلتك هذي فالتنبيهات شغالة', 'تنبيه تجريبي بس، ما فيه شي', 'نجرّب التنبيهات، وصلت؟ تمام'], random)}${when}.`;
  }
  if (a.kind === 'pin') {
    const n = a.count.toLocaleString('ar-SA');
    const what = pick([`${n} محاولات خاطئة لفتح شاشة البوت المجمّدة على الكمبيوتر`, `أحد جرّب يفتح شاشة البوت برقم غلط ${n} مرات`, `${n} محاولات برقم سري غلط على شاشة البوت`], random);
    return `🔒 ${hi}${what}${when}.${pick([' إذا مو أنت، شيّك على الجهاز.', ' لو مو أنت طلّ على الكمبيوتر.', ''], random)}`;
  }
  if (a.kind === 'errors') {
    const n = a.count === 1 ? 'خطأ' : a.count === 2 ? 'خطأين' : `${a.count.toLocaleString('ar-SA')} أخطاء`;
    const what = pick([`${n} في بوت الواتساب`, `البوت سجّل ${n}`, `طلع ${n} عند بوت الواتساب`], random);
    return `⚠️ ${hi}${what}${when}.${a.last ? `\n${pick(['آخرها', 'آخر واحد', 'النص'], random)}: «${a.last}»` : ''}`;
  }
  if (a.tone === 'good') return `🟢 ${hi}${pick(['رجع كل شي سليم في شاشة المراقبة', 'تمام، كل شي رجع طبيعي', 'انحلّت، المراقبة خضراء الحين', 'كل شي رجع يشتغل'], random)}${when}.`;
  const head = a.tone === 'bad'
    ? pick(['شاشة المراقبة صارت حمراء', 'فيه شي واقف يحتاجك', 'فيه مشكلة في معي تحتاج نظرتك', 'صار عندنا أحمر في المراقبة'], random)
    : pick(['شاشة المراقبة صارت صفراء', 'فيه شي يحتاج نظرة', 'تنبيه خفيف من المراقبة', 'ملاحظة من مكتب معي'], random);
  const mark = a.tone === 'bad' ? '🔴' : '🟡';
  // One thing reads better in a sentence; several, as a short list (its bullet differs too).
  if (a.items.length === 1 && random(2) === 0) return `${mark} ${hi}${head}${when}: ${a.items[0]}.`;
  const bullet = pick(['• ', '- ', '· '], random);
  return `${mark} ${hi}${head}${when}:\n${a.items.map((x) => `${bullet}${x}`).join('\n')}`;
}

/** At most this many in a day, so a bot gone wrong cannot flood the user's WhatsApp. */
const DAILY = 30;
let sentAt: number[] = [];
/** For the tests. */
export function resetBotAlerts(): void {
  sentAt = [];
  awayFrom = undefined;
  awayWhy = undefined;
  lastOutage = undefined;
  notices.length = 0;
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
    queueCommand({ kind: 'reply', phone: to, toName: '', text, automatic: true, tag: 'self' }, now);
    said(text, now);
    console.log(`Bot alert (${alert.kind}) queued for the alert number on WhatsApp`);
    return 'whatsapp';
  }
  console.log(`Bot alert (${alert.kind}) sent to the phones as a push`);
  said(text, now);
  await alertWhatsAppApproval(text, { ar: 'تنبيه من مكتب معي', en: 'Alert from the MAAI desk' });
  return 'push';
}

/**
 * A computer with no network, no power or a closed lid cannot say so itself: MAAI notices that the bot stopped
 * asking (it asks every half minute) and tells the phones as a push, since WhatsApp goes through that computer.
 * The silence is counted from when this server started at the earliest, so an update of MAAI is not taken for one.
 * When the bot is heard again, that is said on WhatsApp, with how long it was away.
 */
const AWAY_MS = 3 * 60_000;
const STARTED = Date.now();
/** When the bot was last heard before the silence the user was told about; undefined while nothing is told. */
let awayFrom: number | undefined;

/** What the bot says kept it away, sent with its first requests after it (see createAwayNote in the bot). */
const WHY = {
  network: { ar: 'الشبكة انقطعت عن الجهاز', en: "the computer's network was down" },
  maai: { ar: 'خادم معي ما كان يرد على الجهاز', en: 'MAAI itself was answering the computer with errors' },
  sleep: { ar: 'الجهاز دخل وضع السكون', en: 'the computer went to sleep' },
  reboot: { ar: 'الجهاز انطفى أو أُعيد تشغيله', en: 'the computer was off or was restarted' },
  restart: { ar: 'البوت نفسه توقف واشتغل من جديد', en: 'the bot program itself stopped and started again' },
} as const;
type Why = keyof typeof WHY;
let awayWhy: { why: Why; at: number } | undefined;
export function noteAway(header: unknown, now = Date.now()): void {
  if (typeof header === 'string' && Object.hasOwn(WHY, header)) awayWhy = { why: header as Why, at: now };
}

/** The last notices and the last silence, for the assistant: the user asks about them ("why?") right after one. */
const notices: { at: number; text: string }[] = [];
let lastOutage: { from: number; to: number; minutes: number; why?: Why } | undefined;
function said(text: string, now: number): void {
  notices.unshift({ at: now, text });
  notices.length = Math.min(notices.length, 5);
}
export function botAlertsNote(now = Date.now()): string {
  const time = (at: number) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Riyadh', hour: '2-digit', minute: '2-digit' }).format(new Date(at));
  const fresh = notices.filter((x) => now - x.at < 24 * 3_600_000);
  if (!fresh.length) return '';
  const outage = lastOutage && now - lastOutage.to < 24 * 3_600_000
    ? `\nThe last silence: MAAI did not hear from that computer from ${time(lastOutage.from)} to ${time(lastOutage.to)} (${lastOutage.minutes} min). Its cause, as the bot itself reported when it came back: ${lastOutage.why ? WHY[lastOutage.why].en : 'not reported; say you do not know rather than guess'}.`
    : '';
  return `Notices MAAI itself sent the user about that computer in the last day, newest first. A short question right after one ("why?", "what happened?", "what is the cause?") is about it:\n${fresh.map((x) => `- ${time(x.at)}: ${x.text.replace(/\s+/g, ' ').slice(0, 220)}`).join('\n')}${outage}`;
}

export async function watchBotAway(now = Date.now(), up = STARTED, random: Random = randomInt): Promise<'away' | 'back' | undefined> {
  const last = Date.parse(state.bot.lastSeen ?? '');
  if (!botConnected() || !Number.isFinite(last)) return undefined;
  const clock = new Intl.DateTimeFormat('ar-SA', { timeZone: 'Asia/Riyadh', hour: 'numeric', minute: '2-digit' }).format(new Date(now));
  if (awayFrom === undefined) {
    if (now - Math.max(last, up) < AWAY_MS) return undefined;
    awayFrom = last;
    const text = `📡 ${pick(['الكمبيوتر انقطع عن معي', 'ما عاد يوصلنا شي من كمبيوتر البوت', 'بوت الواتساب سكت'], random)} (${clock}). ${pick(['شيّك على الشبكة أو الكهرباء أو إن الجهاز مطفي.', 'ممكن الشبكة أو الكهرباء أو الجهاز نام.'], random)} الواتساب ما يرد لين يرجع.`;
    console.log('Device bot went silent: told the phones');
    said(text, now);
    await alertWhatsAppApproval(text, { ar: 'الكمبيوتر انقطع', en: 'The computer went silent' });
    return 'away';
  }
  if (last <= awayFrom) return undefined;
  const minutes = Math.max(1, Math.round((last - awayFrom) / 60_000));
  const cause = awayWhy && now - awayWhy.at < 5 * 60_000 ? awayWhy.why : undefined;
  lastOutage = { from: awayFrom, to: last, minutes, why: cause };
  awayFrom = undefined;
  awayWhy = undefined;
  const text = `${`🟢 ${pick(['رجع الكمبيوتر واتصل بمعي', 'الكمبيوتر رجع يشتغل', 'رجع بوت الواتساب'], random)} (${clock})، ${pick(['كان مقطوع', 'غاب', 'انقطع'], random)} ${minutes.toLocaleString('ar-SA')} ${minutes > 10 ? 'دقيقة' : minutes > 2 ? 'دقايق' : minutes === 2 ? 'دقيقتين' : 'دقيقة'}.`.replace('٢ دقيقتين', 'دقيقتين').replace('١ دقيقة', 'دقيقة')}${cause ? ` ${pick(['السبب', 'والسبب'], random)}: ${WHY[cause].ar}.` : ''}`;
  said(text, now);
  console.log(`Device bot is back after ${minutes} min`);
  const to = state.teamSettings.alertPhone;
  if (to) queueCommand({ kind: 'reply', phone: to, toName: '', text, automatic: true, tag: 'self' }, now);
  else await alertWhatsAppApproval(text, { ar: 'رجع الكمبيوتر', en: 'The computer is back' });
  return 'back';
}

/** Looks every half minute. */
export function startBotAwayWatch(): void {
  setInterval(() => void watchBotAway().catch(() => {}), 30_000).unref();
}
