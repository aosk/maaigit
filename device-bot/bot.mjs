// MAAI device bot: WhatsApp (through WhatsApp Web on this device) ⇄ MAAI. See README.md.
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import qrcode from 'qrcode-terminal';
import wweb from 'whatsapp-web.js';

const { Client, LocalAuth, MessageMedia } = wweb;
const HERE = path.dirname(fileURLToPath(import.meta.url));

// ---------- Keeping itself running ----------

// However it was started ("npm start", "node bot.mjs", a startup .bat file), the bot runs as a child of a small
// watcher: when the bot updates itself it is started again on the new copy, and after a crash it starts again
// in 30 seconds. A setup problem (exit code 1) or Ctrl+C stops both.
if (!process.env.MAAI_LAUNCHER) {
  const run = () => {
    const bot = spawn(process.execPath, [path.join(HERE, 'bot.mjs')], { stdio: 'inherit', env: { ...process.env, MAAI_LAUNCHER: '1' } });
    bot.on('exit', (code) => {
      if (code === 75) {
        console.log('\n↻ Starting the updated bot…\n');
        run();
      } else if (code === 0 || code === 1 || code === null) {
        process.exit(code ?? 0);
      } else {
        console.log(`\n↻ The bot stopped (code ${code}). Starting it again in 30 seconds…\n`);
        setTimeout(run, 30_000);
      }
    });
  };
  process.on('SIGINT', () => {}); // Ctrl+C reaches the bot too; it closes WhatsApp and exits, then so does this.
  run();
  await new Promise(() => {}); // the watcher does nothing else
}

// ---------- Settings (from .env next to this file) ----------

const envFile = path.join(HERE, '.env');
// Text editors often save ".env" as ".env.txt" (Notepad) or ".env.rtf" (TextEdit): accept those too.
const envUsed = [envFile, `${envFile}.txt`].find((f) => fs.existsSync(f));
if (envUsed) {
  const text = fs.readFileSync(envUsed, 'utf8').replace(/^\uFEFF/, '');
  const fromFile = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Z_]+)\s*=\s*["']?(.*?)["']?\s*$/.exec(line);
    // The last line for a name wins, so a key added below an old one is the one used.
    if (m) fromFile[m[1]] = m[2];
  }
  // A value left empty in the terminal must not hide the one in the file.
  for (const [name, value] of Object.entries(fromFile)) if (!process.env[name]) process.env[name] = value;
}
const BASE = `${(process.env.MAAI_URL ?? '').replace(/\/+$/, '')}/bot/v1`;
const KEY = process.env.MAAI_BOT_KEY ?? '';
const XAI_KEY = process.env.XAI_API_KEY ?? '';
/** The Grok model to use: GROK_MODEL if xAI offers it, else the newest Grok model the key can use (found at start). */
let grokModel = process.env.GROK_MODEL || '';
const XAI_BASE = (process.env.XAI_BASE_URL || 'https://api.x.ai/v1').replace(/\/+$/, '');
const SYNC_MS = Math.max(5, Number(process.env.SYNC_MINUTES) || 60) * 60_000;
const DEVICE = 'WhatsApp bot';
/** Shown in MAAI's server log, so it is clear which copy of the bot is running. */
const VERSION = '2026-12-17a';
if (!/^https:\/\//.test(BASE) && !/^http:\/\/localhost(:\d+)?\//.test(BASE)) {
  const found = fs.readdirSync(HERE).filter((f) => f.startsWith('.env'));
  const where = !envUsed
    ? `No .env file in ${HERE} (found: ${found.join(', ') || 'none'}). ${found.some((f) => f.endsWith('.rtf')) ? 'TextEdit saved it as rich text: create it with the terminal command in README.md. ' : ''}`
    : `Read ${path.basename(envUsed)}, but its MAAI_URL line is missing or does not start with https:// (it must look like MAAI_URL=https://your-app.onrender.com, no spaces, no <>). `;
  fail(`MAAI_URL is missing. ${where}`);
}
if (!KEY.startsWith('maai_')) fail('MAAI_BOT_KEY is missing in .env (the key from MAAI → Admin portal → Device bot).');
// A full key is "maai_" and 43 more characters; the short "maai_xxxx…" in the status line is only a hint.
if (!/^maai_[\w-]{43}$/.test(KEY)) fail(`MAAI_BOT_KEY looks incomplete (${KEY.length} characters; a full key has 48, with no "…" or spaces). Make a new key, press Copy in the yellow box, and paste the whole of it.`);

function fail(message) {
  console.error(`\n✗ ${message}\n`);
  process.exit(1);
}
const log = (...args) => console.log(new Date().toLocaleTimeString(), ...args);

// The bot's own files (queued messages, who wrote, own number, backup) are for this user only: the folder may be
// shared or synced. `mode` applies only when a file is created, so older files are tightened at start.
const PRIVATE_FILE = 0o600;
const PRIVATE_DIR = 0o700;
function tighten(file, mode = PRIVATE_FILE) {
  try {
    fs.chmodSync(file, mode);
  } catch {
    // Missing, or Windows (no such modes): nothing to tighten.
  }
}
const writePrivate = (file, data) => {
  fs.writeFileSync(file, data, { mode: PRIVATE_FILE });
  tighten(file);
};

// An error nothing caught (WhatsApp Web reloading mid-call, a dropped connection) would end Node with code 1,
// which the watcher reads as a setup problem and stops for good. Restart instead (code 2: again in 30 s).
for (const event of ['uncaughtException', 'unhandledRejection']) {
  process.on(event, (error) => {
    console.error(new Date().toLocaleTimeString(), `✗ Unexpected error (${event}): ${error?.message ?? error}. Starting again in 30 seconds…`);
    process.exit(2);
  });
}
/** An error in one line, even when WhatsApp Web throws one with no message. */
const why = (error) => (error?.message || String(error ?? 'unknown')).split('\n')[0].slice(0, 200) || error?.name || 'unknown error';

// ---------- One copy at a time, and starting with Windows ----------

// Two copies would fight over the same WhatsApp session. Each running copy keeps .bot.lock fresh; a lock left
// behind by a copy that crashed (or a computer that was switched off) is old and taken over.
const LOCK = path.join(HERE, '.bot.lock');
const LOCK_FRESH_MS = 3 * 60_000;
try {
  const other = Number(fs.readFileSync(LOCK, 'utf8'));
  const fresh = Date.now() - fs.statSync(LOCK).mtimeMs < LOCK_FRESH_MS;
  let alive = false;
  try {
    alive = other > 0 && other !== process.pid && (process.kill(other, 0), true);
  } catch {}
  if (alive && fresh) {
    console.log(`\nThe bot is already running in another window (process ${other}). This copy stops; nothing to do.\n`);
    process.exit(0);
  }
} catch {}
const holdLock = () => {
  try {
    writePrivate(LOCK, String(process.pid));
  } catch {}
};
holdLock();
setInterval(holdLock, 60_000).unref();
process.on('exit', () => {
  try {
    if (fs.readFileSync(LOCK, 'utf8') === String(process.pid)) fs.unlinkSync(LOCK);
  } catch {}
});

// ---------- The panel on this computer ----------

/**
 * A small page on this computer only (http://127.0.0.1:4747, PANEL_PORT in .env; PANEL=off to turn it off): how
 * the bot is doing, its log as it is written, and buttons to restart it or deliver now. It opens by itself in its
 * own window once after the computer starts (PANEL_OPEN=off to stop that). It answers only this computer, and
 * its buttons only the page it served (a token per run), so no website can press them.
 */
const panel = {
  startedAt: Date.now(),
  /** WhatsApp: starting, link (waiting to be linked, with code when there is one), linked, ready, lost. */
  wa: 'starting',
  code: '',
  maaiAt: 0,
  maaiError: '',
  syncAt: 0,
  commandsAt: 0,
  lines: [],
  next: 0,
};
const PANEL_KEEP = 800;
const plain = (text) => String(text).replace(/\x1b\[[0-9;]*m/g, '');
for (const level of ['log', 'warn', 'error']) {
  const original = console[level].bind(console);
  console[level] = (...args) => {
    original(...args);
    // The time log() puts first is left out: the panel shows its own.
    const parts = typeof args[0] === 'string' && /^[\d٠-٩]{1,2}:[\d٠-٩]{2}:[\d٠-٩]{2}/.test(args[0]) && args.length > 1 ? args.slice(1) : args;
    const text = plain(parts.map((a) => (typeof a === 'string' ? a : a instanceof Error ? a.message : JSON.stringify(a))).join(' '));
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      panel.lines.push({ n: panel.next++, at: Date.now(), level: level === 'log' && /⚠/.test(line) ? 'warn' : level === 'log' && /✗/.test(line) ? 'error' : level, text: line.slice(0, 2000) });
    }
    if (panel.lines.length > PANEL_KEEP) panel.lines.splice(0, panel.lines.length - PANEL_KEEP);
  };
}

