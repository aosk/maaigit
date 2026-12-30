import fs from 'node:fs';
import path from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { HealthCheck, HealthLevel, HealthReport } from '../shared/types.js';
import { config } from './config.js';
import { botStatus, sendingPausedUntil } from './bot.js';
import { ZONE } from './zone.js';
import { failing, signal, type SignalState } from './signals.js';
import { status } from './status.js';
import { dataIsPersistent } from './storage.js';
import { state } from './store.js';
import { alertHealth } from './notify.js';
import { tradingChecks } from './trading/health.js';
import { localUsage, renderCheck } from './render-usage.js';
import { keysCheck } from './keys.js';
import { otherSpent, otherUse } from './justice/ask.js';
import { provider } from './justice/provider.js';
import { client } from './ai/claude.js';
import { agoAr, arabic, made, say, spanAr, type Said } from './health-words.js';

/**
 * Reads how every part of MAAI is doing right now: the server itself, the saved data, Claude, the device bot
 * and the automatic replies, Gmail, calendars, Asana, news and notifications. Each part is ok, a warning, a
 * failure, or off (not set up). Nothing here calls an outside service: it reads what the server already saw,
 * so checking costs nothing and can run often.
 */

const startedAt = new Date().toISOString();
/** How long the server takes to get to waiting work (high means it is overloaded). */
const loopDelay = monitorEventLoopDelay({ resolution: 20 });
loopDelay.enable();

/** The plan's memory; above 80% of it the server is close to being restarted by the host. */
const MEMORY_MB = Number(process.env.MAAI_MEMORY_MB) || 512;

const ago = (iso?: string) => {
  if (!iso) return 'never';
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
  return s < 90 ? `${s} s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 172_800 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86_400)} days ago`;
};

/** A check from the last attempts of one kind of work. */
function fromSignal(id: string, name: string, s: SignalState, what: Said): HealthCheck {
  if (!s.lastOk && !s.lastFail) return made(id, name, 'ok', say(`No ${what.en} since the server started.`, `ما فيه ${what.ar} من يوم اشتغل الخادم.`));
  if (failing(s)) {
    return made(
      id,
      name,
      'fail',
      say(`Last ${what.en} failed ${ago(s.lastFail)}: ${s.error}`, `آخر ${what.ar}: فشل ${agoAr(s.lastFail)}: ${s.error}`),
      s.lastOk ? say(`It last worked ${ago(s.lastOk)}.`, `آخر مرة اشتغل ${agoAr(s.lastOk)}.`) : undefined,
    );
  }
  const took = s.ms ? (s.ms / 1000).toFixed(1) : '';
  return made(
    id,
    name,
    'ok',
    say(
      `Last ${what.en} worked ${ago(s.lastOk)}${took ? ` (${took} s)` : ''}.${s.failures ? ` ${s.failures} failure${s.failures === 1 ? '' : 's'} since the server started.` : ''}`,
      `آخر ${what.ar}: تمام ${agoAr(s.lastOk)}${took ? ` (${took} ث)` : ''}.${s.failures ? ` مرات الفشل من يوم اشتغل الخادم: ${s.failures}.` : ''}`,
    ),
  );
}

function server(peek: boolean): HealthCheck {
  const rss = Math.round(process.memoryUsage().rss / 1_048_576);
  const delay = Math.round(loopDelay.percentile(99) / 1e6);
  if (!peek) loopDelay.reset();
  const level: HealthLevel = rss > MEMORY_MB * 0.9 || delay > 2000 ? 'fail' : rss > MEMORY_MB * 0.8 || delay > 500 ? 'warn' : 'ok';
  return made(
    'server',
    'Server',
    level,
    say(
      `Up ${ago(startedAt).replace(' ago', '')}; memory ${rss} of ${MEMORY_MB} MB; slowest response to waiting work ${delay} ms.`,
      `شغال من ${spanAr(Date.now() - Date.parse(startedAt))}؛ الذاكرة ${rss} من ${MEMORY_MB} MB؛ أبطأ استجابة ${delay} ms.`,
    ),
    level === 'ok'
      ? undefined
      : rss > MEMORY_MB * 0.8
        ? say('Memory is nearly full: a larger Render plan, or a restart, helps.', 'الذاكرة قربت تمتلي: باقة Render أكبر أو إعادة تشغيل تحلها.')
        : say('The server is slow to respond: something is keeping it busy.', 'الخادم بطيء في الاستجابة: فيه شي مشغله.'),
  );
}

