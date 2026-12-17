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
const VERSION = '2026-12-17b';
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

/** MAAI's app icon, for installing the panel as an app (Chrome's "Install" button): 192 and 512 pixels. */
const ICON_192 = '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';
const ICON_512 = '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';
const PANEL_MANIFEST = JSON.stringify({
  id: '/',
  name: 'بوت معي',
  short_name: 'بوت معي',
  description: 'حالة بوت واتساب وسجله على هذا الجهاز',
  lang: 'ar',
  dir: 'rtl',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  background_color: '#f4f7f5',
  theme_color: '#204c33',
  icons: [
    { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
  ],
});

function panelPage(token) {
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>بوت معي</title>
<link rel="icon" href="/logo.svg" type="image/svg+xml">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/icon-192.png">
<meta name="theme-color" content="#204c33">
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
header button { background: #fff; color: var(--brand); border-color: #fff; }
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
  <button id="install" type="button" hidden>تثبيت كتطبيق</button>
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
let installer = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installer = e; $('install').hidden = false; });
addEventListener('appinstalled', () => { $('install').hidden = true; $('msg').textContent = 'تثبّت: تلقاه في التطبيقات وتقدر تسحبه لسطح المكتب.'; });
$('install').onclick = async () => { if (!installer) return; installer.prompt(); await installer.userChoice; installer = null; $('install').hidden = true; };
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
    if (req.method === 'GET' && url.pathname === '/manifest.webmanifest') return send(200, 'application/manifest+json', PANEL_MANIFEST);
    if (req.method === 'GET' && (url.pathname === '/icon-192.png' || url.pathname === '/icon-512.png')) return send(200, 'image/png', Buffer.from(url.pathname === '/icon-192.png' ? ICON_192 : ICON_512, 'base64'));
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