const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="112" fill="#204c33"/><circle cx="140" cy="157" r="30" fill="#75e0a7"/><path transform="translate(133.8 88.4) scale(0.664)" fill="#fff" fill-rule="evenodd" d="M 218.5 38.5 C 170.3 44.4, 127.4 64.9, 94.9 97.8 C 72.8 120.2, 58.7 143.4, 48.5 174.5 C 45.6 183.3, 44.5 187.6, 40.8 204.7 C 38.3 216.4, 37.9 245.3, 38.2 375 L 38.5 510.6 41.2 514.2 C 46.3 520.9, 50.1 522.5, 61.5 522.5 C 70.5 522.5, 72.3 522.1, 79.9 519 C 116.4 504.4, 149.8 469, 164.4 429.5 C 168.5 418.4, 168.7 418.1, 172.2 415.9 C 175.8 413.6, 177.8 413.6, 214 416 C 251 418.5, 290.6 415.5, 318 408.1 C 327.6 405.5, 340.2 401.1, 341.4 399.9 C 341.9 399.4, 343 399, 343.8 399 C 346.3 399, 367.4 388.1, 376 382.3 C 428.2 347.5, 455.4 295.8, 455.4 232 C 455.3 161.2, 422 102.2, 361.9 66.6 C 347.4 58, 322.4 47.6, 310 44.9 C 308 44.5, 302.2 43.2, 297.1 42.1 C 274.9 37.1, 242.2 35.7, 218.5 38.5 M 231.3 150 C 209.5 153.9, 184.6 170, 172 188.4 C 149.7 220.8, 153 265.9, 179.9 294.3 C 184.8 299.5, 196 309, 197.2 309 C 197.5 309, 199.9 310.2, 202.6 311.7 C 208.1 314.8, 211.4 316.1, 221.5 319.2 C 231.6 322.3, 256.9 322.3, 268.3 319.2 C 312.9 306.9, 342.3 262.7, 334.4 219.8 C 328 185.4, 306.9 161.6, 274 151.7 C 266.5 149.5, 240 148.4, 231.3 150"/></svg>`;

function panelPage(token) {
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>بوت معي</title>
<link rel="icon" href="/logo.svg" type="image/svg+xml">
<style>
:root { --bg: #f4f7f5; --card: #ffffff; --ink: #17241d; --soft: #5b6b62; --line: #dde5e0; --brand: #204c33; --mint: #75e0a7; --good: #1f8a4c; --warn: #a86200; --bad: #c0392b; --logbg: #0f1a14; --logink: #d7e5dc; }
@media (prefers-color-scheme: dark) { :root { --bg: #0d1410; --card: #152019; --ink: #e6efe9; --soft: #9fb2a7; --line: #24332a; --good: #5fd08f; --warn: #f0b35a; --bad: #ff7b6b; --logbg: #08100b; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 15px/1.5 system-ui, -apple-system, "Segoe UI", Tahoma, sans-serif; }
header { display: flex; align-items: center; gap: 12px; padding: 16px 20px; background: var(--brand); color: #fff; }
header img { width: 40px; height: 40px; border-radius: 10px; box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.35); }
header h1 { margin: 0; font-size: 20px; }
header .sub { font-size: 13px; opacity: 0.8; }
header .spacer { flex: 1; }
main { max-width: 1100px; margin: 0 auto; padding: 16px; display: grid; gap: 16px; }
.cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 14px 16px; }
.card h2 { margin: 0 0 6px; font-size: 13px; color: var(--soft); font-weight: 600; }
.state { display: flex; align-items: center; gap: 8px; font-size: 18px; font-weight: 700; }
.dot { width: 10px; height: 10px; border-radius: 50%; background: var(--soft); flex: none; }
.good .dot { background: var(--good); } .warn .dot { background: var(--warn); } .bad .dot { background: var(--bad); }
.detail { color: var(--soft); font-size: 13px; margin-top: 4px; }
.code { font: 700 28px ui-monospace, Menlo, Consolas, monospace; letter-spacing: 3px; direction: ltr; margin-top: 6px; }
.actions { display: flex; flex-wrap: wrap; gap: 10px; }
button { font: inherit; font-weight: 600; min-height: 44px; padding: 0 18px; border-radius: 10px; border: 1px solid var(--line); background: var(--card); color: var(--ink); cursor: pointer; }
button.primary { background: var(--brand); border-color: var(--brand); color: #fff; }
button:disabled { opacity: 0.5; cursor: default; }
button:focus-visible { outline: 3px solid var(--mint); outline-offset: 2px; }
.logbar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; justify-content: space-between; }
.logbar h2 { margin: 0; font-size: 16px; }
.logbar label { display: inline-flex; align-items: center; gap: 6px; color: var(--soft); font-size: 14px; }
#log { background: var(--logbg); color: var(--logink); border-radius: 14px; padding: 12px 14px; height: 52vh; min-height: 260px; overflow: auto; direction: ltr; text-align: left; font: 12.5px/1.55 ui-monospace, Menlo, Consolas, monospace; white-space: pre-wrap; word-break: break-word; }
#log .t { color: #6f8a7a; margin-right: 8px; }
#log .warn { color: #f0b35a; } #log .error { color: #ff7b6b; }
.banner { background: #fff4e0; color: #6b3d00; border: 1px solid #f0c27a; border-radius: 12px; padding: 10px 14px; display: none; }
.banner.show { display: block; }
.msg { color: var(--soft); font-size: 13px; min-height: 1.5em; }
</style>
</head>
<body>
<header>
  <img src="/logo.svg" alt="">
  <div><h1>بوت معي</h1><div class="sub" id="sub">واتساب على هذا الجهاز</div></div>
  <div class="spacer"></div>
</header>
<main>
  <div class="banner" id="down" role="status">البوت يعيد التشغيل… الصفحة ترجع لحالها خلال ثواني.</div>
  <section class="cards" aria-label="الحالة">
    <div class="card" id="c-bot"><h2>البوت</h2><div class="state"><span class="dot"></span><span class="v">…</span></div><div class="detail"></div></div>
    <div class="card" id="c-wa"><h2>واتساب</h2><div class="state"><span class="dot"></span><span class="v">…</span></div><div class="detail"></div></div>
    <div class="card" id="c-maai"><h2>الاتصال بمعي</h2><div class="state"><span class="dot"></span><span class="v">…</span></div><div class="detail"></div></div>
    <div class="card" id="c-queue"><h2>الرسائل</h2><div class="state"><span class="dot"></span><span class="v">…</span></div><div class="detail"></div></div>
  </section>
  <section class="actions" aria-label="إجراءات">
    <button class="primary" id="restart" type="button">إعادة تشغيل البوت</button>
    <button id="sync" type="button">أرسل الرسائل الحين</button>
    <span class="msg" id="msg" role="status" aria-live="polite"></span>
  </section>
  <section class="card" aria-label="السجل">
    <div class="logbar">
      <h2>السجل</h2>
      <div class="actions">
        <label><input type="checkbox" id="only"> المشاكل فقط</label>
        <label><input type="checkbox" id="follow" checked> تابع الجديد</label>
        <button id="copy" type="button">نسخ السجل</button>
      </div>
    </div>
    <div id="log" tabindex="0" aria-label="سطور السجل"></div>
  </section>
</main>
<script>
const TOKEN = ${JSON.stringify(token)};
let after = -1, lines = [], restartable = false, failures = 0;
const $ = (id) => document.getElementById(id);
const ago = (ms) => { if (!ms) return 'ما صار'; const s = Math.round((Date.now() - ms) / 1000); if (s < 60) return 'قبل ' + s + ' ثانية'; const m = Math.round(s / 60); if (m < 60) return 'قبل ' + m + ' دقيقة'; const h = Math.round(m / 60); return h < 48 ? 'قبل ' + h + ' ساعة' : 'قبل ' + Math.round(h / 24) + ' يوم'; };
const since = (ms) => { const m = Math.round((Date.now() - ms) / 60000); if (m < 60) return m + ' دقيقة'; const h = Math.floor(m / 60); return h < 48 ? h + ' ساعة' : Math.floor(h / 24) + ' يوم'; };
function card(id, tone, value, detail, extra) {
  const c = $(id); c.className = 'card ' + tone; c.querySelector('.v').textContent = value;
  const d = c.querySelector('.detail'); d.textContent = detail || '';
  if (extra) { const e = document.createElement('div'); e.className = 'code'; e.textContent = extra; d.appendChild(e); }
}
function show(s) {
  restartable = s.restartable;
  $('sub').textContent = 'النسخة \u2066' + s.version + '\u2069 · \u2068' + s.host + '\u2069';
  card('c-bot', 'good', 'شغال', 'من ' + since(s.startedAt) + (s.grok ? ' · Grok: ' + s.grok : ''));
  const wa = { starting: ['warn', 'يبدأ…', 'يفتح واتساب ويب'], link: ['bad', 'يحتاج ربط', s.code ? 'في الجوال: واتساب ← الأجهزة المرتبطة ← ربط جهاز ← الربط برقم الهاتف، واكتب:' : 'امسح الرمز اللي في نافذة الطرفية من: واتساب ← الأجهزة المرتبطة'], linked: ['warn', 'مربوط', 'يجهّز المحادثات…'], ready: ['good', 'شغال', 'يستقبل الرسائل'], lost: ['bad', 'انفصل', 'يعيد المحاولة خلال 30 ثانية'] }[s.wa] || ['warn', s.wa, ''];
  card('c-wa', wa[0], wa[1], wa[2], s.wa === 'link' && s.code ? s.code.slice(0, 4) + '-' + s.code.slice(4) : '');
  const fresh = s.maaiAt && Date.now() - s.maaiAt < 3 * 60000;
  card('c-maai', fresh ? 'good' : s.maaiAt ? 'warn' : 'bad', fresh ? 'متصل' : s.maaiAt ? 'متأخر' : 'غير متصل', s.maaiError ? 'آخر خطأ: ' + s.maaiError : 'آخر رد ' + ago(s.maaiAt) + ' · آخر سحب أوامر ' + ago(s.commandsAt));
  card('c-queue', s.queue ? 'warn' : 'good', s.queue ? s.queue + ' تنتظر' : 'ما فيه انتظار', 'آخر إرسال لمعي ' + ago(s.syncAt));
  $('restart').disabled = !restartable;
  $('restart').title = restartable ? '' : 'شغّل البوت بـ npm start عشان يقدر يعيد تشغيل نفسه';
}
function drawLog() {
  const only = $('only').checked, box = $('log');
  const shown = only ? lines.filter((l) => l.level !== 'log') : lines;
  box.textContent = '';
  const frag = document.createDocumentFragment();
  for (const l of shown) {
    const row = document.createElement('div'); if (l.level !== 'log') row.className = l.level;
    const t = document.createElement('span'); t.className = 't'; t.textContent = new Date(l.at).toLocaleTimeString('en-GB');
    row.append(t, l.text); frag.appendChild(row);
  }
  box.appendChild(frag);
  if ($('follow').checked) box.scrollTop = box.scrollHeight;
}
async function call(path, opts) {
  const r = await fetch(path, { ...opts, headers: { 'x-panel-token': TOKEN } });
  if (r.status === 403) { location.reload(); throw new Error('reload'); }
  if (!r.ok) throw new Error(await r.text());
  return r.json();
}
async function tick() {
  try {
    const s = await call('/api/state?after=' + after);
    failures = 0; $('down').classList.remove('show');
    show(s);
    if (s.lines.length) { lines = lines.concat(s.lines).slice(-${PANEL_KEEP}); after = lines[lines.length - 1].n; drawLog(); }
  } catch (e) {
    if (++failures > 1) { $('down').classList.add('show'); card('c-bot', 'bad', 'متوقف', 'يرجع لحاله إذا كان شغال بـ npm start'); }
  }
  setTimeout(tick, 2000);
}
$('restart').onclick = async () => {
  if (!confirm('إعادة تشغيل البوت؟ واتساب يرجع خلال دقيقة تقريباً.')) return;
  $('restart').disabled = true; $('msg').textContent = 'يعيد التشغيل بعد ما يخلّص اللي بيده…';
  try { await call('/api/restart', { method: 'POST' }); } catch {}
};
$('sync').onclick = async () => {
  $('sync').disabled = true; $('msg').textContent = 'يرسل…';
  try { await call('/api/sync', { method: 'POST' }); $('msg').textContent = 'تم الإرسال.'; } catch (e) { $('msg').textContent = 'ما تم: ' + e.message; }
  $('sync').disabled = false;
};
$('only').onchange = drawLog;
$('copy').onclick = async () => { await navigator.clipboard.writeText(lines.map((l) => new Date(l.at).toLocaleTimeString('en-GB') + ' ' + l.text).join('\\n')); $('msg').textContent = 'نُسخ السجل.'; };
tick();
</script>
</body>
</html>`;
}

/** What the page shows. `extra` gives what is known only further down (the queue, Grok, whether it can restart). */
function panelState(after, extra) {
  return {
    version: VERSION,
    host: os.hostname(),
    startedAt: panel.startedAt,
    wa: panel.wa,
    code: panel.code,
    maaiAt: panel.maaiAt,
    maaiError: panel.maaiError,
    syncAt: panel.syncAt,
    commandsAt: panel.commandsAt,
    ...extra(),
    lines: panel.lines.filter((l) => l.n > after),
  };
}

/** Starts the page. `actions` are called lazily: what they use is defined further down the file. */
function startPanel(actions) {
  if (/^(off|no|false|0)$/i.test(process.env.PANEL ?? '')) return;
  const port = Number(process.env.PANEL_PORT) || 4747;
  const token = crypto.randomBytes(18).toString('base64url');
  const server = http.createServer((req, res) => {
    const send = (status, type, body) => {
      res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
      res.end(body);
    };
    // Only this computer, by its own name for itself (a website pointing another name here is turned away).
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? '')) return send(403, 'text/plain', 'Not here.');
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/') return send(200, 'text/html; charset=utf-8', panelPage(token));
    if (req.method === 'GET' && url.pathname === '/logo.svg') return send(200, 'image/svg+xml', LOGO_SVG);
    if (!url.pathname.startsWith('/api/')) return send(404, 'text/plain', 'Not found.');
    if (req.headers['x-panel-token'] !== token) return send(403, 'text/plain', 'Open the panel again.');
    if (req.method === 'GET' && url.pathname === '/api/state') {
      const after = Number(url.searchParams.get('after'));
      return send(200, 'application/json', JSON.stringify(panelState(Number.isFinite(after) ? after : -1, actions.extra)));
    }
    if (req.method === 'POST' && url.pathname === '/api/restart') {
      if (!process.env.MAAI_LAUNCHER) return send(409, 'text/plain', 'Started without npm start: it cannot start itself again.');
      log('Restart asked from the panel.');
      send(200, 'application/json', '{"ok":true}');
      void actions.restart();
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/sync') {
      void Promise.resolve(actions.sync()).then(
        () => send(200, 'application/json', '{"ok":true}'),
        (error) => send(500, 'text/plain', why(error)),
      );
      return;
    }
    send(404, 'text/plain', 'Not found.');
  });
  server.on('error', (error) => log(`⚠ The panel could not start on port ${port} (${why(error)}). Set PANEL_PORT in .env to another number.`));
  server.listen(port, '127.0.0.1', () => {
    log(`Panel: http://127.0.0.1:${port}`);
    openPanelOnce(`http://127.0.0.1:${port}`);
  });
}