function storage(): HealthCheck {
  const file = path.join(config.dataDir, 'store.json');
  const name = 'Saved data';
  let size: string;
  try {
    size = ` (${Math.round(fs.statSync(file).size / 1024)} KB)`;
  } catch {
    size = '';
  }
  let writable = true;
  try {
    fs.accessSync(config.dataDir, fs.constants.W_OK);
  } catch {
    writable = false;
  }
  const saves = signal('storage');
  if (!writable) {
    return made('storage', name, 'fail', say(`The data folder ${config.dataDir} cannot be written.`, `مجلد البيانات ${config.dataDir} ما ينكتب فيه.`), say('Check the Render disk and MAAI_DATA_DIR.', 'تأكد من قرص Render ومن MAAI_DATA_DIR.'));
  }
  if (failing(saves)) {
    return made(
      'storage',
      name,
      'fail',
      say(`Saving failed ${ago(saves.lastFail)}: ${saves.error}`, `الحفظ فشل ${agoAr(saves.lastFail)}: ${saves.error}`),
      say('Changes are kept in memory and retried every 30 s; check the disk is not full.', 'التغييرات محفوظة في الذاكرة وتنعاد المحاولة كل 30 ثانية؛ تأكد إن القرص مو ممتلي.'),
    );
  }
  if (config.production && !dataIsPersistent(config.dataDir)) {
    return made(
      'storage',
      name,
      'fail',
      say('Not on a persistent disk: every update erases the data.', 'البيانات مو على قرص دائم: كل تحديث يمسحها.'),
      say('Render → service → Disks → Add Disk (mount path /var/data), and MAAI_DATA_DIR = /var/data.', 'Render ← الخدمة ← Disks ← Add Disk (المسار /var/data)، و MAAI_DATA_DIR = /var/data.'),
    );
  }
  const disk = localUsage().disk;
  const space = disk
    ? say(`; disk ${disk.pct}% full (${Math.round(disk.used)} of ${Math.round(disk.limit!)} MB)`, `؛ القرص ممتلي ${disk.pct}% (${Math.round(disk.used)} من ${Math.round(disk.limit!)} MB)`)
    : say('', '');
  if (disk?.level === 'high') {
    return made(
      'storage',
      name,
      'warn',
      say(`Saved${size}${space.en}.`, `محفوظ${size}${space.ar}.`),
      say('The disk is nearly full: make it bigger in Render → service → Disks (it can only grow).', 'القرص قرب يمتلي: كبّره من Render ← الخدمة ← Disks (يكبر بس، ما يصغر).'),
    );
  }
  return made('storage', name, 'ok', say(`Saved${size}; last save ${ago(saves.lastOk)}${space.en}.`, `محفوظ${size}؛ آخر حفظ: ${agoAr(saves.lastOk)}${space.ar}.`));
}

function claude(): HealthCheck {
  const info = status();
  if (!info.aiConfigured) return made('claude', 'Claude AI', 'off', say('No ANTHROPIC_API_KEY: MAAI answers in demo mode.', 'ما فيه ANTHROPIC_API_KEY: «معي» يجاوب بالوضع التجريبي.'));
  const check = fromSignal('claude', 'Claude AI', signal('claude'), say('request to Claude', 'طلب لـClaude'));
  const fix =
    check.status === 'fail' && /credit/i.test(check.detail)
      ? say('Add credit at console.anthropic.com → Billing.', 'أضف رصيد من console.anthropic.com ← Billing.')
      : check.status === 'fail' && /401|key/i.test(check.detail)
        ? say('Check ANTHROPIC_API_KEY in Render → Environment.', 'تأكد من ANTHROPIC_API_KEY في Render ← Environment.')
        : undefined;
  return fix ? { ...check, fix: fix.en, ar: { detail: arabic(check).ar, fix: fix.ar } } : check;
}

const JUSTICE = say('Control → My platforms → Justice platform', 'التحكم ← منصاتي ← المنصة العدلية');