/**
 * Opens the panel in its own window, once after the computer starts (not again on each restart of the bot): in
 * Chrome or Edge as an app window when there is one, else in the default browser.
 */
function openPanelOnce(address) {
  if (/^(off|no|false|0)$/i.test(process.env.PANEL_OPEN ?? '')) return;
  const marker = path.join(HERE, '.panel-opened');
  const bootedAt = String(Math.round((Date.now() - os.uptime() * 1000) / 600_000)); // to the 10 minutes
  try {
    if (fs.readFileSync(marker, 'utf8') === bootedAt) return;
  } catch {}
  try {
    writePrivate(marker, bootedAt);
  } catch {}
  const chrome = findBrowser();
  const profile = path.join(HERE, '.panel-browser');
  try {
    if (chrome) spawn(chrome, [`--app=${address}`, `--user-data-dir=${profile}`, '--window-size=1100,800', '--no-first-run', '--no-default-browser-check'], { detached: true, stdio: 'ignore' }).unref();
    else if (process.platform === 'darwin') spawn('open', [address], { detached: true, stdio: 'ignore' }).unref();
    else if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', address], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    else spawn('xdg-open', [address], { detached: true, stdio: 'ignore' }).unref();
  } catch (error) {
    log(`⚠ Could not open the panel (${why(error)}). Open ${address} in a browser.`);
  }
}

startPanel({
  extra: () => {
    try {
      return { queue: queue.length, grok: grokModel, restartable: Boolean(process.env.MAAI_LAUNCHER) };
    } catch {
      return { queue: 0, grok: '', restartable: Boolean(process.env.MAAI_LAUNCHER) };
    }
  },
  sync: () => sync(),
  restart: async () => {
    await whenIdle();
    await closeWhatsApp();
    process.exit(UPDATED);
  },
});

/**
 * On Windows the bot starts by itself when the user signs in: a small "MAAI bot.cmd" in the Startup folder
 * opens it in a minimised window. START_WITH_WINDOWS=off in .env removes it.
 */
function startWithWindows() {
  if (process.platform !== 'win32' || !process.env.APPDATA) return;
  const dir = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
  const file = path.join(dir, 'MAAI bot.cmd');
  if (/^(off|no|false|0)$/i.test(process.env.START_WITH_WINDOWS ?? '')) {
    if (fs.existsSync(file)) {
      fs.unlinkSync(file);
      log('No longer starts with Windows (START_WITH_WINDOWS=off).');
    }
    return;
  }
  if (!fs.existsSync(dir)) return;
  const cmd = (p) => p.replace(/%/g, '%%');
  const text = [
    '@echo off',
    'rem Starts the MAAI WhatsApp bot when you sign in to Windows. Made by the bot; set START_WITH_WINDOWS=off in its .env to stop it.',
    'chcp 65001 >nul',
    `cd /d "${cmd(HERE)}"`,
    `start "MAAI bot" /min "${cmd(process.execPath)}" "${cmd(path.join(HERE, 'bot.mjs'))}"`,
    '',
  ].join('\r\n');
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) return;
  fs.writeFileSync(file, text);
  log('✓ From now on the bot starts by itself when you sign in to Windows (minimised window "MAAI bot").');
}
try {
  startWithWindows();
} catch (error) {
  log('⚠ Could not set the bot to start with Windows:', why(error));
}
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- MAAI ----------

async function maai(method, route, body) {
  try {
    const out = await askMaai(method, route, body);
    panel.maaiAt = Date.now();
    panel.maaiError = '';
    return out;
  } catch (error) {
    panel.maaiError = why(error);
    throw error;
  }
}
async function askMaai(method, route, body) {
  const res = await fetch(`${BASE}${route}`, {
    method,
    headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    // Waiting for commands holds the request open up to 25 s.
    signal: AbortSignal.timeout(45_000),
  });
  const text = await res.text();
  if (res.status === 401) fail(`MAAI refused the key ${KEY.slice(0, 9)}… It is not the newest one: only the last key made in the admin page works. Make a new key, then put it in .env.`);
  // Only the key check says "no key": a 404 elsewhere (an old command, a missing file) is an ordinary error.
  if (res.status === 404 && route === '/status') fail('MAAI has no device key now (it was disconnected, or erased because the Render disk is missing). Make a new key.');
  if (!res.ok) throw new Error(`MAAI ${res.status}: ${text.slice(0, 200)}`);
  return JSON.parse(text);
}

// ---------- WhatsApp ----------

/** A browser already on this computer (Chrome, then Edge), so nothing has to be downloaded. CHROME_PATH in .env wins. */
function findBrowser() {
  const local = process.env.LOCALAPPDATA ?? '';
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    local && path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  return candidates.find((p) => p && fs.existsSync(p));
}
const browser = findBrowser();
if (browser) log(`Using the browser at ${browser}`);

// The user's own WhatsApp number (MY_PHONE in .env, else remembered from the last time it was linked). With it,
// linking needs no QR: WhatsApp gives an 8-letter code that MAAI shows on the phone, typed in under
// WhatsApp → Linked devices → Link with phone number instead.
const ME_FILE = path.join(HERE, '.me');
const myPhone = (process.env.MY_PHONE || (fs.existsSync(ME_FILE) ? fs.readFileSync(ME_FILE, 'utf8') : '')).replace(/\D/g, '').replace(/^00/, '').replace(/^0(5\d{8})$/, '966$1');
const wa = new Client({
  authStrategy: new LocalAuth({ dataPath: path.join(HERE, '.wwebjs_auth') }),
  // Chrome's sandbox stays on (it shows content from strangers); it is only switched off on Linux, where Chrome
  // cannot start without it when run as root.
  puppeteer: { headless: true, args: process.platform === 'linux' ? ['--no-sandbox'] : [], ...(browser ? { executablePath: browser } : {}) },
  ...(myPhone.length >= 10 ? { pairWithPhoneNumber: { phoneNumber: myPhone, showNotification: true, intervalMs: 180_000 } } : {}),
});
/** Closes WhatsApp's hidden browser (at most 10 s), so the next start can open the same session. */
const closeWhatsApp = () => Promise.race([wa.destroy().catch(() => {}), new Promise((r) => setTimeout(r, 10_000))]);

/**
 * A hidden browser left open by an earlier run (the computer slept, the window was closed) still holds the
 * WhatsApp session, and the new one cannot open it. Only one bot runs at a time (.bot.lock), so any browser
 * using this bot's session folder is left over: close it. The user's own Chrome is not touched.
 */
function closeLeftoverBrowser() {
  if (process.platform !== 'win32') return;
  const folder = path.join(HERE, '.wwebjs_auth').toLowerCase().replace(/'/g, "''");
  const script = `Get-CimInstance Win32_Process -Filter "name='chrome.exe' or name='msedge.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.ToLower().Contains('${folder}') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; $_.ProcessId }`;
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: 20_000, windowsHide: true });
    const closed = out.split(/\s+/).filter(Boolean).length;
    if (closed) log(`Closed ${closed} leftover WhatsApp browser process(es) from an earlier run.`);
  } catch {}
}

/** Tells MAAI whether WhatsApp needs linking, so it can show the code (or say to scan the QR) on the phone. */
const tellLink = (body) => maai('POST', '/link', body).catch((error) => log('⚠ Could not tell MAAI about linking:', why(error)));

/** Messages waiting to be delivered (kept on disk so a restart loses nothing). */
const QUEUE_FILE = path.join(HERE, '.queue.json');
let queue = [];
try {
  queue = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf8'));
} catch {
  queue = [];
}
const keepQueue = () => writePrivate(QUEUE_FILE, JSON.stringify(queue.slice(-2000)));

const digits = (id) => String(id ?? '').split('@')[0].replace(/\D/g, '');

/** Which WhatsApp chat each number MAAI knows is (newer WhatsApp hides some numbers behind "@lid" ids), kept on disk. */
const CHATS_FILE = path.join(HERE, '.chats.json');
let chatOf = {};
try {
  chatOf = JSON.parse(fs.readFileSync(CHATS_FILE, 'utf8'));
} catch {
  chatOf = {};
}
const keepChats = () => writePrivate(CHATS_FILE, JSON.stringify(chatOf));

// Files made by older versions (or by hand) were open to other users of this computer: close them now.
for (const f of [QUEUE_FILE, CHATS_FILE, ME_FILE, LOCK, path.join(HERE, 'bot.mjs.bak'), path.join(HERE, 'bot.next.mjs')]) tighten(f);
for (const f of fs.readdirSync(HERE).filter((n) => n.startsWith('.env'))) {
  const file = path.join(HERE, f);
  try {
    if (process.platform !== 'win32' && fs.statSync(file).mode & 0o077) {
      tighten(file);
      log(`✓ ${f} held keys and was readable by other users of this computer: now for you only.`);
    }
  } catch {
    // Unreadable: leave it.
  }
}

/**
 * A WhatsApp Web call that never answers must not stop the bot's loops: after `ms` it fails with a clear error
 * (the call itself may still finish later; its result is then ignored).
 */
function withTimeout(promise, ms, what) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`WhatsApp did not answer (${what}) within ${Math.round(ms / 1000)} s`)), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** Never lets a slow or failing WhatsApp lookup lose the message itself. */
const tryGet = (fn) => Promise.race([Promise.resolve().then(fn), new Promise((r) => setTimeout(r, 5000))]).catch(() => undefined);

const MEDIA = new Set(['ptt', 'audio', 'image', 'video', 'document', 'sticker']);

/** What this bot itself sent lately, so its own messages are not taken for the user answering. */
const sentByBot = [];
const norm = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
function rememberSent(chatId, text) {
  sentByBot.push({ chatId, text: norm(text), at: Date.now() });
  while (sentByBot.length && Date.now() - sentByBot[0].at > 10 * 60_000) sentByBot.shift();
}
const isOurs = (chatId, text) => sentByBot.some((s) => s.chatId === chatId && s.text === norm(text));
const queued = new Set(queue.map((m) => m.id));

/** One WhatsApp message in the shape MAAI expects, or null for statuses, broadcasts and system notices. */
/** A WhatsApp id as text, whether WhatsApp Web gives a string or an id object. */
const idText = (x) => (typeof x === 'string' ? x : x?._serialized ?? (x?.user && x?.server ? `${x.user}@${x.server}` : ''));

/**
 * The real phone number behind a WhatsApp id. Newer WhatsApp often names a person by a hidden id ("…@lid")
 * instead of their number, and then the contact's "number" is that hidden id too: ask WhatsApp for the real
 * one, so MAAI sees the same number the user saved (the order number, contacts, replies). Kept per run.
 */
const realNumbers = new Map();
async function phoneOf(id, contact) {
  if (!id) return digits(contact?.number);
  if (id.endsWith('@c.us')) return digits(id);
  if (!id.endsWith('@lid')) return digits(contact?.number) || digits(id);
  if (!realNumbers.has(id)) {
    const [found] = (await tryGet(() => wa.getContactLidAndPhone([id]))) ?? [];
    const pn = found?.pn && found.pn.endsWith('@c.us') ? digits(found.pn) : '';
    if (pn) realNumbers.set(id, pn);
    else return digits(contact?.number) || digits(id);
  }
  return realNumbers.get(id);
}

async function toItem(msg, knownChat) {
  const chatId = idText(msg.fromMe ? msg.to : msg.from) || idText(msg.id?.remote);
  const body = typeof msg.body === 'string' ? msg.body : typeof msg._data?.body === 'string' ? msg._data.body : String(msg.caption ?? '');
  const messageId = idText(msg.id) || (msg.id?.id ? `${msg.fromMe ? 'true' : 'false'}_${chatId}_${msg.id.id}` : `${chatId}_${msg.timestamp ?? Date.now()}_${body.length}`);
  if (!chatId || msg.isStatus || msg.broadcast || /status@broadcast|@newsletter|@broadcast/.test(chatId)) return null;
  const media = msg.hasMedia || MEDIA.has(msg.type);
  if (!body && !media) return null;
  const group = chatId.endsWith('@g.us');
  if (msg.fromMe && group) return null;
  const chat = knownChat ?? (await tryGet(() => msg.getChat()));
  let phone = '';
  let from = '';
  if (msg.fromMe) {
    phone = await phoneOf(chatId, chatId.endsWith('@c.us') ? null : await tryGet(() => chat?.getContact()));
  } else {
    const contact = await tryGet(() => msg.getContact());
    const person = group ? idText(msg.author) : chatId;
    phone = await phoneOf(person, contact);
    from = contact?.pushname || contact?.name || msg._data?.notifyName || '';
    if (group) from = `${from || `+${phone}`} · ${chat?.name ?? 'Group'}`;
    // Replies go back to this exact chat, whatever form its id takes.
    if (!group && phone && chatOf[phone] !== chatId) {
      chatOf[phone] = chatId;
      keepChats();
    }
  }
  const isVoice = msg.type === 'ptt' || msg.type === 'audio';
  // A voice note from one person is written out here, on this computer (see "Voice notes" below); null when it cannot be.
  // What this person types tells which language their voice notes are in (see voiceLanguage).
  if (!msg.fromMe && !group && phone && body && !media) noteLanguage(typedIn, phone, body);
  const spoken = isVoice && !msg.fromMe && !group && phone ? await voiceText(msg, messageId, phone) : null;
  const heardText = spoken?.text ?? null;
  return {
    id: messageId,
    byMaai: (msg.fromMe && isOurs(chatId, body)) || undefined,
    channel: 'whatsapp',
    from: from || undefined,
    phone: phone || undefined,
    // A voice note that could not be written out is named, so MAAI can tell it from a photo or a file.
    text: (heardText || body || (isVoice ? '[A voice note]' : '')).slice(0, 4000),
    voice: heardText ? true : undefined,
    // Why a voice note could not be written out (a short code and the bot's own words), so MAAI can say so.
    voiceWhy: spoken && !heardText ? spoken.why : undefined,
    voiceDetail: spoken && !heardText && spoken.detail ? String(spoken.detail).slice(0, 120) : undefined,
    media: media || undefined,
    // What kind, so MAAI can ask for the ones it is allowed to read (a picture, a PDF).
    mediaType: media ? mediaKind(msg) : undefined,
    at: new Date((msg.timestamp || Date.now() / 1000) * 1000).toISOString(),
    group: group || undefined,
    fromMe: msg.fromMe || undefined,
  };
}

/** Every message this run has already heard of (by event, by the first read, or by the catch-up), so none is taken twice. */
const known = new Set();
function heard(id) {
  known.add(id);
  if (known.size > 6000) for (const old of [...known].slice(0, 1000)) known.delete(old);
}

function add(item) {
  if (item) heard(item.id);
  if (!item || queued.has(item.id)) return false;
  queued.add(item.id);
  queue.push(item);
  return true;
}

/**
 * When to deliver: a private message within a few seconds (several close together still go as one), anything
 * else (groups, your own messages) within two minutes. A later message never pushes an earlier delivery back.
 */
let soon;
let soonAt = Infinity;
const deliverSoon = (ms) => {
  const at = Date.now() + ms;
  if (at >= soonAt) return;
  clearTimeout(soon);
  soonAt = at;
  soon = setTimeout(() => {
    soonAt = Infinity;
    void sync();
  }, ms);
};

let qrTold = false;
wa.on('qr', (qr) => {
  panel.wa = 'link';
  console.log('\nOpen WhatsApp on the phone → Linked devices → Link a device, and scan this:\n');
  qrcode.generate(qr, { small: true });
  console.log('Tip: put MY_PHONE=9665XXXXXXXX in .env and MAAI shows you a code to type instead of scanning.\n');
  if (!qrTold) void tellLink({ qr: true });
  qrTold = true;
});
wa.on('code', (code) => {
  panel.wa = 'link';
  panel.code = code;
  const shown = `${code.slice(0, 4)}-${code.slice(4)}`;
  console.log(`\nWhatsApp needs linking. On the phone: WhatsApp → Linked devices → Link a device → Link with phone number instead, and type:\n\n    ${shown}\n\n(also shown in MAAI; a new code comes every 3 minutes)\n`);
  void tellLink({ code });
});
wa.on('authenticated', () => {
  panel.wa = 'linked';
  panel.code = '';
  log('WhatsApp linked.');
});
// A lost link is not the end: the watcher starts the bot again in 30 seconds, and if WhatsApp was signed out
// it asks for a new code (shown in MAAI) instead of stopping for good.
wa.on('auth_failure', (m) => {
  panel.wa = 'lost';
  log(`⚠ WhatsApp sign-in failed (${m}). Starting again to link anew…`);
  void closeWhatsApp().finally(() => process.exit(2));
});
wa.on('disconnected', (reason) => {
  panel.wa = 'lost';
  log(`⚠ WhatsApp disconnected (${reason}). Starting again in 30 seconds…`);
  void Promise.all([tellLink({ lost: String(reason).slice(0, 60) }), closeWhatsApp()]).finally(() => process.exit(2));
});

// Every new message in every chat, including the user's own (those only tell MAAI the chat is answered).
// "message" (incoming only) is listened to as well: some WhatsApp Web versions fire only one of the two.
wa.on('message', (msg) => void onMessage(msg));
wa.on('message_create', (msg) => void onMessage(msg));
// ---------- Voice orders ----------

/** The user's order number, as MAAI says on every delivery: only its voice notes are sent to MAAI as audio. */
let orderPhone = '';
const voiceSent = new Set();
/** Longest voice note sent (about 3 minutes): longer ones get a note back instead. */
const MAX_VOICE_BYTES = 3 * 1024 * 1024;

/** A voice note from the order number goes to MAAI as audio, to be written out and carried out as an order. */
/**
 * Downloads and decrypts a WhatsApp voice note (or other media) straight from WhatsApp's media servers, the
 * documented way (HKDF-SHA256 on the message's media key, AES-256-CBC, a 10-byte HMAC check), without going
 * through WhatsApp Web's own code, which the library cannot always call ("r" errors when they change).
 */
const MEDIA_INFO = { ptt: 'WhatsApp Audio Keys', audio: 'WhatsApp Audio Keys', image: 'WhatsApp Image Keys', video: 'WhatsApp Video Keys', document: 'WhatsApp Document Keys' };
async function downloadDirect(m) {
  const mediaKey = m.mediaKey ?? m._data?.mediaKey;
  const directPath = m._data?.directPath ?? m.directPath;
  if (!mediaKey || !directPath) throw new Error('no-media-key');
  const keys = Buffer.from(crypto.hkdfSync('sha256', Buffer.from(mediaKey, 'base64'), Buffer.alloc(0), MEDIA_INFO[m.type] ?? MEDIA_INFO.ptt, 112));
  const iv = keys.subarray(0, 16);
  const res = await fetch(`https://mmg.whatsapp.net${directPath}`, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`media-server-${res.status}`);
  const encrypted = Buffer.from(await res.arrayBuffer());
  const body = encrypted.subarray(0, -10);
  const mac = crypto.createHmac('sha256', keys.subarray(48, 80)).update(iv).update(body).digest().subarray(0, 10);
  if (!mac.equals(encrypted.subarray(-10))) throw new Error('media-check-failed');
  const decipher = crypto.createDecipheriv('aes-256-cbc', keys.subarray(16, 48), iv);
  return Buffer.concat([decipher.update(body), decipher.final()]);
}

// ---------- Voice notes, written out on this computer ----------
// Free and private: the recording never leaves this computer. A small speech model (Whisper) is downloaded once
// (about 250 MB) and run here. The two packages it needs are installed the first time a voice note arrives.

// VOICE-START (pure helpers, run by MAAI's tests)
const VOICE_PER_PERSON_DAY = 10;
const VOICE_PER_DAY = 60;
/** Only a voice note that just arrived is written out (not the day of history read at start-up). */
const VOICE_FRESH_MS = 15 * 60_000;

/** What kind of attachment a WhatsApp message carries. */
function mediaKind(msg) {
  if (msg.type === 'ptt' || msg.type === 'audio') return 'voice';
  if (msg.type === 'image') return 'image';
  const mime = String(msg._data?.mimetype ?? msg.mimetype ?? '').toLowerCase();
  if (msg.type === 'document' && mime === 'application/pdf') return 'pdf';
  return 'other';
}

/** One channel at 16,000 samples a second, which is what the speech model reads. */
function to16k(channels, rate) {
  const n = channels[0]?.length ?? 0;
  const mono = new Float32Array(n);
  for (const c of channels) for (let i = 0; i < n; i++) mono[i] += c[i] / channels.length;
  if (rate === 16000) return mono;
  const out = new Float32Array(Math.floor((n * 16000) / rate));
  const step = rate / 16000;
  for (let i = 0; i < out.length; i++) {
    // The mean of the samples each new one stands for (a plain low-pass, enough for speech).
    const from = Math.floor(i * step);
    const to = Math.min(n, Math.max(from + 1, Math.floor((i + 1) * step)));
    let sum = 0;
    for (let j = from; j < to; j++) sum += mono[j];
    out[i] = sum / (to - from);
  }
  return out;
}

/** Whether one more voice note from this person may be written out today. `used` is { day, total, by: {phone: n} }. */
function voiceAllowed(used, phone, day) {
  if (used.day !== day) Object.assign(used, { day, total: 0, by: {} });
  if (used.total >= VOICE_PER_DAY || (used.by[phone] ?? 0) >= VOICE_PER_PERSON_DAY) return false;
  used.total += 1;
  used.by[phone] = (used.by[phone] ?? 0) + 1;
  return true;
}

/**
 * Remembers which language a person types in. The speech model otherwise guesses one language from the first
 * seconds of each note, and a short or mixed note is often guessed wrong (Arabic written as English nonsense).
 */
function noteLanguage(typed, phone, text) {
  if (/[\u0600-\u06FF]/.test(text)) typed[phone] = 'arabic';
  else if (/[A-Za-z]{3,}/.test(text)) typed[phone] = 'english';
}

/** The language a person's voice note is written out in: the one they type in, else English if MAAI says so, else Arabic. */
function voiceLanguage(typed, english, phone) {
  return typed[phone] ?? (english.has(phone) ? 'english' : 'arabic');
}

/** The sound of a recording the MAAI app made (a plain WAV: one channel, 16-bit, 16,000 a second), or null. */
function wavSamples(bytes) {
  const text = (from, to) => String.fromCharCode(...bytes.subarray(from, to));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 44 || text(0, 4) !== 'RIFF' || text(8, 12) !== 'WAVE') return null;
  let at = 12;
  let ok = false;
  while (at + 8 <= bytes.length) {
    const name = text(at, at + 4);
    const size = view.getUint32(at + 4, true);
    if (name === 'fmt ') ok = view.getUint16(at + 8, true) === 1 && view.getUint16(at + 10, true) === 1 && view.getUint32(at + 12, true) === 16000 && view.getUint16(at + 22, true) === 16;
    if (name === 'data') {
      if (!ok) return null;
      const n = Math.floor(Math.min(size, bytes.length - at - 8) / 2);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = view.getInt16(at + 8 + i * 2, true) / 32768;
      return out;
    }
    at += 8 + size + (size % 2);
  }
  return null;
}
// VOICE-END