/** The other company's model answering the justice platform's assistant, when one is chosen. */
function platformAi(): HealthCheck {
  const id = 'platform-ai';
  const name = 'Platform assistant «مستشار المرفق العدلي»';
  const { model } = state.justice.ask;
  const key = provider();
  if (!model) {
    return made(
      id,
      name,
      'off',
      key ? say('A key is set but no model is chosen: Claude answers.', 'فيه مفتاح بس ما انختار موديل: Claude هو اللي يجاوب.') : say('No key of another company: Claude answers.', 'ما فيه مفتاح لشركة ثانية: Claude هو اللي يجاوب.'),
      key ? say(`Choose the model in ${JUSTICE.en}.`, `اختر الموديل من ${JUSTICE.ar}.`) : undefined,
    );
  }
  const meanwhile = client ? say('Claude answers meanwhile, within its monthly limit.', 'Claude يجاوب بداله حاليًا، ضمن حده الشهري.') : say('Nobody answers the visitors meanwhile.', 'ما أحد يجاوب الزوار حاليًا.');
  if (!key || key.problem) {
    return made(
      id,
      name,
      'fail',
      key?.problem ? say(key.problem, key.problem) : say('JUSTICE_AI_KEY is no longer on the server.', 'JUSTICE_AI_KEY ما عاد موجود على الخادم.'),
      say(`Check it in Render → Environment. ${meanwhile.en}`, `تأكد منه في Render ← Environment. ${meanwhile.ar}`),
    );
  }
  const use = otherUse();
  const check = fromSignal(id, name, signal(id), say('question', 'سؤال'));
  const today = `$${use.dayUsd.toFixed(2)}`;
  const cost = say(`${today} of $${state.justice.ask.otherDailyUsd} today`, `${today} من $${state.justice.ask.otherDailyUsd} اليوم`);
  if (otherSpent()) {
    return made(
      id,
      name,
      'warn',
      say(`${model} (${key.name}) reached its amount for the day: ${cost.en}.`, `${model} (${key.name}) وصل مبلغه لليوم: ${cost.ar}.`),
      say(`It answers again tomorrow, or raise the amount in ${JUSTICE.en}. ${meanwhile.en}`, `يرجع يجاوب بكرة، أو ارفع المبلغ من ${JUSTICE.ar}. ${meanwhile.ar}`),
    );
  }
  const tokens = (use.input + use.output).toLocaleString('en');
  const why = / 40[13]:/.test(check.detail)
    ? say(`Check the key and the network rules in ${key.name}.`, `تأكد من المفتاح وقواعد الشبكة في ${key.name}.`)
    : / 404:/.test(check.detail)
      ? say(`Check the model’s name in ${JUSTICE.en}.`, `تأكد من اسم الموديل في ${JUSTICE.ar}.`)
      : / 429:/.test(check.detail)
        ? say(`The limit in ${key.name} is reached: raise it, or wait.`, `الحد في ${key.name} انتهى: ارفعه أو انتظر.`)
        : say('It is tried again every half hour.', 'تنعاد المحاولة كل نص ساعة.');
  return made(
    id,
    name,
    check.status,
    say(
      `${model} (${key.name}). ${check.detail} This month: ${use.questions} answers, ${tokens} tokens, about $${use.usd.toFixed(2)}; ${cost.en}.`,
      `${model} (${key.name}). ${arabic(check).ar} هالشهر: الإجابات ${use.questions}، التوكنز ${tokens}، تقريبًا $${use.usd.toFixed(2)}؛ ${cost.ar}.`,
    ),
    check.status === 'fail' ? say(`${why.en} ${meanwhile.en}`, `${why.ar} ${meanwhile.ar}`) : undefined,
  );
}

/** The newest bot version MAAI serves, so an outdated bot shows up. */
function latestBotVersion(): string | undefined {
  try {
    const code = fs.readFileSync(new URL('../device-bot/bot.mjs', import.meta.url), 'utf8');
    return /const VERSION = '([^']+)'/.exec(code)?.[1];
  } catch {
    return undefined;
  }
}

const NOT_CONNECTED = say('Not connected.', 'غير مربوط.');