const STT_PACKAGES = ['@huggingface/transformers@4.3.2', 'ogg-opus-decoder@1.7.5'];
const STT_MODEL = process.env.VOICE_MODEL || 'onnx-community/whisper-small';
/** 'off' (VOICE_TEXT=off in .env, or it could not be set up), 'installing', or the loaded { decode, hear }. */
let stt = /^(off|0|no)$/i.test(process.env.VOICE_TEXT ?? '') ? 'off' : null;
let sttLoading = null;
/** For MAAI's log and the Inbox: where voice notes stand on this computer, and the last thing that went wrong. */
const voiceReport = { state: stt === 'off' ? 'off' : 'idle', detail: stt === 'off' ? 'VOICE_TEXT=off in .env' : '', wrote: 0, failed: 0 };
const voiceFailed = (state, detail) => Object.assign(voiceReport, { state, detail: String(detail ?? '').replace(/\s+/g, ' ').slice(0, 160) });

async function loadStt() {
  if (stt) return stt;
  sttLoading ??= (async () => {
    let parts;
    try {
      parts = [await import('@huggingface/transformers'), await import('ogg-opus-decoder')];
    } catch (missing) {
      // First time: install the two packages beside the bot (a few minutes), then use them from the next voice note on.
      if (stt !== 'installing') {
        stt = 'installing';
        voiceFailed('installing', why(missing));
        log('Setting up voice notes (installing two packages, a few minutes; voice notes are passed on unread until then)…');
        let last = '';
        const npm = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--no-save', '--no-audit', '--no-fund', ...STT_PACKAGES], { cwd: HERE, stdio: ['ignore', 'ignore', 'pipe'], shell: process.platform === 'win32' });
        npm.stderr?.on('data', (chunk) => (last = `${last}${chunk}`.slice(-400)));
        npm.on('error', (error) => {
          stt = 'off';
          voiceFailed('off', `npm could not be started: ${why(error)}`);
          log('⚠ Could not install the voice packages (is npm installed?). Voice notes stay unread.');
        });
        npm.on('exit', (code) => {
          stt = code === 0 ? null : 'off';
          if (code === 0) voiceFailed('idle', '');
          else voiceFailed('off', `npm install failed (${code}): ${last.trim().split('\n').pop() ?? ''}`);
          log(code === 0 ? 'Voice packages installed. The next voice note will be written out.' : `⚠ Installing the voice packages failed. Voice notes stay unread. ${last.trim().split('\n').pop() ?? ''}`);
        });
      }
      return stt;
    }
    try {
      const [{ pipeline }, { OggOpusDecoder }] = parts;
      voiceFailed('loading', 'downloading or loading the speech model');
      log('Loading the speech model (the first time it is downloaded, about 250 MB)…');
      const hear = await pipeline('automatic-speech-recognition', STT_MODEL, { dtype: 'q8' });
      const decode = async (bytes) => {
        const decoder = new OggOpusDecoder();
        await decoder.ready;
        try {
          return await decoder.decodeFile(new Uint8Array(bytes));
        } finally {
          decoder.free();
        }
      };
      stt = { decode, hear };
      voiceFailed('ready', '');
      log('Voice notes will be written out on this computer.');
    } catch (error) {
      // No internet for the model right now, or too little memory: try again at the next voice note, not for ever.
      voiceFailed('model', why(error));
      log(`⚠ The speech model could not be loaded (${why(error)}).`);
    }
    return stt;
  })().finally(() => {
    sttLoading = null;
  });
  return sttLoading;
}

/**
 * What the user said to the assistant in the MAAI app: MAAI gives the recording's id, the bot fetches the sound,
 * writes it out with the same speech model as voice notes, and sends the words back. Nothing is kept.
 */
async function hearApp(id) {
  const say = (body) => maai('POST', '/stt', { id, ...body });
  const began = Date.now();
  try {
    const ready = stt === 'off' ? null : await loadStt();
    if (!ready || typeof ready === 'string') {
      await say({ why: 'not-ready' });
      return { ok: false, output: `The speech model is not ready (${voiceReport.state}).` };
    }
    const res = await fetch(`${BASE}/stt?${new URLSearchParams({ id })}`, { headers: { authorization: `Bearer ${KEY}` }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return { ok: false, output: `MAAI answered ${res.status} for the recording.` };
    const samples = wavSamples(new Uint8Array(await res.arrayBuffer()));
    if (!samples?.length) {
      await say({ why: 'empty' });
      return { ok: false, output: 'The recording was not a sound MAAI\'s app makes.' };
    }
    const language = res.headers.get('x-maai-lang') === 'en' ? 'english' : 'arabic';
    // In line with the voice notes: the model uses the whole processor.
    const job = voiceLine.then(() => withTimeout(ready.hear(samples, { chunk_length_s: 30, return_timestamps: false, language, task: 'transcribe' }), 40_000, 'writing out what was said'));
    voiceLine = job.then(() => {}, () => {}); // a failure here does not stop the line for the next one
    const out = await job;
    const text = String(out?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 2000);
    await say(text ? { text } : { why: 'empty' });
    return { ok: Boolean(text), output: `Wrote out ${Math.round(samples.length / 16000)} s said in the app (${Date.now() - began} ms).` };
  } catch (error) {
    await say({ why: 'error' }).catch(() => {});
    return { ok: false, output: `Could not write out what was said in the app (${why(error)}).` };
  }
}

/** The bytes of a message's attachment, straight from WhatsApp's media servers first, the library's way second. */
async function fetchMedia(msg, msgId, maxBytes) {
  let reason = 'download';
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (attempt > 1) await pause(attempt * 2000);
    const fresh = (msgId && (await tryGet(() => wa.getMessageById(msgId)))) || msg;
    if (!fresh?.hasMedia) {
      reason = 'no-media-yet';
      continue;
    }
    const direct = await downloadDirect(fresh).catch((error) => error);
    if (Buffer.isBuffer(direct) && direct.length) return direct.length > maxBytes ? { reason: 'too-big' } : { data: direct };
    const media = await Promise.race([fresh.downloadMedia().catch((error) => ({ error })), pause(30_000).then(() => ({ error: new Error('timeout') }))]);
    if (media?.data) {
      const data = Buffer.from(media.data, 'base64');
      return data.length > maxBytes ? { reason: 'too-big' } : { data };
    }
    reason = `no-data-${why(direct).replace(/[^\w-]+/g, '-').slice(0, 30)}`;
  }
  return { reason };
}

const voiceUsed = { day: '', total: 0, by: {} };
/** phone → the language they last typed in; and the numbers MAAI knows write English (team members set so). */
const typedIn = {};
let englishPhones = new Set();
/** Each voice note is written out once, however many times WhatsApp reports it: id → the text (or null). */
const voiceTexts = new Map();
/** One at a time: the model uses the whole processor. */
let voiceLine = Promise.resolve();

/** How long a message waits for its voice note to be written out before it goes on without the words. */
const VOICE_WAIT_MS = 120_000;

/** Resolves with { text } or, when it could not be written out, { why, detail }: a short code and the bot's own words. */
function voiceText(msg, id, phone) {
  if (voiceTexts.has(id)) return voiceTexts.get(id);
  const age = Date.now() - (msg.timestamp || 0) * 1000;
  if (stt === 'off') return Promise.resolve({ why: 'off', detail: voiceReport.detail });
  if (age > VOICE_FRESH_MS) return Promise.resolve({ why: 'old' });
  const work = (voiceLine = voiceLine.then(async () => {
    try {
      const ready = await loadStt();
      if (!ready || typeof ready === 'string') return { why: voiceReport.state === 'idle' ? 'installing' : voiceReport.state, detail: voiceReport.detail };
      if (!voiceAllowed(voiceUsed, phone, new Date().toISOString().slice(0, 10))) {
        log(`A voice note from +${phone} is passed on unread (today's limit is reached).`);
        return { why: 'limit' };
      }
      const got = await fetchMedia(msg, idText(msg.id), MAX_VOICE_BYTES);
      if (!got.data) return log(`⚠ A voice note could not be read (${got.reason}).`), { why: got.reason === 'too-big' ? 'too-long' : 'no-file', detail: got.reason };
      const sound = await ready.decode(got.data);
      const samples = to16k(sound.channelData, sound.sampleRate);
      if (!samples.length) return { why: 'empty', detail: 'no sound decoded' };
      // One language is given, not guessed. English words inside Arabic speech are put right by MAAI afterwards.
      const out = await withTimeout(ready.hear(samples, { chunk_length_s: 30, return_timestamps: false, language: voiceLanguage(typedIn, englishPhones, phone), task: 'transcribe' }), 180_000, 'writing out a voice note');
      const text = String(out?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 4000);
      if (!text) return { why: 'empty' };
      log(`Wrote out a voice note from +${phone} (${Math.round(samples.length / 16000)} s).`);
      return { text };
    } catch (error) {
      log(`⚠ A voice note could not be written out (${why(error)}).`);
      return { why: 'error', detail: why(error) };
    }
  }).then((result) => {
    if (result.text) voiceReport.wrote += 1;
    else voiceReport.failed += 1;
    return result;
  }));
  // The message is not held back for ever by a slow first download: after two minutes it goes on without the words.
  const job = Promise.race([work, pause(VOICE_WAIT_MS).then(() => ({ why: 'timeout', detail: voiceReport.detail }))]);
  voiceTexts.set(id, job);
  if (voiceTexts.size > 500) voiceTexts.delete(voiceTexts.keys().next().value);
  return job;
}

/** MAAI asked for a picture or a PDF it is allowed to read: the file goes to it as raw bytes. */
const MAX_MEDIA_BYTES = 4 * 1024 * 1024 - 4096;
async function sendMedia(messageId) {
  const msg = await tryGet(() => wa.getMessageById(messageId));
  if (!msg) throw new Error('That message is no longer on this device.');
  const kind = mediaKind(msg);
  if (kind !== 'image' && kind !== 'pdf') throw new Error('Only a picture or a PDF can be passed on.');
  if (msg.fromMe || String(idText(msg.from)).endsWith('@g.us')) throw new Error('Only a private message from someone else.');
  const got = await fetchMedia(msg, messageId, MAX_MEDIA_BYTES);
  if (!got.data) throw new Error(`Could not get the file (${got.reason}).`);
  const res = await fetch(`${BASE}/media?${new URLSearchParams({ id: messageId, kind })}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/octet-stream' },
    body: got.data,
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`MAAI answered ${res.status}`);
  return { ok: true, output: `Passed on a ${kind} (${Math.round(got.data.length / 1024)} KB).` };
}

async function sendVoice(msg, item) {
  if (voiceSent.has(item.id)) return;
  voiceSent.add(item.id); // the same note arrives through two events: claim it now, give it back if it fails
  // The message as it first arrives often lacks its media details yet (then the library returns nothing
  // without trying), so each try reads the message afresh. Up to 4 tries, 30 seconds each.
  let audio = null;
  let reason = 'download';
  const msgId = idText(msg.id);
  for (let attempt = 1; attempt <= 4 && !audio?.length; attempt++) {
    if (attempt > 1) await pause(attempt * 3000);
    const fresh = (msgId && (await tryGet(() => wa.getMessageById(msgId)))) || msg;
    if (!fresh.hasMedia) {
      reason = 'no-media-yet';
      continue;
    }
    // First straight from WhatsApp's media servers; the library's own way only if that fails.
    const direct = await downloadDirect(fresh).catch((error) => error);
    if (Buffer.isBuffer(direct) && direct.length) {
      audio = direct;
      break;
    }
    reason = `direct-${why(direct).replace(/[^\w-]+/g, '-').slice(0, 30)}`;
    const media = await Promise.race([
      fresh.downloadMedia().catch((error) => ({ error })),
      pause(30_000).then(() => ({ error: new Error('timeout') })),
    ]);
    if (media?.data) audio = Buffer.from(media.data, 'base64');
    else reason += media?.error ? `-lib-${why(media.error).replace(/[^\w-]+/g, '-').slice(0, 20)}` : '-lib-none';
  }
  const query = (extra) => new URLSearchParams({ id: item.id, at: item.at, phone: item.phone, ...extra });
  const post = (params, body) =>
    fetch(`${BASE}/voice?${query(params)}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${KEY}`, 'content-type': 'audio/ogg' },
      body,
      signal: AbortSignal.timeout(60_000),
    }).catch((e) => e);
  // What went wrong is told to MAAI, which answers the user on WhatsApp (so a voice order never just vanishes).
  if (!audio?.length || audio.length > MAX_VOICE_BYTES) {
    if (audio?.length) reason = 'too-long';
    log(reason === 'too-long' ? '⚠ A voice order was too long (over about 3 minutes).' : `⚠ WhatsApp did not hand over a voice order (${reason}).`);
    await post({ failed: reason }, Buffer.alloc(0));
    if (reason !== 'too-long') voiceSent.delete(item.id);
    return;
  }
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await post({}, audio);
    if (!(res instanceof Error) && res.ok) return log('Voice order sent to MAAI.');
    log(`⚠ Could not send a voice order to MAAI (${res instanceof Error ? why(res) : res.status})${attempt < 3 ? '; trying again…' : '.'}`);
    if (attempt < 3) await pause(attempt * 10_000);
  }
  voiceSent.delete(item.id);
  // MAAI cannot be reached: say so on WhatsApp straight from here.
  const notice = '🤖 MAAI\nما قدرت أوصل رسالتك الصوتية لـ MAAI. أرسلها مرة ثانية بعد قليل أو اكتبها.\nCould not pass your voice note to MAAI. Send it again in a moment, or type it.';
  rememberSent(msg.from, notice);
  await withTimeout(wa.sendMessage(msg.from, notice), 45_000, 'sending a notice').catch(() => {});
}

async function onMessage(msg) {
  try {
    const item = await toItem(msg);
    if (item) heard(item.id);
    // A voice order that was written out here goes on like a typed one; otherwise the recording goes to MAAI as before.
    if (item && !item.voice && orderPhone && item.phone === orderPhone && !item.fromMe && !item.group && (msg.type === 'ptt' || msg.type === 'audio')) {
      await sendVoice(msg, item);
      return;
    }
    if (!item) {
      if (!msg.fromMe && process.env.DEBUG) log(`Skipped a "${msg.type}" message from ${msg.from}.`);
      return;
    }
    if (!add(item)) return;
    keepQueue();
    if (item.byMaai) return;
    if (!item.fromMe && !item.group) log(`New message from ${item.from ?? `+${item.phone}`}: sending to MAAI now.`);
    deliverSoon(!item.fromMe && !item.group ? 3000 : 120_000);
  } catch (error) {
    log('⚠ Could not read a message:', why(error));
  }
}

/** The phone's saved contacts (names and numbers only), so the assistant can find people by name. Once a day. */
async function shareContacts() {
  const all = await withTimeout(wa.getContacts(), 60_000, 'reading contacts');
  const contacts = all
    .filter((c) => c.isMyContact && !c.isGroup && !c.isMe && (c.number || c.id?.user))
    .map((c) => ({ name: c.name || c.pushname || '', phone: digits(c.number || c.id.user) }))
    .filter((c) => c.name && c.phone.length >= 8)
    .slice(0, 5000);
  // Right after linking WhatsApp Web may not have loaded the contacts yet: an empty list would replace the saved one.
  if (!contacts.length) return log('Contacts not loaded yet; keeping the list MAAI has.');
  const out = await maai('POST', '/contacts', { contacts });
  log(`Shared ${out.kept} contacts with MAAI (names and numbers only).`);
}

/** The last day of chats, read once when the bot starts, so MAAI also sees what arrived before (repeats are ignored by MAAI). */
const BACKFILL_HOURS = Math.max(1, Number(process.env.BACKFILL_HOURS) || 24);
/**
 * A safety net under the live events. Some WhatsApp Web versions stop telling the bot about new messages; they then
 * reached MAAI only with the hourly delivery, and its replies went out up to an hour late. Every minute, chats with
 * something new in the last ten minutes are read again, and anything the events missed is handled as if it had
 * just arrived (a private message still goes to MAAI within seconds).
 */
let catching = false;
async function catchUp() {
  if (catching) return;
  catching = true;
  try {
    const all = await Promise.race([wa.getChats(), pause(20_000).then(() => Promise.reject(new Error('took too long')))]);
    const since = Date.now() / 1000 - 10 * 60;
    let found = 0;
    for (const chat of all.filter((c) => (c.timestamp ?? 0) >= since && !/@broadcast|@newsletter/.test(c.id?._serialized ?? '')).slice(0, 20)) {
      const messages = await tryGet(() => chat.fetchMessages({ limit: 5 }));
      for (const msg of messages ?? []) {
        if ((msg.timestamp ?? 0) < since) continue;
        const item = await toItem(msg, chat).catch(() => null);
        if (!item || known.has(item.id)) continue;
        found += 1;
        await onMessage(msg);
      }
    }
    if (found) log(`Caught ${found} message(s) the live feed missed.`);
  } catch (error) {
    if (process.env.DEBUG) log('Catch-up skipped:', why(error));
  } finally {
    catching = false;
  }
}

async function backfill() {
  // Right after linking, WhatsApp Web is still loading the chats: wait, and try again a few times.
  let all;
  for (const wait of [10_000, 30_000, 60_000, 120_000]) {
    await pause(wait);
    try {
      all = await Promise.race([wa.getChats(), pause(60_000).then(() => Promise.reject(new Error('took too long')))]);
      break;
    } catch (error) {
      log(`Recent chats not ready yet (${why(error)}); trying again…`);
    }
  }
  if (!all) throw new Error('WhatsApp Web did not give the chat list. New messages still come through.');
  const since = Date.now() / 1000 - BACKFILL_HOURS * 3600;
  const chats = all.filter((c) => (c.timestamp ?? 0) >= since && !/@broadcast|@newsletter/.test(c.id?._serialized ?? '')).slice(0, 60);
  let found = 0;
  for (const chat of chats) {
    const messages = await tryGet(() => chat.fetchMessages({ limit: 15 }));
    for (const msg of messages ?? []) {
      if ((msg.timestamp ?? 0) < since) continue;
      if (add(await toItem(msg, chat).catch(() => null))) found += 1;
    }
  }
  keepQueue();
  log(`Read the last ${BACKFILL_HOURS} hours: ${found} message(s) in ${chats.length} chat(s).`);
}

// ---------- Commands from MAAI ----------

/** xAI's own explanation of a refused request, in one line. */
async function xaiError(res) {
  const body = await res.json().catch(() => ({}));
  const said = typeof body.error === 'string' ? body.error : body.error?.message ?? body.message ?? body.detail ?? '';
  const hint =
    res.status === 401 || res.status === 403 || /api key|unauthori[sz]ed|permission/i.test(said)
      ? ' Check XAI_API_KEY in .env (from console.x.ai → API Keys; it starts with "xai-"), and that the key has credit and model access.'
      : res.status === 404 || /model/i.test(said)
        ? ' The model is not available to this key: remove GROK_MODEL from .env and the bot picks one itself.'
        : res.status === 429
          ? ' Out of credit or too many requests: check console.x.ai → Billing.'
          : '';
  return `Grok refused (${res.status})${said ? `: ${String(said).slice(0, 200).replace(/[.\s]+$/, '')}` : ''}.${hint}`;
}

/**
 * At start: checks the xAI key and finds a model it can use, so a wrong key or model shows up straight away in
 * this window instead of only when a task fails.
 */
let lastGrokCheck = 0;
async function checkGrok() {
  lastGrokCheck = Date.now();
  if (!XAI_KEY) return log('Grok: no XAI_API_KEY in .env, so approved tasks are answered "not set up". (Optional.)');
  if (!XAI_KEY.startsWith('xai-')) log('⚠ Grok: XAI_API_KEY does not start with "xai-": check it was copied whole from console.x.ai.');
  const res = await fetch(`${XAI_BASE}/models`, { headers: { authorization: `Bearer ${XAI_KEY}` }, signal: AbortSignal.timeout(20_000) }).catch((e) => e);
  if (res instanceof Error) return log(`⚠ Grok: could not reach api.x.ai (${why(res)}). A firewall at work may block it.`);
  if (!res.ok) return log(`⚠ ${await xaiError(res)}`);
  const ids = ((await res.json().catch(() => ({}))).data ?? []).map((m) => m.id).filter((id) => typeof id === 'string');
  const chat = ids.filter((id) => /^grok/i.test(id) && !/image|vision|imagine|embed/i.test(id));
  if (grokModel && !ids.includes(grokModel)) {
    log(`⚠ Grok: model "${grokModel}" is not offered to this key; using another.`);
    grokModel = '';
  }
  // The main models are numbered (grok-4, grok-4.1…): the newest of those, a full one before a "mini" or
  // "fast" one; special-purpose models (code, build…) only if there is nothing else.
  const version = (id) => Number(/^grok-(\d+(?:\.\d+)?)/i.exec(id)?.[1] ?? -1);
  const lighter = (id) => /mini|fast|lite/i.test(id);
  const numbered = chat.filter((id) => version(id) >= 0 && !/code|build/i.test(id));
  const ranked = numbered.sort((a, b) => version(b) - version(a) || Number(lighter(a)) - Number(lighter(b)) || a.length - b.length);
  if (!grokModel) grokModel = ranked[0] ?? chat[0] ?? '';
  log(grokModel ? `Grok ready: key accepted, model ${grokModel}.` : `⚠ Grok: the key works but offers no chat model (${ids.length} models).`);
}

async function grok(task) {
  if (!XAI_KEY) return { ok: false, output: 'No XAI_API_KEY on the device, so Grok cannot carry out tasks.' };
  // A failed start check is tried again at most every 10 minutes, not before every task.
  if (!grokModel && Date.now() - lastGrokCheck > 10 * 60_000) await checkGrok().catch(() => {});
  const res = await fetch(`${XAI_BASE}/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${XAI_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: grokModel || 'grok-4',
      messages: [
        { role: 'system', content: "You are the user's device assistant. Carry out the task in writing (answer, draft, summary, plan). You cannot run programs, open files or send anything; if the task needs that, say exactly what the user should do. Be brief." },
        { role: 'user', content: task },
      ],
    }),
    signal: AbortSignal.timeout(120_000),
  }).catch((e) => e);
  if (res instanceof Error) return { ok: false, output: `Could not reach Grok (${why(res)}).` };
  if (!res.ok) return { ok: false, output: await xaiError(res) };
  const data = await res.json();
  const text = String(data.choices?.[0]?.message?.content ?? '').trim();
  return text ? { ok: true, output: text.slice(0, 4000) } : { ok: false, output: 'Grok answered with nothing.' };
}

// ---------- Actions on this computer (each one approved by the user in MAAI) ----------

const HOME = os.homedir();
/**
 * The only folders the bot opens or sends files from: ALLOWED_FOLDERS in .env (separated by ";"), else
 * Documents, Desktop and Downloads (also the OneDrive copies Windows often uses instead).
 */