function deviceBot(): HealthCheck[] {
  const bot = botStatus();
  if (!bot.connected) return [made('bot', 'Device bot (WhatsApp)', 'off', NOT_CONNECTED)];
  const seenMs = bot.lastSeen ? Date.now() - Date.parse(bot.lastSeen) : Infinity;
  const latest = latestBotVersion();
  const version = state.bot.version;
  const stuck = state.bot.commands.filter((c) => c.status === 'queued' && Date.now() - Date.parse(c.createdAt) > 5 * 60_000).length;
  const level: HealthLevel = seenMs > 2 * 3_600_000 ? 'fail' : seenMs > 3 * 60_000 || stuck || (latest && version && version !== latest) ? 'warn' : 'ok';
  const old = Boolean(latest && version !== latest);
  const notes: Said[] = [
    say(`Last heard from ${ago(bot.lastSeen)}`, `آخر اتصال: ${agoAr(bot.lastSeen)}`),
    say(`messages delivered ${ago(bot.lastSync)}`, `آخر تسليم رسائل: ${agoAr(bot.lastSync)}`),
    version ? say(`version ${version}${old ? ` (newest ${latest})` : ''}`, `النسخة ${version}${old ? ` (الأحدث ${latest})` : ''}`) : say('', ''),
    bot.waiting ? say(`${bot.waiting} command(s) waiting${stuck ? `, ${stuck} for over 5 min` : ''}`, `أوامر تنتظر: ${bot.waiting}${stuck ? `، منها ${stuck} من أكثر من 5 دقايق` : ''}`) : say('', ''),
    say(`${bot.contacts} contacts`, `جهات الاتصال: ${bot.contacts}`),
  ].filter((n) => n.en);
  const checks: HealthCheck[] = [
    made(
      'bot',
      'Device bot (WhatsApp)',
      level,
      say(`${notes.map((n) => n.en).join('; ')}.`, `${notes.map((n) => n.ar).join('؛ ')}.`),
      level === 'ok'
        ? undefined
        : seenMs > 3 * 60_000
          ? say(
              'The bot is not running or has no internet: check the window on the computer (npm start), and that the computer is not asleep.',
              'البوت مو شغال أو ما عنده نت: شيّك على نافذته في الكمبيوتر (npm start)، وإن الكمبيوتر مو نايم.',
            )
          : old
            ? say('An update is waiting: it installs itself within 15 minutes when the bot runs with "npm start".', 'فيه تحديث ينتظر: ينزل لحاله خلال 15 دقيقة إذا البوت شغال بـ"npm start".')
            : say('Commands are not being collected: restart the bot.', 'الأوامر ما تنسحب: أعد تشغيل البوت.'),
    ),
  ];
  const name = 'Automatic WhatsApp replies';
  const replyHealth = fromSignal('replies', name, signal('replies'), say('AI reply', 'رد ذكي'));
  const paused = sendingPausedUntil();
  const until = paused ? new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(paused) : '';
  if (paused)
    checks.push(
      made(
        'replies',
        name,
        'warn',
        say(`Paused until ${until}: three sends in a row failed, so reminders and automatic replies wait.`, `متوقفة لين ${until}: ثلاث رسائل ورا بعض ما انرسلت، فالتذكيرات والردود التلقائية تنتظر.`),
        say('Open WhatsApp on the laptop and on your phone and check for a warning. It resumes by itself, or as soon as one message goes through.', 'افتح الواتساب في اللابتوب والجوال وشيّك لو فيه تحذير. ترجع لحالها، أو أول ما تنرسل رسالة وحدة.'),
      ),
    );
  else if (state.replyMode === 'off') checks.push(made('replies', name, 'off', say('Switched off in Settings.', 'مطفي من التحكم.')));
  else {
    const mode = state.replyMode === 'smart' ? say('Smart', 'ذكي') : say('Fixed note', 'رسالة ثابتة');
    checks.push(
      made(
        'replies',
        name,
        replyHealth.status,
        say(`${mode.en}. ${replyHealth.detail}`, `${mode.ar}. ${arabic(replyHealth).ar}`),
        replyHealth.status === 'fail' ? say('The fixed note was sent instead; check Claude AI above.', 'انرسلت الرسالة الثابتة بدالها؛ شيّك على Claude فوق.') : undefined,
      ),
    );
  }
  return checks;
}