const ALLOWED = [
  ...new Set(
    (process.env.ALLOWED_FOLDERS
      ? process.env.ALLOWED_FOLDERS.split(';')
      : ['Documents', 'Desktop', 'Downloads'].flatMap((f) => [path.join(HOME, f), path.join(HOME, 'OneDrive', f)])
    )
      .map((f) => f.trim().replace(/^~(?=$|[\\/])/, HOME))
      .filter((f) => f && fs.existsSync(f))
      .map((f) => fs.realpathSync(path.resolve(f))),
  ),
];
// GUARDS-START (pure checks: device-bot/guards.test.ts runs this block on its own; keep it free of other names)
/** Files the bot opens: documents, pictures, sound and video only (anything else could run something). Old Office formats (.doc .xls .ppt) can carry macros, so only the new ones are here. */
const OPENABLE = /\.(pdf|docx|xlsx|pptx|odt|ods|odp|rtf|txt|csv|md|png|jpe?g|gif|webp|heic|bmp|tiff?|mp3|m4a|wav|ogg|mp4|mov|avi|mkv|zip)$/i;
/** Network shares and device paths: never touched (even checking them can send the Windows sign-in to another machine). */
const FAR_AWAY = /^(\\\\|\/\/|\\\\\?\\|\\\\\.\\)/;
/** Files that would run something when opened (programs, scripts, installers, macro-capable Office files): never opened, and named in the refusal. */
const RUNNABLE = /\.(exe|com|bat|cmd|ps1|ps1xml|psc1|psm1|psd1|vbs|vbe|vb|js|jse|mjs|cjs|wsf|wsh|ws|wsc|sct|msi|msp|msix|msixbundle|appx|appxbundle|scr|pif|lnk|url|reg|hta|cpl|jar|appref-ms|application|gadget|msc|inf|scf|sh|bash|zsh|csh|ksh|fish|app|command|workflow|py|pyw|rb|pl|php|lua|iso|img|vhd|vhdx|dmg|pkg|mpkg|deb|rpm|apk|dll|sys|ocx|chm|diagcab|settingcontent-ms|library-ms|search-ms|doc|dot|dotm|docm|xls|xlt|xlsm|xlsb|xlam|ppt|pot|pptm|potm|ppam|ppsm|sldm|slk|one)$/i;
/** Folders that are really programs (macOS bundles and the like): "open" would start them. */
const PROGRAM_FOLDER = /\.(app|bundle|pkg|mpkg|framework|plugin|kext|xpc|prefpane|saver|action|workflow|wdgt|component|appex|appimage)$/i;

/** True when the name or any folder on the way to it is a program or a program folder. */
function isProgramPath(file) {
  const parts = String(file).split(/[\\/]+/).filter(Boolean);
  return parts.some((part) => PROGRAM_FOLDER.test(part)) || RUNNABLE.test(parts[parts.length - 1] ?? '');
}