function connections(): HealthCheck[] {
  const info = status();
  const out: HealthCheck[] = [];
  out.push(info.mail?.inbox ? fromSignal('gmail', 'Gmail', signal('gmail'), say('inbox read', 'قراءة للبريد')) : made('gmail', 'Gmail', 'off', NOT_CONNECTED));
  const cal = info.calendar;
  const unread = cal?.sources?.filter((c) => c.error).map((c) => c.name).join(', ') ?? '';
  out.push(
    !cal?.configured
      ? made('calendar', 'Calendars', 'off', NOT_CONNECTED)
      : cal.error || unread
        ? made(
            'calendar',
            'Calendars',
            'warn',
            cal.error ? say(cal.error, cal.error) : say(`${unread} could not be read.`, `ما قدرت أقرأ: ${unread}.`),
            say('Check the calendar addresses in Render → Environment.', 'تأكد من روابط التقاويم في Render ← Environment.'),
          )
        : made('calendar', 'Calendars', 'ok', say(`${cal.events} events; read ${ago(cal.lastSync)}.`, `المواعيد: ${cal.events}؛ آخر قراءة: ${agoAr(cal.lastSync)}.`)),
  );
  const asana = info.asana;
  out.push(
    !asana?.configured
      ? made('asana', 'Asana', 'off', NOT_CONNECTED)
      : asana.error
        ? made('asana', 'Asana', 'warn', say(asana.error, asana.error), say('Check ASANA_TOKEN.', 'تأكد من ASANA_TOKEN.'))
        : made('asana', 'Asana', 'ok', say(`${asana.open} open tasks, ${asana.overdue} overdue.`, `المهام المفتوحة: ${asana.open}، المتأخرة: ${asana.overdue}.`)),
  );
  const news = info.news;
  if (news) {
    out.push(
      made(
        'news',
        'News',
        news.sourcesOk ? 'ok' : news.updatedAt ? 'warn' : 'ok',
        news.updatedAt
          ? say(`${news.sourcesOk} of ${news.sources} sources read ${ago(news.updatedAt)}.`, `المصادر المقروءة: ${news.sourcesOk} من ${news.sources}، ${agoAr(news.updatedAt)}.`)
          : say('Not read yet.', 'ما انقرت للحين.'),
      ),
    );
  }
  const push = signal('push');
  out.push(
    !state.subscriptions.length
      ? made('push', 'Notifications', 'off', say('No phone has notifications turned on.', 'ما فيه جوال مفعّل الإشعارات.'))
      : failing(push)
        ? made(
            'push',
            'Notifications',
            'warn',
            say(`Last notification failed ${ago(push.lastFail)}: ${push.error}`, `آخر إشعار فشل ${agoAr(push.lastFail)}: ${push.error}`),
            say('Turn notifications off and on again on the phone.', 'اطفِ الإشعارات وشغّلها من جديد في الجوال.'),
          )
        : made('push', 'Notifications', 'ok', say(`${state.subscriptions.length} device(s); last sent ${ago(push.lastOk)}.`, `الأجهزة: ${state.subscriptions.length}؛ آخر إرسال: ${agoAr(push.lastOk)}.`)),
  );
  return out;
}

const RANK: Record<HealthLevel, number> = { off: 0, ok: 0, warn: 1, fail: 2 };

/** `peek`: a look that leaves the slowness measure running, for a screen that asks every few seconds (the watch needs its full five minutes). */
export function healthReport(peek = false): HealthReport {
  const checks = [server(peek), storage(), renderCheck(), keysCheck(), claude(), platformAi(), ...deviceBot(), ...connections(), ...tradingChecks()];
  const worst = Math.max(...checks.map((c) => RANK[c.status]));
  return {
    status: worst === 2 ? 'fail' : worst === 1 ? 'warn' : 'ok',
    checkedAt: new Date().toISOString(),
    version: process.env.RENDER_GIT_COMMIT?.slice(0, 7),
    startedAt,
    checks,
  };
}

// ---------- Watching ----------

/** The level each check had at the last look, to notice when one breaks or recovers. */
const previous = new Map<string, HealthLevel>();

/**
 * Looks every few minutes and tells the user's phones when a part breaks (and once more when it works
 * again), so a silent device bot or failing Claude is noticed without opening the admin page.
 */
export async function watchHealth(): Promise<void> {
  const report = healthReport();
  for (const check of report.checks) {
    const before = previous.get(check.id);
    previous.set(check.id, check.status);
    // The first look only learns the starting point; a warning alone is not worth a notification.
    if (before === undefined || before === check.status) continue;
    if (check.status === 'fail') {
      await alertHealth(`health:${check.id}:fail:${report.checkedAt}`, (lang) => {
        const said = lang === 'ar' ? { detail: check.ar?.detail ?? check.detail, fix: check.ar?.fix ?? check.fix } : check;
        return { title: lang === 'ar' ? `${check.name}: توقف` : `${check.name} stopped working`, body: `${said.detail}${said.fix ? ` ${said.fix}` : ''}`.slice(0, 200) };
      }).catch(() => {});
    } else if (before === 'fail' && check.status === 'ok') {
      await alertHealth(`health:${check.id}:ok:${report.checkedAt}`, (lang) => ({
        title: lang === 'ar' ? `${check.name}: عاد يعمل` : `${check.name} works again`,
        body: (lang === 'ar' ? (check.ar?.detail ?? check.detail) : check.detail).slice(0, 200),
      })).catch(() => {});
    }
  }
}

/** Starts watching (online and at home alike); the first look is a minute after start. */
export function startHealthWatch(everyMs = 5 * 60_000): void {
  setTimeout(() => void watchHealth(), 60_000).unref();
  setInterval(() => void watchHealth(), everyMs).unref();
}