/** Addresses that only mean something on this computer or its own network (router pages, local services). */
function isPrivateHost(hostname) {
  const host = String(hostname).toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return true;
  if (host === 'localhost' || /\.(localhost|local|internal|lan|home|home\.arpa|corp|intranet)$/.test(host)) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 192 && b === 0 && Number(v4[3]) === 0);
  }
  if (host.includes(':')) {
    // IPv6. An IPv4 address inside one ("::ffff:7f00:1", which the URL parser writes in hex) is judged as that IPv4 address.
    const mapped = /^(?:0{0,4}:){0,5}(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
    if (mapped && /^(?:0{0,4}:){0,5}ffff:/.test(host)) {
      const hi = parseInt(mapped[1], 16);
      const lo = parseInt(mapped[2], 16);
      return isPrivateHost(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    if (host === '::' || host === '::1') return true;
    const first = parseInt(host.split(':')[0] || '0', 16);
    return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00;
  }
  // A name with no dot ("router", "nas") only exists on a local network.
  return !host.includes('.');
}

/** The address to open, or an error saying why not: only public http(s) sites, never one that hides its real host in a login part. */
function checkOpenUrl(target) {
  let url;
  try {
    url = new URL(String(target).trim());
  } catch {
    throw new Error('That is not a web address.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Only web links are opened.');
  if (url.username || url.password) throw new Error('Links with a user name or password in them are not opened.');
  if (isPrivateHost(url.hostname)) throw new Error('Addresses on this computer or its own network are not opened.');
  return url.href;
}

/** A phone number as WhatsApp wants it: 7 to 15 digits, nothing else. */
const isPhone = (phone) => typeof phone === 'string' && /^\d{7,15}$/.test(phone);

/** A picture sent with a reply (the courier's door photo): pictures only, small, and only from where the user allowed. */
const ATTACHMENT_IMAGE = /\.(jpe?g|png|webp)$/i;
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
/** Why this file may not be attached, or '' when it may. `isAllowed` says whether its real (symlink-free) path is inside an allowed folder. */
function attachmentProblem(file, size, isAllowed) {
  if (typeof file !== 'string' || !file || file.length > 400 || /[\u0000-\u001f]/.test(file) || file.split(/[\\/]+/).includes('..')) return 'that is not a plain file path';
  if (!ATTACHMENT_IMAGE.test(file)) return 'only jpg, jpeg, png or webp pictures are attached';
  if (!isAllowed(file)) return 'the picture is outside the folders the bot may use';
  if (!Number.isFinite(size) || size <= 0 || size > MAX_ATTACHMENT_BYTES) return 'the picture is empty or larger than 5 MB';
  return '';
}
// GUARDS-END
const MAX_FILE_MB = 60;

const within = (root, file) => {
  const rel = path.relative(root, file);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};
const inside = (file) => ALLOWED.some((root) => within(root, file));
/** "Documents\\Reports\\q4.pdf": where a file is, without the rest of the computer's paths. */
const shown = (file) => {
  const root = ALLOWED.find((r) => within(r, file));
  return root ? path.join(path.basename(root), path.relative(root, file)) : path.basename(file);
};

/** Files and folders under the allowed folders whose name matches, exact names first (a few levels deep, hidden folders skipped). */
async function search(name) {
  const want = name.toLowerCase();
  const exact = [];
  const partial = [];
  let seen = 0;
  const queue = ALLOWED.map((dir) => ({ dir, depth: 0 }));
  while (queue.length && seen < 30_000 && exact.length < 10) {
    const { dir, depth } = queue.shift();
    const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      seen++;
      if (e.name.startsWith('.') || e.name === 'node_modules' || e.isSymbolicLink()) continue;
      const full = path.join(dir, e.name);
      const lower = e.name.toLowerCase();
      if (lower === want || lower.replace(/\.[^.]+$/, '') === want) exact.push(full);
      else if (lower.includes(want)) partial.push(full);
      if (e.isDirectory() && depth < 5) queue.push({ dir: full, depth: depth + 1 });
    }
  }
  return exact.length ? exact : partial;
}

/** The one file or folder the user meant, inside the allowed folders, or an error saying what to do. */
async function findTarget(target) {
  const given = target.trim().replace(/^["']|["']$/g, '').replace(/^~(?=$|[\\/])/, HOME);
  if (FAR_AWAY.test(given)) throw new Error('Network and device paths are not used. Name a file in your allowed folders.');
  if (!ALLOWED.length) throw new Error('No allowed folders on this computer. Set ALLOWED_FOLDERS in .env (for example C:\\Users\\you\\Documents).');
  const where = ALLOWED.map((f) => path.basename(f)).join(', ');
  const tries = path.isAbsolute(given) ? [given] : ALLOWED.map((root) => path.join(root, given));
  const there = [...new Set(tries.filter((t) => fs.existsSync(t)).map((t) => fs.realpathSync(t)))];
  if (there.length && !there.some(inside)) throw new Error(`That is outside the folders the bot may use (${where}). To allow it, add its folder to ALLOWED_FOLDERS in .env.`);
  const name = path.basename(given);
  if (!name) throw new Error('Give a file or folder name.');
  const found = there.length ? there.filter(inside) : (await search(name)).map((f) => fs.realpathSync(f)).filter(inside);
  if (!found.length) throw new Error(`Found nothing named "${name}" in ${where}.`);
  if (found.length > 1) throw new Error(`Several match "${name}"; say which one:\n${found.slice(0, 5).map((f) => `- ${shown(f)}`).join('\n')}`);
  return found[0];
}

/** The picture to send with a reply, or the reason it is not sent (the text then goes alone). Never follows a link out of the allowed folders. */
function loadAttachment(given) {
  const first = attachmentProblem(given, 1, () => true);
  if (first) throw new Error(first);
  if (FAR_AWAY.test(given)) throw new Error('network and device paths are not used');
  const tries = path.isAbsolute(given) ? [given] : ALLOWED.map((root) => path.join(root, given));
  const candidate = tries.find((t) => fs.existsSync(t) && inside(fs.realpathSync(t)));
  if (!candidate) throw new Error('the picture was not found in the allowed folders');
  if (fs.lstatSync(candidate).isSymbolicLink()) throw new Error('the picture is a link, not a file');
  const real = fs.realpathSync(candidate);
  const stat = fs.statSync(real);
  if (!stat.isFile()) throw new Error('the picture is not a file');
  const problem = attachmentProblem(real, stat.size, inside);
  if (problem) throw new Error(problem);
  return MessageMedia.fromFilePath(real);
}

/** Hands a link or file to the computer's own default app (browser, viewer, Explorer). Nothing passes through a shell. */
function openWithDefault(target, isLink) {
  const [cmd, args] =
    process.platform === 'win32'
      ? isLink ? ['rundll32.exe', ['url.dll,FileProtocolHandler', target]] : ['explorer.exe', [target]]
      : [process.platform === 'darwin' ? 'open' : 'xdg-open', [target]];
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', reject);
    // Explorer reports exit code 1 even when it worked: give it a moment and take it as started.
    setTimeout(resolve, 500);
    child.unref();
  });
}

async function act(action, target) {
  if (action === 'open_url') {
    const href = checkOpenUrl(target);
    await openWithDefault(href, true);
    log(`Opened ${new URL(href).host}`);
    return { ok: true, output: `Opened ${href} in the browser.` };
  }
  const file = await findTarget(target);
  const stat = fs.statSync(file);
  if (action === 'open_path') {
    if (isProgramPath(file)) throw new Error(`"${path.basename(file)}" is a program, script or macro-capable file; the bot never opens those.`);
    if (stat.isFile() && !OPENABLE.test(file)) throw new Error(`The bot opens documents, pictures, sound and video only, not "${path.extname(file) || 'this kind of'}" files. Open it yourself.`);
    await openWithDefault(file, false);
    log(`Opened ${shown(file)}`);
    return { ok: true, output: `Opened ${shown(file)}.` };
  }
  if (action === 'send_file') {
    if (!stat.isFile()) throw new Error(`"${path.basename(file)}" is a folder; name one file in it.`);
    if (stat.size > MAX_FILE_MB * 1024 * 1024) throw new Error(`"${path.basename(file)}" is ${Math.round(stat.size / 1048576)} MB; the bot sends files up to ${MAX_FILE_MB} MB.`);
    const me = idText(wa.info?.wid);
    if (!me) throw new Error('WhatsApp is not ready yet; try again in a minute.');
    const caption = `📎 ${path.basename(file)} (MAAI)`;
    rememberSent(me, caption);
    // Only ever to the user's own chat ("Message yourself"), never to anyone else.
    await withTimeout(wa.sendMessage(me, MessageMedia.fromFilePath(file), { sendMediaAsDocument: true, caption }), 60_000, 'sending a file');
    log(`Sent ${shown(file)} to your own WhatsApp chat`);
    return { ok: true, output: `Sent ${shown(file)} to the user's own WhatsApp chat.` };
  }
  throw new Error('Unknown action.');
}

/** Commands being carried out right now: a restart or an update waits for them (a reply half-sent is never cut off). */
let busyCommands = 0;
async function whenIdle(maxMs = 2 * 60_000) {
  for (const start = Date.now(); busyCommands > 0 && Date.now() - start < maxMs; ) await pause(500);
}

async function handle(commands) {
  busyCommands++;
  try {
    await handleAll(commands);
  } finally {
    busyCommands--;
  }
}

async function handleAll(commands) {
  let restart = false;
  for (const c of commands ?? []) {
    let result;
    try {
      if (c.kind === 'restart') {
        // Asked from MAAI's admin page: start again (WhatsApp stays linked), once this round's results are in.
        restart = true;
        result = { ok: true, output: 'Restarting.' };
      } else if (c.kind === 'reply') {
        if (!isPhone(c.phone)) throw new Error('That is not a phone number (digits only, 7 to 15).');
        // MAAI's text is sent exactly as given; only one person, never a group.
        // A chat MAAI has seen is answered there; anyone else is looked up first: newer WhatsApp refuses
        // "number@c.us" for a person it knows by a hidden id ("No LID for user").
        const found = chatOf[c.phone] ? null : await tryGet(() => wa.getNumberId(c.phone));
        if (!chatOf[c.phone] && found === null) throw new Error(`+${c.phone} is not on WhatsApp`);
        const target = chatOf[c.phone] || idText(found) || `${c.phone}@c.us`;
        rememberSent(target, c.text);
        // With a picture: the text is its caption. If the picture cannot be used, the text goes alone and the result says why.
        let media = null;
        let note = '';
        if (c.attachment) {
          try {
            media = loadAttachment(c.attachment);
          } catch (error) {
            note = `Sent the text without the picture: ${String(error.message).slice(0, 200)}`;
          }
        }
        await withTimeout(media ? wa.sendMessage(target, media, { caption: c.text }) : wa.sendMessage(target, c.text), 60_000, 'sending a reply');
        log(`Sent to ${c.toName ?? `+${c.phone}`}${media ? ' (with a picture)' : ''}`);
        result = note ? { ok: true, output: note } : { ok: true };
      } else if (c.kind === 'media') {
        // MAAI asks for a picture or a PDF by the message's id (only ones it is allowed to read: see server/media.ts).
        result = await sendMedia(String(c.text));
        log(result.output);
      } else if (c.kind === 'stt') {
        // What was said to the assistant in the app, to be written out here (see server/stt.ts).
        result = await hearApp(String(c.text));
        log(result.output);
      } else if (c.kind === 'task' && c.action) {
        log(`Action ${c.action}: ${c.text.slice(0, 80)}`);
        result = await act(c.action, c.text);
      } else if (c.kind === 'task') {
        log(`Task: ${c.text.slice(0, 80)}`);
        result = await grok(c.text);
      } else {
        result = { ok: false, output: 'Unknown command.' };
      }
    } catch (error) {
      result = { ok: false, output: String(error.message).slice(0, 500) };
    }
    await maai('POST', `/commands/${c.id}/result`, result).catch((e) => log(e.message));
  }
  if (restart) {
    log('Restart asked from MAAI. Starting again…');
    busyCommands--; // this round is done; wait only for others
    await whenIdle();
    await closeWhatsApp();
    process.exit(process.env.MAAI_LAUNCHER ? UPDATED : 2);
  }
}

/** MAAI says which bot is newest with every answer: a different one is taken at once, not at the next 15-minute check. */
// A version that could not be taken is tried again only at the 15-minute check, not every 25 seconds.
const triedAt = new Map();
function newestIs(latest) {
  if (typeof latest !== 'string' || !latest || latest === VERSION || Date.now() - (triedAt.get(latest) ?? 0) < 15 * 60_000) return;
  triedAt.set(latest, Date.now());
  void update().catch((error) => log('Could not update:', why(error)));
}

// ---------- The loops ----------

/**
 * Always waiting for MAAI: each request is held open by MAAI until a command is ready (or 25 s pass), so a
 * reply goes out the moment it is written. After an error, wait a little before asking again.
 */
async function listenForCommands() {
  for (;;) {
    try {
      const r = await maai('GET', `/commands?wait=25&device=${encodeURIComponent(DEVICE)}`);
      panel.commandsAt = Date.now();
      newestIs(r.latest);
      await handle(r.commands);
    } catch (error) {
      log('Waiting for commands failed, trying again in 10 s:', why(error));
      await pause(10_000);
    }
  }
}

let syncing = false;
async function sync() {
  if (syncing) return;
  syncing = true;
  try {
    do {
      const batch = queue.slice(0, 200);
      const out = await maai('POST', '/sync', { device: DEVICE, version: VERSION, messages: batch, voice: voiceReport });
      orderPhone = typeof out.orderPhone === 'string' ? out.orderPhone : '';
      if (Array.isArray(out.english)) englishPhones = new Set(out.english.filter((x) => typeof x === 'string').slice(0, 500));
      newestIs(out.latest);
      panel.syncAt = Date.now();
      queue = queue.slice(batch.length);
      for (const m of batch) queued.delete(m.id);
      keepQueue();
      // What MAAI could not use is described by its field types only (never the text), to find out why.
      if (out.skipped) log(`⚠ MAAI could not use ${out.skipped}. First one looked like: ${JSON.stringify(Object.fromEntries(Object.entries(batch[0] ?? {}).map(([k, v]) => [k, typeof v])))}`);
      if (batch.length || out.stored) log(`Sent ${batch.length} → MAAI kept ${out.stored} new (${out.repeats} it already had, ${out.own ?? 0} yours, ${out.skipped} unusable)${out.noted ? `; MAAI is writing ${out.noted} reply(ies)` : ''}.`);
      await handle(out.commands);
    } while (queue.length);
  } catch (error) {
    log('Delivery failed, trying again in a minute:', error.message);
    deliverSoon(60_000);
  } finally {
    syncing = false;
  }
}

// WhatsApp fires "ready" again whenever WhatsApp Web reloads its page. The loops below must start only once:
// a second set would ask MAAI for commands twice and could carry one out twice.
let started = false;
wa.on('ready', async () => {
  panel.wa = 'ready';
  panel.code = '';
  if (started) return log('WhatsApp ready again (WhatsApp Web reloaded). Still listening.');
  started = true;
  log('WhatsApp ready. Reading recent chats…');
  const me = idText(wa.info?.wid).split('@')[0].replace(/\D/g, '');
  if (me && me !== myPhone) writePrivate(ME_FILE, me);
  void tellLink({ linked: true });
  await shareContacts().catch((error) => log('⚠ Could not share contacts:', why(error)));
  await checkGrok().catch((error) => log('⚠ Grok check failed:', why(error)));
  log(ALLOWED.length ? `Files it may open or send you (each one approved in MAAI): ${ALLOWED.join(', ')}` : '⚠ No allowed folders: set ALLOWED_FOLDERS in .env to open or send files.');
  log('Listening for new messages. Reading the last day of chats in the background…');
  void backfill()
    .then(() => sync())
    .catch((error) => log('⚠ Could not read recent chats:', why(error)))
    // Once the first read is in: the minute-by-minute safety net for messages the live events miss.
    .finally(() => setInterval(() => void catchUp(), 60_000));
  setInterval(() => void shareContacts().catch(() => {}), 24 * 3_600_000);
  // Where the voice packages are already installed, the speech model is loaded now, so the first thing said in the
  // app does not wait for it. (Not installed yet: left until the first voice note asks for it.)
  if (stt !== 'off') void import('@huggingface/transformers').then(() => loadStt(), () => {});
  await sync();
  setInterval(sync, SYNC_MS);
  void listenForCommands();
  log(`Running: private messages reach MAAI within seconds and replies go out as soon as they are written. Leave this window open.`);
});

process.on('SIGINT', async () => {
  log('Stopping…');
  await closeWhatsApp();
  process.exit(0);
});

// Right after Windows starts the internet may not be up yet, and MAAI may be waking up: keep trying, waiting a
// little longer each time (up to 5 minutes). Only a refused key (handled in maai()) stops the bot.
for (let attempt = 1; ; attempt++) {
  const error = await maai('GET', '/status').then(() => null, (e) => e);
  if (!error) {
    log(`MAAI reachable, key accepted. Bot version ${VERSION}.`);
    break;
  }
  const reason = error.cause?.code ?? error.message;
  if (attempt === 1 || attempt % 10 === 0) log(`Waiting for MAAI or the internet (${reason})…`);
  await new Promise((r) => setTimeout(r, Math.min(30_000 * attempt, 5 * 60_000)));
}

// ---------- Updating itself ----------

/** Asks to be started again with the new copy (start.mjs does that). */
const UPDATED = 75;

/**
 * Takes the newest bot from MAAI when it differs from this one: written next to this file, checked to be
 * valid JavaScript, the old copy kept as bot.mjs.bak, then restarted. Any problem: keep running as is.
 */
let updating = false;
async function update() {
  if (updating) return;
  updating = true;
  try {
    await takeUpdate();
  } finally {
    updating = false;
  }
}
async function takeUpdate() {
  const { version, code } = await maai('GET', '/script');
  // Versions are dates ("2026-10-24e"): never go back to an older one.
  if (typeof version === 'string' && version < VERSION) return;
  if (version && version !== VERSION) log(`A newer bot is available (${version}); updating…`);
  if (!version || version === VERSION || typeof code !== 'string' || !code.includes("const VERSION = '")) return;
  const self = path.join(HERE, 'bot.mjs');
  const next = path.join(HERE, 'bot.next.mjs');
  writePrivate(next, code);
  try {
    execFileSync(process.execPath, ['--check', next], { stdio: 'ignore' });
  } catch {
    fs.rmSync(next, { force: true });
    log(`⚠ The update to ${version} did not check out; staying on ${VERSION}.`);
    return;
  }
  fs.copyFileSync(self, `${self}.bak`);
  tighten(`${self}.bak`);
  // Swapped in one step (a rename), so a power cut never leaves half a file. Windows can refuse it for a moment
  // (an antivirus checking the new file): try a few times.
  for (let attempt = 1; ; attempt++) {
    try {
      fs.renameSync(next, self);
      break;
    } catch (error) {
      if (attempt >= 5) throw new Error(`could not replace bot.mjs (${why(error)}); download it again from GitHub`);
      await pause(3000);
    }
  }
  if (!process.env.MAAI_LAUNCHER) {
    log(`Updated to ${version}. Start the bot again with "npm start" to use it.`);
    return;
  }
  log(`Updated to ${version}. Restarting when the current commands are done…`);
  await whenIdle();
  await closeWhatsApp();
  process.exit(UPDATED);
}

await update().catch((error) => log('Could not check for an update:', why(error)));
setInterval(() => void update().catch((error) => log('Could not check for an update:', why(error))), 15 * 60_000);
closeLeftoverBrowser();
// If WhatsApp's browser dies (crash, killed), nothing else would notice: the bot would look alive and do nothing.
wa.once('ready', () => {
  wa.pupBrowser?.on('disconnected', () => {
    log('⚠ WhatsApp\'s browser closed. Starting again in 30 seconds…');
    process.exit(2);
  });
});
wa.initialize().catch((error) => {
  if (/Could not find Chrome|Failed to launch/i.test(error.message)) {
    fail('No browser for WhatsApp. Install Google Chrome (google.com/chrome), or put its path in .env as CHROME_PATH=C:\\...\\chrome.exe, then run npm start again.');
  }
  // Anything else (WhatsApp Web reloading while the bot connects: "Execution context was destroyed", a slow
  // page, a network blip) usually works on the next try: close the browser and let the watcher start again.
  log(`⚠ WhatsApp could not start (${why(error)}). Trying again in 30 seconds…`);
  void closeWhatsApp().finally(() => process.exit(2));
});
