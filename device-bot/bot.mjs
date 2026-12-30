// MAAI device bot: WhatsApp (through WhatsApp Web on this device) ⇄ MAAI. See README.md.
import { execFile, execFileSync, spawn } from 'node:child_process';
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
// Started by Windows at sign-in ("--hidden"): the bot carries on with no window of its own (the panel is its
// screen), and this small window closes. SHOW_WINDOW=on in .env keeps the old minimised window.
// A program with no window of its own that starts another gets a new, empty window from Windows for it, unless
// that one is started with no window either: so the hidden watcher starts the bot that way, and what the bot
// would have printed goes to bot.log next to this file (the last 2 MB or so).
if (!process.env.MAAI_LAUNCHER && process.platform === 'win32' && process.argv.includes('--hidden')) {
  spawn(process.execPath, [path.join(HERE, 'bot.mjs')], { cwd: HERE, detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, MAAI_HIDDEN: '1' } }).unref();
  process.exit(0);
}
if (!process.env.MAAI_LAUNCHER) {
  const hidden = process.env.MAAI_HIDDEN === '1';
  const keep = (chunk) => {
    try {
      const file = path.join(HERE, 'bot.log');
      if (fs.existsSync(file) && fs.statSync(file).size > 2_000_000) fs.renameSync(file, `${file}.old`);
      fs.appendFileSync(file, chunk, { mode: 0o600 });
    } catch {
      // A log that cannot be written must not stop the bot.
    }
  };
  const run = () => {
    const bot = spawn(process.execPath, [path.join(HERE, 'bot.mjs')], { cwd: HERE, env: { ...process.env, MAAI_LAUNCHER: '1' }, ...(hidden ? { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true } : { stdio: 'inherit' }) });
    if (hidden) for (const out of [bot.stdout, bot.stderr]) out?.on('data', keep);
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
/** The names set in that file: a program the bot starts is not given them (see startUltron). */
const envNames = new Set();
const envUsed = [envFile, `${envFile}.txt`].find((f) => fs.existsSync(f));
if (envUsed) {
  const text = fs.readFileSync(envUsed, 'utf8').replace(/^\uFEFF/, '');
  const fromFile = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Z_]+)\s*=\s*["']?(.*?)["']?\s*$/.exec(line);
    // The last line for a name wins, so a key added below an old one is the one used.
    if (m) fromFile[m[1]] = m[2];
    if (m) envNames.add(m[1]);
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
const VERSION = '2026-12-31a';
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
 * the bot is doing, its log as it is written, and buttons to restart it or deliver now. It opens by itself, full screen, in its
 * own window once after the computer starts (PANEL_OPEN=off to stop that). It answers only this computer, and
 * its buttons only the page it served (a token per run), so no website can press them.
 */
const panel = {
  startedAt: Date.now(),
  /** The last alerts sent to the user (newest first), and whether it is the quiet hours now. */
  alerts: [],
  quiet: false,
  /** WhatsApp: starting, link (waiting to be linked, with code when there is one), linked, ready, lost. */
  wa: 'starting',
  code: '',
  maaiAt: 0,
  maaiError: '',
  syncAt: 0,
  commandsAt: 0,
  lines: [],
  next: 0,
  /** Since the bot started (the log keeps only the last lines): messages in, replies out, voice notes, warnings. */
  counts: { in: 0, out: 0, voice: 0, problems: 0 },
  /** MAAI's monthly limit on the WhatsApp AI, as MAAI last sent it. */
  budget: null,
  /** The newest version MAAI has, and when the phone's contacts last reached MAAI (and how many). */
  latest: '',
  contactsAt: 0,
  contacts: 0,
  /** The last health check: when, and each part with its state (see healthReport). */
  health: null,
  /** What MAAI last said of the markets, its agents and its own health (GET /board), and when. */
  board: null,
  boardAt: 0,
  /** Today's weather for the wall, and the linking picture when WhatsApp asks to be scanned. */
  weather: null,
  qr: '',
  /** The battery, as the open panel last said it. */
  power: null,
};
/** Keeps what MAAI says about the WhatsApp AI limit (only plain numbers and flags). */
function keepBudget(b) {
  if (!b || typeof b !== 'object') return;
  const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  panel.budget = { month: String(b.month ?? '').slice(0, 7), spent: n(b.spent), first: n(b.first), second: n(b.second), stop: n(b.stop), max: n(b.max), cap: n(b.cap), approved: b.approved === true, paused: b.paused === true, needsApproval: b.needsApproval === true };
}
const PANEL_KEEP = 800;
/** What a log line is about, for the panel's colours, filters and office. */
function lineKind(text) {
  if (/^New message from|^Caught \d+ message/.test(text)) return 'in';
  if (/^Sent to |^Sent .+ to your own WhatsApp/.test(text)) return 'out';
  if (/voice|speech model/i.test(text)) return 'voice';
  if (/^(Task: |Action \S+: |Opened )/.test(text)) return 'task';
  if (/updat|newer bot|restart|starting it again|stopping/i.test(text)) return 'update';
  if (/MAAI|commands|Delivery failed|internet/i.test(text)) return 'maai';
  if (/WhatsApp|chats|link|browser|scan this/i.test(text)) return 'wa';
  return 'other';
}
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
      const lvl = level === 'log' && /⚠/.test(line) ? 'warn' : level === 'log' && /✗/.test(line) ? 'error' : level;
      const kind = lineKind(line.trim());
      panel.lines.push({ n: panel.next++, at: Date.now(), level: lvl, kind, text: line.slice(0, 2000) });
      if (lvl !== 'log') panel.counts.problems++;
      else if (kind === 'in' && /^New message from/.test(line.trim())) panel.counts.in++;
      else if (kind === 'out') panel.counts.out++;
      else if (kind === 'voice' && /^Wrote out a voice note/.test(line.trim())) panel.counts.voice++;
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
  description: 'مكتب بوت واتساب: الحالة والسجل على هذا الجهاز',
  lang: 'ar',
  dir: 'rtl',
  start_url: '/',
  scope: '/',
  display: 'fullscreen',
  display_override: ['fullscreen', 'standalone'],
  background_color: '#0c1511',
  theme_color: '#0c1511',
  icons: [
    { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
  ],
});

/**
 * The panel's page: a live "office" where each part of the bot is someone at a desk (WhatsApp, voice notes, the
 * outbox, and MAAI's server), status tiles, an activity chart and a coloured, searchable log. Written with
 * String.raw, so the page's own script uses no backticks and no dollar-brace.
 */
const PANEL_PAGE = String.raw`<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>مكتب معي</title>
<link rel="icon" href="/logo.svg" type="image/svg+xml">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/icon-192.png">
<meta name="theme-color" content="#204c33">
<style>
/* One look for every view: the navy of the agents' design, each agent in its own colour. */
:root { color-scheme: dark;
  --bg: #080c16; --panel: #0e1524; --panel2: #121a2c; --line: #222c40; --ink: #f3f6ff; --soft: #97a6c1; --brand: #66f1d2; --mint: #66f1d2; --tint: #66f1d2; --tint-text: #66f1d2; --tint-soft: #0f2c33; --on-tint: #06241f;
  --tech: #5fdffc; --tech-soft: #0c2a3a; --task: #ffb963; --task-soft: #33240f; --mail: #ff829f; --mail-soft: #3a1524; --chat: #61edab; --chat-soft: #0e2f26; --rem: #ae90ff; --rem-soft: #231c44;
  --in: #5fdffc; --out: #61edab; --voice: #ae90ff; --maai: #66f1d2; --wa: #61edab; --update: #89acff; --other: #97a6c1; --good: #61edab; --warn: #ffb963; --bad: #ff6b81;
}
* { box-sizing: border-box; }
html, body { height: 100%; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 14px/1.5 'IBM Plex Sans Arabic', system-ui, -apple-system, "Segoe UI", Tahoma, sans-serif; display: grid; grid-template-rows: auto auto auto 1fr; overflow: hidden; }
button { font: inherit; font-weight: 600; min-height: 38px; padding: 0 14px; border-radius: 11px; border: 1px solid var(--line); background: var(--panel2); color: var(--ink); cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
button:hover { border-color: var(--mint); }
button.primary { background: var(--brand); border-color: var(--brand); color: var(--on-tint); }
button:disabled { opacity: 0.45; cursor: default; }
button:focus-visible, input:focus-visible, .desk:focus-visible { outline: 3px solid var(--mint); outline-offset: 2px; }
header { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; padding: 10px 16px; background: var(--panel); border-bottom: 1px solid var(--line); }
header img { width: 36px; height: 36px; border-radius: 9px; }
header h1 { margin: 0; font-size: 18px; }
header .sub { color: var(--soft); font-size: 12px; }
header .spacer { flex: 1; }
.pill { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px; background: var(--panel2); border: 1px solid var(--line); font-size: 12px; color: var(--soft); white-space: nowrap; }
.pill b { color: var(--ink); font-weight: 600; }
.led { width: 8px; height: 8px; border-radius: 50%; background: var(--soft); box-shadow: 0 0 0 3px color-mix(in srgb, currentColor 0%, transparent); flex: none; }
.led.good { background: var(--good); box-shadow: 0 0 8px var(--good); } .led.warn { background: var(--warn); box-shadow: 0 0 8px var(--warn); } .led.bad { background: var(--bad); box-shadow: 0 0 8px var(--bad); animation: blink 1s infinite; }
@keyframes blink { 50% { opacity: 0.3; } }
main { min-height: 0; display: grid; gap: 12px; padding: 12px; grid-template-columns: minmax(0, 1fr) minmax(300px, 380px); grid-template-rows: minmax(0, 1fr); grid-template-areas: "office side"; }
.box { background: var(--panel); border: 1px solid var(--line); border-radius: 20px; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
.box > h2 { margin: 0; padding: 10px 14px 0; font-size: 13px; color: var(--soft); font-weight: 600; display: flex; align-items: center; gap: 8px; }
#side { grid-area: side; display: flex; flex-direction: column; gap: 10px; min-height: 0; overflow: auto; }
#side > * { flex: none; }
#side > #chart-box { flex: 1 0 150px; }
.banner { position: absolute; inset: 10px 10px auto 10px; z-index: 3; padding: 10px 14px; border-radius: 12px; font-weight: 600; display: none; align-items: center; gap: 10px; flex-wrap: wrap; }
.banner.show { display: flex; }
.banner.bad { background: color-mix(in srgb, var(--bad) 18%, var(--panel)); border: 1px solid var(--bad); }
.banner.warn { background: color-mix(in srgb, var(--warn) 18%, var(--panel)); border: 1px solid var(--warn); }
.banner .code { font: 700 26px ui-monospace, Menlo, Consolas, monospace; letter-spacing: 4px; direction: ltr; background: var(--panel); padding: 2px 12px; border-radius: 8px; }
.tiles { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.tile { background: var(--panel); border: 1px solid var(--line); border-radius: 14px; padding: 8px 12px 6px; position: relative; overflow: hidden; cursor: pointer; }
.tile:hover { border-color: currentColor; }
.tile .k { font-size: 12px; color: var(--soft); display: flex; align-items: center; gap: 6px; }
.tile .k i { width: 9px; height: 9px; border-radius: 3px; background: var(--tc, currentColor); display: inline-block; }
.tile .n { font-size: 22px; font-weight: 800; color: var(--ink); line-height: 1.15; font-variant-numeric: tabular-nums; }
.tile .s { font-size: 11px; color: var(--soft); }
.tile svg { position: absolute; inset: auto 0 0 0; width: 100%; height: 34px; opacity: 0.55; }
.tile.bump .n { animation: bump 0.6s; }
@keyframes bump { 30% { transform: scale(1.18); color: currentColor; } }
.status { padding: 6px 12px 10px; display: grid; gap: 4px; }
.row { display: flex; align-items: center; gap: 10px; padding: 5px 10px; border-radius: 10px; background: var(--panel2); }
.row .name { color: var(--soft); width: 92px; flex: none; font-size: 12px; }
.row .val { font-weight: 600; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row.budget .when { flex: 1 0 100%; white-space: normal; }
.row .when { color: var(--soft); font-size: 11px; white-space: nowrap; }
.row.budget { flex-wrap: wrap; }
.meter { position: relative; flex: 1 0 100%; height: 6px; border-radius: 3px; background: var(--line); }
.meter i { position: absolute; inset: 0 auto 0 0; border-radius: 3px; background: var(--good); width: 0; transition: width .5s, background .5s; }
.meter b { position: absolute; top: -2px; bottom: -2px; width: 2px; background: var(--soft); opacity: .6; }
#chart-box svg { width: 100%; flex: 1; min-height: 60px; display: block; }
.legend { display: flex; gap: 10px; flex-wrap: wrap; padding: 0 14px 10px; font-size: 11px; color: var(--soft); }
.legend span { display: inline-flex; align-items: center; gap: 4px; } .legend i { width: 8px; height: 8px; border-radius: 2px; display: inline-block; }
.logbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid var(--line); }
.logbar h2 { margin: 0; font-size: 14px; margin-inline-end: 6px; }
.search { flex: 1 1 200px; min-width: 160px; max-width: 340px; height: 36px; border-radius: 10px; border: 1px solid var(--line); background: var(--panel2); color: var(--ink); padding: 0 12px; font: inherit; }
.chips { display: flex; gap: 6px; flex-wrap: wrap; }
.chip { min-height: 30px; padding: 0 10px; border-radius: 999px; font-size: 12px; font-weight: 600; background: transparent; }
.chip[aria-pressed="true"] { background: color-mix(in srgb, currentColor 18%, transparent); border-color: currentColor; }
.chip .c { color: var(--soft); font-weight: 500; }
.tog { display: inline-flex; align-items: center; gap: 6px; color: var(--soft); font-size: 12px; }
#log { flex: 1; overflow: auto; direction: ltr; text-align: left; font: 12.5px/1.6 ui-monospace, Menlo, Consolas, monospace; padding: 6px 0; }
.l { display: grid; grid-template-columns: 76px 88px 1fr; gap: 10px; padding: 2px 14px; border-left: 3px solid transparent; align-items: start; }
.l:hover { background: var(--panel2); }
.l .t { color: var(--soft); font-variant-numeric: tabular-nums; }
.l .tag { font: 600 11px system-ui, sans-serif; padding: 1px 8px; border-radius: 999px; text-align: center; color: var(--bg); align-self: center; direction: rtl; }
.l .x { white-space: pre-wrap; word-break: break-word; }
.l.warn { border-left-color: var(--warn); background: color-mix(in srgb, var(--warn) 7%, transparent); }
.l.error { border-left-color: var(--bad); background: color-mix(in srgb, var(--bad) 10%, transparent); }
.l.warn .x { color: var(--warn); } .l.error .x { color: var(--bad); }
.l.new { animation: arrive 1.2s; }
@keyframes arrive { from { background: color-mix(in srgb, var(--mint) 25%, transparent); } }
.l mark { background: var(--task); color: #000; border-radius: 3px; }
.minute { color: var(--soft); font: 600 11px system-ui, sans-serif; padding: 8px 14px 2px; opacity: 0.7; }
.empty { color: var(--soft); padding: 24px; text-align: center; font-family: system-ui, sans-serif; }
#toast { position: fixed; bottom: 18px; left: 50%; transform: translateX(-50%) translateY(120px); background: var(--panel); border: 1px solid var(--line); padding: 10px 16px; border-radius: 12px; transition: transform 0.3s; z-index: 10; box-shadow: 0 10px 30px rgba(0,0,0,.35); }
#toast.show { transform: translateX(-50%) translateY(0); }
#hc { width: min(560px, calc(100vw - 24px)); max-height: calc(100vh - 24px); padding: 16px; border: 1px solid var(--line); border-radius: 16px; background: var(--panel); color: var(--ink); overflow: auto; }
#hc::backdrop { background: rgba(0,0,0,.55); }
.hc-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; } .hc-head h2 { margin: 0; font-size: 18px; } .hc-head .when { color: var(--soft); font-size: 12px; }
#hc-sum { margin: 6px 0 12px; font-weight: 600; }
#hc-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
#hc-list li { display: grid; grid-template-columns: 8px 110px 1fr; gap: 2px 10px; align-items: center; padding: 8px 10px; border-radius: 10px; background: var(--panel2); }
#hc-list .name { color: var(--soft); font-size: 12px; } #hc-list .val { font-weight: 600; overflow-wrap: anywhere; } #hc-list .fix { grid-column: 3; font-size: 12px; color: var(--soft); }
.hc-foot { display: flex; gap: 8px; margin-top: 14px; }
/* The agents: two rings, the app's own picture («وكلاء أسهمي»), joined by «معي» */
#office { grid-area: office; position: relative; padding: 12px 14px; gap: 8px; }
.heads, .nows { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; flex: none; }
.strip { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; flex: none; font-size: 12.5px; color: var(--soft); } .strip .pill.off { opacity: .55; }
body.locked main { grid-template-columns: minmax(0, 1fr) 300px; grid-template-areas: "office wall"; } body.locked #side { display: none; } body.locked .ohead h2 { font-size: 15px; } body.locked .now { font-size: 12.5px; }
.ohead { display: flex; align-items: center; gap: 8px 10px; flex-wrap: wrap; } .ohead h2 { margin: 0; font-size: 17px; } .ohead .grow { flex: 1; }
.ob-pill { border-radius: 999px; padding: 3px 12px; font-size: 12.5px; font-weight: 600; background: var(--tint-soft); color: var(--tint-text); display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
.ob-pill i { width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
.ob-pill.off { background: var(--panel2); color: var(--soft); } .ob-pill.bad { background: var(--mail-soft); color: var(--mail); } .ob-pill.hot i { animation: blink 1s infinite; }
.desks { display: inline-flex; gap: 2px; padding: 2px; border-radius: 10px; background: var(--panel2); border: 1px solid var(--line); }
.desks button { min-height: 28px; padding: 0 10px; border: 0; background: transparent; font-size: 12.5px; color: var(--soft); border-radius: 8px; } .desks button[aria-pressed="true"] { background: var(--panel); color: var(--tint-text); box-shadow: 0 1px 3px rgba(0,0,0,.15); }
#scene { flex: 1; min-height: 0; width: 100%; display: block; direction: ltr; }
#scene text { font-family: inherit; }
.orbit { fill: none; stroke: var(--line); stroke-width: 1.2; } .orbit.outer { stroke-dasharray: 2 6; }
.route { fill: none; stroke: var(--tint); stroke-opacity: .45; stroke-width: 1.6; stroke-dasharray: 5 6; stroke-linejoin: round; }
.ob.awake .route { animation: dash 2.4s linear infinite; } .ob.busy .route { stroke-opacity: .8; animation-duration: 1.1s; }
@keyframes dash { to { stroke-dashoffset: -22; } }
.core { transform-box: fill-box; transform-origin: center; } .ob.awake .core { animation: breathe 2.6s ease-in-out infinite; }
@keyframes breathe { 50% { transform: scale(1.12); } }
.me { font-size: 13px; font-weight: 700; fill: var(--tint-text); text-anchor: middle; paint-order: stroke; stroke: var(--bg); stroke-width: 4px; stroke-linejoin: round; }
.ob:not(.awake) .core { opacity: .3; } .ob:not(.awake) .route { stroke: var(--soft); }
.nd, .cap { cursor: pointer; outline: none; }
.nd .ring { stroke-width: 1.6; opacity: 0; } .nd .halo, .cap .halo, .nd .spin { opacity: 0; transition: opacity .35s; } .nd .spin { fill: none; stroke-width: 1.3; stroke-dasharray: 3 6; transform-box: fill-box; transform-origin: center; }
.nd.hot .halo, .cap.hot .halo { opacity: .5; } .cap.hot .body { stroke-width: 2.6; } .nd.hot .spin { opacity: 1; animation: spin 5s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.nd.idle { opacity: .5; } .nd.sleep, .cap.sleep { opacity: .65; filter: grayscale(1); }
.nd .flag { display: none; } .nd.bad .flag { display: inline; }
.nd:focus-visible .ring, .cap:focus-visible .body { stroke: var(--ink) !important; stroke-width: 3; opacity: 1; }
/* Each agent is a small robot in its own colour; «معي» in the middle is a voice inside a ball. */
.bob { animation: bob 4s ease-in-out infinite; } @keyframes bob { 50% { transform: translateY(-3px); } } .nd.idle .bob, .nd.sleep .bob { animation: none; }
.eye { transform-box: fill-box; transform-origin: center; animation: blink 5s infinite; } @keyframes blink { 46%, 51% { transform: scaleY(1); } 49% { transform: scaleY(.08); } }
.nd.hot .eye { animation-duration: 2s; } .nd.sleep .eye { animation: none; transform: scaleY(.15); }
.turn { transform-origin: 50px 50px; animation: spin 16s linear infinite; } .wave path { transform-box: fill-box; transform-origin: center; }
.ob.busy .wave path { animation: wave .7s ease-in-out infinite alternate; } .ob.busy .wave path:nth-child(even) { animation-delay: -.35s; } @keyframes wave { to { transform: scaleY(.45); } }
.ob:not(.awake) .me-orb { opacity: .45; filter: grayscale(1); } .ob:not(.awake) .turn { animation: none; }
#scene { background: radial-gradient(ellipse at center, rgba(20,51,83,.34), transparent 65%), radial-gradient(ellipse at 85% 22%, rgba(52,38,120,.2), transparent 50%); border-radius: 16px; }
#sky .glow { opacity: .28; fill: #ffd166; transition: fill 2s; } #sky .orb { opacity: .85; fill: #ffd166; transition: fill 2s; } #sky .star { fill: var(--ink); opacity: 0; transition: opacity 2s; }
body[data-part=dawn] #sky .glow, body[data-part=dawn] #sky .orb { fill: #ff9e7a; } body[data-part=dusk] #sky .glow, body[data-part=dusk] #sky .orb { fill: #ff8552; }
body[data-part=night] #sky .glow, body[data-part=night] #sky .orb { fill: #cfd8ff; } body[data-part=night] #sky .star { opacity: .55; animation: twinkle 6s infinite; } @keyframes twinkle { 50% { opacity: .15; } } body[data-part=night] #sky .star:nth-child(odd) { animation-delay: -3s; }
.say { opacity: 0; transition: opacity .25s; pointer-events: none; } .nd.hot .say { opacity: 1; } .nd .lbl { transition: opacity .25s; } .nd.hot .lbl { opacity: 0; } .say rect { fill: var(--ink); } .say text { font-size: 11px; font-weight: 600; fill: var(--bg); text-anchor: middle; }
.nd .lbl { font-size: 13px; font-weight: 600; fill: var(--ink); text-anchor: middle; paint-order: stroke; stroke: var(--panel); stroke-width: 4px; stroke-linejoin: round; }
.cap .body { stroke-width: 1.3; } .cap .ttl { font-size: 14.5px; font-weight: 700; fill: var(--ink); text-anchor: end; } .cap .csub { font-size: 11.5px; fill: var(--soft); text-anchor: end; } .cap .tag { font-size: 11.5px; font-weight: 700; fill: var(--panel); text-anchor: middle; }
.bridge { fill: none; stroke: var(--line); stroke-width: 2.4; stroke-dasharray: 2 6; } .bridge.flow { stroke: var(--tint); animation: dash 1.2s linear infinite; }
#hub text { text-anchor: middle; font-size: 12.5px; font-weight: 700; fill: var(--tint-text); paint-order: stroke; stroke: var(--panel); stroke-width: 5px; } #hub.bad text { fill: var(--bad); } #hub .rim { fill: var(--panel); stroke: var(--tint); stroke-width: 1.6; } #hub.bad .rim { stroke: var(--bad); }
#hub, .spark { pointer-events: none; } .spark circle:last-child { fill: #fff; }
.now { display: flex; gap: 10px; align-items: flex-start; border-radius: 12px; padding: 8px 12px; font-size: 13px; line-height: 1.5; min-height: 57px; max-height: 57px; overflow: hidden; background: var(--panel2); overflow-wrap: anywhere; }
.now svg { flex: none; width: 20px; height: 20px; margin-top: 1px; } .now svg.robot { width: 34px; height: 34px; margin-top: -2px; } .now .w { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; } .now time { color: var(--soft); font-size: 12px; }
/* The views */
nav { display: flex; align-items: center; gap: 4px; padding: 0 16px; background: var(--panel); border-bottom: 1px solid var(--line); }
nav button { border: 0; border-bottom: 3px solid transparent; border-radius: 0; background: transparent; color: var(--soft); min-height: 42px; padding: 0 16px; } nav button[aria-current="page"] { color: var(--tint-text); border-bottom-color: var(--tint); }
nav .fresh { margin-inline-start: auto; color: var(--soft); font-size: 12px; }
main[hidden], .view[hidden], [hidden] { display: none !important; }
.view { min-height: 0; overflow: auto; padding: 14px; display: grid; gap: 12px; align-content: start; }
.cards { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); }
.card { background: var(--panel); border: 1px solid var(--line); border-radius: 20px; padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.card h2, .card h3 { margin: 0; font-size: 16px; } .card h3 { font-size: 13px; color: var(--soft); font-weight: 600; }
.between { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.big { font-size: 30px; font-weight: 800; line-height: 1.1; font-variant-numeric: tabular-nums; } .up { color: var(--good); } .down { color: var(--bad); } .dim { color: var(--soft); font-size: 12.5px; }
.breadth { display: flex; gap: 2px; height: 8px; } .breadth i { border-radius: 3px; min-width: 2px; } 
.movers { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; } .movers div { display: grid; gap: 4px; align-content: start; min-width: 0; } .movers p { margin: 0; display: flex; justify-content: space-between; gap: 8px; } .movers p span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.checks { display: grid; gap: 6px; grid-template-columns: repeat(auto-fit, minmax(270px, 1fr)); }
.check { display: grid; grid-template-columns: 8px 1fr auto; gap: 2px 10px; align-items: center; padding: 8px 12px; border-radius: 10px; background: var(--panel2); } .check b { font-weight: 600; } .check small { grid-column: 2 / -1; color: var(--soft); direction: ltr; text-align: left; overflow-wrap: anywhere; }
.stats { display: grid; gap: 8px; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); } .stat { background: var(--panel2); border-radius: 12px; padding: 10px 12px; min-width: 0; } .stat span { color: var(--soft); font-size: 12px; } .stat b { display: block; font-size: 20px; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.set { display: grid; gap: 10px; } .set-row { display: grid; grid-template-columns: minmax(150px, 220px) 1fr; gap: 10px; align-items: center; } .set-row > span:first-child { font-weight: 600; } .set-in { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.set select, .set input { font: inherit; min-height: 38px; padding: 0 10px; border-radius: 10px; border: 1px solid var(--line); background: var(--panel2); color: var(--ink); } .set input { width: 76px; text-align: center; } .set select:focus-visible { outline: 3px solid var(--mint); outline-offset: 2px; }
@media (max-width: 640px) { .set-row { grid-template-columns: 1fr; } }
.ul-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; } .ul-head b { flex: 1; min-width: 0; } .ul-ask { display: flex; gap: 8px; } .ul-ask input { flex: 1; min-width: 0; font: inherit; min-height: 44px; padding: 0 12px; border-radius: 11px; border: 1px solid var(--line); background: var(--panel2); color: var(--ink); } .ul-ask input:placeholder-shown { direction: rtl; } .ul-ask button { min-height: 44px; }
.ul-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; } .ul-list li { background: var(--panel2); border-radius: 12px; padding: 10px 12px; display: grid; gap: 4px; } .ul-list p { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; } .ul-list .bad { color: var(--bad); }
.acts { display: flex; gap: 8px; flex-wrap: wrap; } .acts a { font-weight: 600; min-height: 38px; padding: 0 14px; border-radius: 10px; background: var(--brand); color: var(--on-tint); text-decoration: none; display: inline-flex; align-items: center; }
/* Frozen */
/* The colour of the whole place, seen from across the room: green, yellow or red, with why. */
#alertbar { display: flex; align-items: center; gap: 10px; padding: 7px 16px; color: #06241f; font-weight: 600; min-height: 44px; background: #3fcfa0; transition: background .4s; } #alertbar .grow { flex: 1; }
#alertbar.warn { background: #ffb963; color: #2b1a00; } #alertbar.bad { background: #e5384f; color: #fff; animation: alarm 1.6s ease-in-out infinite; } @keyframes alarm { 50% { background: #9c1c30; } }
#alertbar b { font-size: 16px; } #alertbar .lamp { width: 14px; height: 14px; border-radius: 50%; background: currentColor; flex: none; box-shadow: 0 0 0 4px rgba(255,255,255,.3); }
#al-list { display: flex; gap: 6px; flex-wrap: wrap; min-width: 0; } .al-chip { font-weight: 500; font-size: 12.5px; padding: 2px 10px; border-radius: 999px; background: rgba(0,0,0,.12); white-space: nowrap; } #alertbar.bad .al-chip { background: rgba(255,255,255,.2); }
#alertbar button { min-height: 32px; background: rgba(0,0,0,.14); color: inherit; border-color: transparent; } #alertbar.bad button { background: rgba(255,255,255,.18); } #alertbar #unlock, #alertbar.bad #unlock { background: #080c16; color: #f3f6ff; }
.only-locked { display: none !important; } body.locked .only-locked { display: inline-flex !important; }
.ob-frame { fill: none; stroke: none; } .ob-frame.warn { stroke: #ffb963; stroke-width: 3; fill: rgba(255,185,99,.06); } .ob-frame.bad { stroke: #ff6b81; stroke-width: 4; fill: rgba(255,107,129,.08); animation: frame 1.6s ease-in-out infinite; } @keyframes frame { 50% { stroke-opacity: .35; } }
.qr { display: block; margin: 10px auto 0; width: 240px; height: auto; image-rendering: pixelated; border-radius: 8px; }
/* Frozen: the room's wall. Dark, everything on one screen, nothing to press but the PIN. */
body.locked { user-select: none; --bg: #060912; }
body.locked .hide-locked { display: none !important; } body.locked .nd, body.locked .cap, body.locked .tile { cursor: default; }
#wall { display: none; grid-area: wall; min-height: 0; overflow: auto; scrollbar-width: none; gap: 10px; align-content: start; } body.locked #wall { display: grid; }
#wall .card { padding: 10px 12px; gap: 6px; } #wall h2 { font-size: 13px; margin: 0; color: var(--soft); font-weight: 600; display: flex; justify-content: space-between; gap: 8px; }
.wrow { display: grid; grid-template-columns: 10px 1fr auto; gap: 8px; align-items: center; font-size: 13.5px; } .wrow b { font-variant-numeric: tabular-nums; } .wrow small { color: var(--soft); }
.gauge { display: grid; grid-template-columns: 62px 1fr 40px; gap: 8px; align-items: center; font-size: 12.5px; } .gauge i { height: 7px; border-radius: 4px; background: var(--line); overflow: hidden; display: block; } .gauge i u { display: block; height: 100%; background: var(--good); border-radius: 4px; } .gauge.warn i u { background: var(--warn); } .gauge.bad i u { background: var(--bad); } .gauge b { text-align: end; font-variant-numeric: tabular-nums; direction: ltr; }

.dots { display: grid; grid-template-columns: 1fr 1fr; gap: 3px 10px; font-size: 12.5px; } .dots span { display: flex; align-items: center; gap: 6px; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#pin { width: min(340px, calc(100vw - 24px)); padding: 20px; border: 1px solid var(--line); border-radius: 18px; background: var(--panel); color: var(--ink); text-align: center; } #pin::backdrop { background: rgba(0,0,0,.6); }
#pin h2 { margin: 0 0 4px; font-size: 18px; } #pin p { margin: 0; color: var(--soft); font-size: 13px; min-height: 40px; } #pin p.bad { color: var(--bad); font-weight: 600; }
#dots { direction: ltr; display: flex; justify-content: center; gap: 10px; height: 34px; align-items: center; } #dots i { width: 13px; height: 13px; border-radius: 50%; border: 2px solid var(--tint); } #dots i.on { background: var(--tint); }
#pad { direction: ltr; display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin: 10px 0; } #pad button { min-height: 52px; justify-content: center; font-size: 20px; }
#pin .acts { justify-content: center; }
@media (max-width: 980px) {
  header { flex-wrap: wrap; }
  body { overflow: auto; display: block; }
  main { grid-template-columns: 1fr; grid-template-rows: 640px auto; grid-template-areas: "office" "side"; }
  #v-log { height: 80vh; }
  #side { overflow: visible; }
  .tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation: none !important; transition: none !important; } }
</style>
</head>
<body>
<header>
  <img src="/logo.svg" alt="">
  <div><h1>مكتب معي</h1><div class="sub" id="sub">واتساب على هذا الجهاز</div></div>
  <span class="pill" id="p-up"><span class="led good"></span><span>شغال من <b id="uptime">…</b></span></span>
  <div class="spacer"></div>
  <span class="pill" id="p-wx" hidden><span id="i-wx" aria-hidden="true"></span><span><b id="v-wx"></b> <span id="c-wx"></span></span></span>
  <span class="pill" id="p-bat" hidden><span class="led" id="l-bat"></span><span>البطارية <b id="v-bat"></b></span></span>
  <span class="pill" id="p-net"><span class="led" id="l-net"></span><span>الشبكة <b id="v-net"></b></span></span>
  <span class="pill" id="clock-pill"><b id="now">…</b></span>
  <button id="freeze" class="hide-locked" type="button" title="يجمّد الشاشة على وضعية المراقبة وما تنفتح إلا بالرقم السري">🔒 تجميد</button>
  <button id="health" class="hide-locked" type="button" title="يفحص كل جزء من البوت الحين"><span class="led" id="l-health"></span>فحص البوت</button>
  <button id="sync" class="hide-locked" type="button" title="يرسل الرسائل المنتظرة لمعي الحين">⇪ أرسل الحين</button>
  <button class="primary hide-locked" id="restart" type="button">↻ إعادة تشغيل</button>
  <button id="full" class="hide-locked" type="button" title="ملء الشاشة (F)">⛶</button>
  <button id="install" class="hide-locked" type="button" hidden>تثبيت كتطبيق</button>
</header>
<div id="alertbar" class="good" role="status" aria-live="polite"><span class="only-locked" aria-hidden="true">🔒</span><span class="lamp" aria-hidden="true"></span><b id="al-head">يقرأ الحالة…</b><span id="al-list"></span><span class="grow"></span><button id="bell" type="button" title="صوت التنبيه الأحمر"></button><button id="unlock" class="only-locked" type="button">فتح بالرقم السري</button></div>
<nav aria-label="أقسام اللوحة" id="nav">
  <button type="button" data-view="agents" aria-current="page">الوكلاء</button>
  <button type="button" data-view="market">حالة السوق</button>
  <button type="button" data-view="watch">المراقبة</button>
  <button type="button" data-view="admin" class="hide-locked">الإدارة</button>
  <button type="button" data-view="log" class="hide-locked">السجل</button>
  <span class="fresh" id="board-at"></span>
</nav>
<main id="v-agents">
  <section class="box" id="office" aria-label="وكلاء السوق ووكلاء الواتساب">
    <div class="banner bad" id="linkbanner" role="alert"></div>
    <div class="banner bad" id="budgetbanner" role="alert"></div>
    <div class="banner warn" id="down" role="status">البوت يعيد التشغيل… يرجع لحاله خلال ثواني.</div>
    <span class="desks hide-locked" id="desks" role="group" aria-label="السوق"></span>
    <div class="heads" id="heads"></div>
    <svg viewBox="0 0 760 528" preserveAspectRatio="xMidYMid meet" id="scene" role="group" aria-label="رسمة الوكلاء: وكلاء السوق ووكلاء الواتساب مربوطين بمعي">
      <defs>
        <filter id="blur" x="-100%" y="-100%" width="300%" height="300%"><feGaussianBlur stdDeviation="9"/></filter>
        <filter id="blur-s" x="-200%" y="-200%" width="500%" height="500%"><feGaussianBlur stdDeviation="2.5"/></filter>
        <radialGradient id="coreg"><stop offset="0" style="stop-color:var(--tint);stop-opacity:.95"/><stop offset=".6" style="stop-color:var(--tint);stop-opacity:.25"/><stop offset="1" style="stop-color:var(--tint);stop-opacity:0"/></radialGradient>
      </defs>
      <g id="sky" aria-hidden="true"><circle class="glow" cx="380" cy="40" r="30" filter="url(#blur)"/><circle class="orb" cx="380" cy="40" r="10"/><circle class="star" cx="60" cy="40" r="1.4"/><circle class="star" cx="118" cy="92" r="1"/><circle class="star" cx="330" cy="30" r="1.2"/><circle class="star" cx="430" cy="74" r="1"/><circle class="star" cx="610" cy="96" r="1.3"/><circle class="star" cx="664" cy="150" r="1"/><circle class="star" cx="40" cy="170" r="1"/></g>
      <path id="bridge" class="bridge" d="M204 270L556 270"/>
      <g id="orbits"></g>
      <g id="hub" transform="translate(380 270)"><rect class="rim" x="-27" y="-27" width="54" height="54" rx="15"/><image href="/logo.svg" x="-22" y="-22" width="44" height="44"/><text y="46" id="hub-st">…</text></g>
      <g id="sparks"></g>
    </svg>
    <div class="nows" id="nows"></div>
    <div class="strip" id="strip"></div>
  </section>
  <aside id="side">
    <div class="tiles">
      <div class="tile" data-kind="in" style="color: var(--in); --tc: var(--in)"><div class="k"><i></i>رسائل وصلت</div><div class="n" id="n-in">0</div><div class="s">منذ التشغيل</div><svg viewBox="0 0 60 20" preserveAspectRatio="none"><path id="sp-in" fill="currentColor"/></svg></div>
      <div class="tile" data-kind="out" style="color: var(--out); --tc: var(--out)"><div class="k"><i></i>ردود أُرسلت</div><div class="n" id="n-out">0</div><div class="s">منذ التشغيل</div><svg viewBox="0 0 60 20" preserveAspectRatio="none"><path id="sp-out" fill="currentColor"/></svg></div>
      <div class="tile" data-kind="voice" style="color: var(--voice); --tc: var(--voice)"><div class="k"><i></i>رسائل صوتية</div><div class="n" id="n-voice">0</div><div class="s">منذ التشغيل</div><svg viewBox="0 0 60 20" preserveAspectRatio="none"><path id="sp-voice" fill="currentColor"/></svg></div>
      <div class="tile" data-kind="problems" style="color: var(--bad); --tc: var(--bad)"><div class="k"><i></i>تنبيهات ومشاكل</div><div class="n" id="n-problems">0</div><div class="s">منذ التشغيل</div><svg viewBox="0 0 60 20" preserveAspectRatio="none"><path id="sp-problems" fill="currentColor"/></svg></div>
    </div>
    <section class="box" aria-label="الحالة">
      <h2>الحالة</h2>
      <div class="status">
        <div class="row"><span class="led" id="l-wa"></span><span class="name">واتساب</span><span class="val" id="v-wa">…</span></div>
        <div class="row"><span class="led" id="l-maai"></span><span class="name">الاتصال بمعي</span><span class="val" id="v-maai">…</span><span class="when" id="w-maai"></span></div>
        <div class="row"><span class="led" id="l-queue"></span><span class="name">الطابور</span><span class="val" id="v-queue">…</span><span class="when" id="w-sync"></span></div>
        <div class="row"><span class="led" id="l-grok"></span><span class="name">Grok</span><span class="val" id="v-grok">…</span></div>
        <div class="row budget"><span class="led" id="l-budget"></span><span class="name">حد واتساب الذكي</span><span class="val" id="v-budget">…</span><span class="when" id="w-budget"></span><span class="meter" aria-hidden="true"><i id="m-budget"></i><b style="left:33.3%"></b><b style="left:50%"></b><b style="left:83.3%"></b></span></div>
      </div>
    </section>
    <section class="box" id="chart-box" aria-label="النشاط في آخر ساعة">
      <h2>النشاط · آخر ٦٠ دقيقة</h2>
      <svg id="chart" viewBox="0 0 600 120" preserveAspectRatio="none" role="img" aria-label="عدد الأحداث في كل دقيقة"></svg>
      <div class="legend"><span><i style="background:var(--in)"></i>وصلت</span><span><i style="background:var(--out)"></i>أُرسلت</span><span><i style="background:var(--voice)"></i>صوت</span><span><i style="background:var(--maai)"></i>معي</span><span><i style="background:var(--bad)"></i>مشاكل</span></div>
    </section>
  </aside>
  <aside id="wall" aria-label="لوحة المراقبة"></aside>
</main>
<section class="view" id="v-market" aria-label="حالة السوق" hidden></section>
<section class="view" id="v-watch" aria-label="المراقبة" hidden></section>
<section class="view" id="v-admin" aria-label="الإدارة" hidden>
  <div class="card"><h2>البوت على هذا الجهاز</h2><div class="acts" id="admin-acts"></div></div>
  <div class="card" id="ul-card" hidden>
    <div class="ul-head"><h2>Ultron</h2><span class="led" id="ul-led"></span><b id="ul-st" role="status"></b><button class="primary" id="ul-start" type="button">تشغيل</button><button id="ul-stop" type="button">إيقاف</button></div>
    <div class="dim" id="ul-note"></div>
    <div class="dim">اكتب بأي صيغة، عربي أو إنجليزي: «ودي أسمع محمد عبده»، «افتح ناجز»، «ارفع الصوت»، «افتح ملف العقد». Claude يفهم الأمر والبوت ينفّذه، حتى لو Ultron واقف.</div>
    <form class="ul-ask" id="ul-form"><input id="ul-text" maxlength="1000" dir="auto" autocomplete="off" placeholder="اكتب الأمر هنا…" aria-label="أمر للابتوب"><button class="primary" id="ul-send" type="submit">أرسل</button></form>
    <ul class="ul-list" id="ul-list" aria-live="polite"></ul>
  </div>
  <div class="card" id="set-card"><h2>إعدادات اللوحة</h2><div class="set" id="set-body"></div></div>
  <div id="admin-body" style="display:grid;gap:12px"></div>
</section>
<section class="view" id="v-log" style="align-content:stretch;grid-template-rows:minmax(0,1fr)" hidden>
  <section class="box" id="log-box" aria-label="السجل">
    <div class="logbar">
      <h2>السجل</h2>
      <input class="search" id="q" type="search" placeholder="ابحث في السجل… ( / )" aria-label="ابحث في السجل">
      <div class="chips" id="chips" role="group" aria-label="نوع السطور"></div>
      <span class="spacer" style="flex:1"></span>
      <label class="tog"><input type="checkbox" id="follow" checked> تابع الجديد</label>
      <button id="copy" type="button">نسخ</button>
    </div>
    <div id="log" tabindex="0" aria-label="سطور السجل" aria-live="off"></div>
  </section>
</section>
<dialog id="pin" aria-labelledby="pin-title">
  <h2 id="pin-title"></h2><p id="pin-say" role="status"></p>
  <div id="dots" aria-hidden="true"></div>
  <div id="pad"></div>
  <div class="acts"><button class="primary" id="pin-ok" type="button">تم</button><button id="pin-no" type="button">إلغاء</button></div>
</dialog>
<dialog id="hc" aria-labelledby="hc-title">
  <div class="hc-head"><h2 id="hc-title">فحص البوت</h2><span class="when" id="hc-at"></span></div>
  <p id="hc-sum" role="status"></p>
  <ul id="hc-list"></ul>
  <div class="hc-foot"><button class="primary" id="hc-again" type="button">افحص مرة ثانية</button><button id="hc-close" type="button">إغلاق</button></div>
</dialog>
<div id="toast" role="status" aria-live="polite"></div>
<script>
var TOKEN = __PANEL_TOKEN__, KEEP = __PANEL_KEEP__;
var KINDS = {
  all: { ar: 'الكل', color: 'var(--ink)' },
  in: { ar: 'وصلت', color: 'var(--in)' },
  out: { ar: 'أُرسلت', color: 'var(--out)' },
  voice: { ar: 'صوت', color: 'var(--voice)' },
  maai: { ar: 'معي', color: 'var(--maai)' },
  wa: { ar: 'واتساب', color: 'var(--wa)' },
  task: { ar: 'مهام', color: 'var(--task)' },
  update: { ar: 'تحديث', color: 'var(--update)' },
  other: { ar: 'عام', color: 'var(--other)' },
  problems: { ar: 'المشاكل', color: 'var(--bad)' }
};
var after = -1, lines = [], restartable = false, failures = 0, filter = 'all', query = '', first = true, state = null, locked = false, down = false, leaving = false;
function $(id) { return document.getElementById(id); }
var NS = 'http://www.w3.org/2000/svg';
function el(name, attrs, parent) { var e = document.createElementNS(NS, name); for (var k in attrs) e.setAttribute(k, attrs[k]); if (parent) parent.appendChild(e); return e; }
function ago(ms) { if (!ms) return 'ما صار'; var s = Math.round((Date.now() - ms) / 1000); if (s < 60) return 'قبل ' + s + ' ث'; var m = Math.round(s / 60); if (m < 60) return 'قبل ' + m + ' د'; var h = Math.round(m / 60); return h < 48 ? 'قبل ' + h + ' س' : 'قبل ' + Math.round(h / 24) + ' يوم'; }
function since(ms) { var m = Math.round((Date.now() - ms) / 60000); if (m < 60) return m + ' دقيقة'; var h = Math.floor(m / 60); return h < 48 ? h + ' ساعة ' + (m % 60) + ' د' : Math.floor(h / 24) + ' يوم'; }
function toast(text) { var t = $('toast'); t.textContent = text; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(function () { t.classList.remove('show'); }, 3200); }

/* ---------- The agents ---------- */
/* The same picture as «وكلاء أسهمي» in the app: the route from the start, through the agents around «معي», to the end. */
var ICON = {
  technical: 'M3 3v18h18 M7 15l4-4 3 3 6-7', news: 'M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z M7 9h6M7 13h10M7 16h7',
  decision: 'M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 1 0 0-17z M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8z', risk: 'M12 3 4.5 6v6c0 4.5 3.2 8 7.5 9 4.3-1 7.5-4.5 7.5-9V6z M9 12l2.2 2.2L15.5 10',
  executor: 'M13 3 5 14h6l-1 7 8-11h-6z', fundamentals: 'M5 20V11M12 20V5M19 20v-6', calendar: 'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z M3 10h18M8 3v4M16 3v4',
  second: 'M4 5h11v8H9l-3 3v-3H4z M15 9h5v8h-2v3l-3-3h-4', holders: 'M9 4.8a3.2 3.2 0 1 0 0 6.4a3.2 3.2 0 1 0 0-6.4z M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6 M16 5.5a3 3 0 0 1 0 5.6M18 14.5c1.9.7 3 2.6 3 5',
  scoring: 'M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 1 0 0-17z M8.5 12.5l2.5 2.5 4.5-5', review: 'M7 4h10a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M9 4h6v3H9z M9 12h6M9 16h4',
  shariah: 'M19 14.5A8 8 0 1 1 10 4a6.5 6.5 0 0 0 9 10.5z', market: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z M3 12h18M12 3c3 3.2 3 14.8 0 18M12 3c-3 3.2-3 14.8 0 18', broker: 'M3 10 12 4l9 6M5 10v8M9.7 10v8M14.3 10v8M19 10v8M3 20.5h18',
  chat: 'M4 5h16v11H10l-5 4v-4H4z', inbox: 'M4 5h16v14H4z M4 13h5l1.5 2.5h3L15 13h5', mic: 'M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21', pen: 'M4 20l1-4L16.5 4.5l3 3L8 19z M14 7l3 3', send: 'M21 3 10 14M21 3l-7 18-4-7-7-4z',
  done: 'M2.5 13l4 4 8-9M11 16l1.5 1.5 8.5-9.5', queue: 'M4 6h16M4 12h16M4 18h10', brain: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z M19 16v4M17 18h4', update: 'M20 11a8 8 0 0 0-14.5-3.5L4 9M4 4v5h5M4 13a8 8 0 0 0 14.5 3.5L20 15M20 20v-5h-5', money: 'M4 7h16v11H4z M4 11h16M8 15h3'
};
var CX = 178, CY = 270, RI = 82, RO = 140, MAIN_AT = [[-135, RI], [-45, RI], [45, RI], [135, RI], [90, RO]];
function at(deg, r) { return [CX + r * Math.cos(deg * Math.PI / 180), CY + r * Math.sin(deg * Math.PI / 180)]; }
function xy(p) { return p[0].toFixed(1) + ' ' + p[1].toFixed(1); }
function glyph(k, x, y, size, color, parent) { var s = el('svg', { x: x - size / 2, y: y - size / 2, width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'stroke-width': 1.9, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', style: 'stroke:' + color }, parent); el('path', { d: ICON[k] || ICON.decision }, s); return s; }
/* The agents' look. Which of the three heads a robot has (antenna, pointed ears, ear pads) comes from its name, so it never changes. */
var botN = 0;
function shell(size, x, y, cls, parent) {
  var s = el('svg', { x: x - size / 2, y: y - size / 2, width: size, height: size, viewBox: '0 0 100 100', 'class': cls, overflow: 'visible' }, parent), id = 'rb' + (botN += 1);
  var gr = el('radialGradient', { id: id, cx: 0.32, cy: 0.18, r: 0.88 }, el('defs', {}, s)); s.paint = 'url(#' + id + ')';
  return [s, gr];
}
function shine(gr, c) { el('stop', { 'stop-color': '#fff' }, gr); el('stop', { offset: 0.34, style: 'stop-color:' + c }, gr); el('stop', { offset: 0.76, style: 'stop-color:' + c + ';stop-opacity:.68' }, gr); el('stop', { offset: 1, 'stop-color': '#172745' }, gr); }
function robot(key, color, x, y, size, parent) {
  var h = 0, i, c = 'var(--' + color + ')', made = shell(size, x, y, 'robot', parent), s = made[0]; for (i = 0; i < key.length; i += 1) h += key.charCodeAt(i);
  shine(made[1], c);
  var b = el('g', { fill: s.paint, style: 'stroke:' + c, 'stroke-width': 1.3 }, s);
  if (h % 3 === 1) { el('path', { d: 'M50 30V10' }, b); el('circle', { cx: 50, cy: 10, r: 5 }, b); } else if (h % 3 === 2) el('path', { d: 'M17 48L16 10L46 28M83 48L84 10L54 28' }, b); else el('rect', { x: 4, y: 39, width: 92, height: 29, rx: 12 }, b);
  el('ellipse', { cx: 50, cy: 83, rx: 21, ry: 11 }, b); el('rect', { x: 12, y: 22, width: 76, height: 58, rx: h % 2 ? 28 : 20 }, b);
  el('rect', { x: 20, y: 34, width: 60, height: 37, rx: 18, fill: '#091426' }, s);
  var e = el('g', { 'class': 'eye', style: 'fill:' + c + ';animation-delay:-' + (h % 50) / 10 + 's' }, s); el('rect', { x: 34, y: 44, width: 8, height: 16, rx: 4 }, e); el('rect', { x: 58, y: 44, width: 8, height: 16, rx: 4 }, e);
  el('path', { d: 'M44 61Q50 67 56 61', fill: 'none', style: 'stroke:' + c, 'stroke-width': 2 }, s);
  return s;
}
function orb(x, y, size, parent) {
  var c = 'var(--tint)', made = shell(size, x, y, 'me-orb', parent), s = made[0]; shine(made[1], c);
  var ring = el('g', { 'class': 'turn', fill: 'none', style: 'stroke:' + c }, s); el('circle', { cx: 50, cy: 50, r: 47, 'stroke-dasharray': '1 4' }, ring); el('ellipse', { transform: 'rotate(35 50 50)', cx: 50, cy: 50, rx: 49, ry: 37 }, ring); el('circle', { cx: 50, cy: 3, r: 3, fill: '#fff', stroke: 'none' }, ring);
  el('circle', { cx: 50, cy: 50, r: 36, fill: s.paint }, s); el('circle', { cx: 50, cy: 50, r: 29, fill: '#092634' }, s);
  var w = el('g', { 'class': 'wave', style: 'stroke:' + c, 'stroke-width': 4, 'stroke-linecap': 'round' }, s); [4, 10, 17, 8, 13, 6, 3].forEach(function (up, j) { el('path', { d: 'M' + (29 + j * 7) + ' ' + (50 - up) + 'v' + up * 2 }, w); });
  return s;
}
/* spec: main (5 agents: id, name, icon, color), start and end (title, sub, tag, icon, color), route (paths), facing (the side the other ring is on: 0 right, 180 left), pick(id). */
function Orbit(spec) {
  var me = this, root = el('g', {}, $('orbits')); me.root = root; me.spec = spec; me.nodes = {}; me.queue = []; me.busy = false; me.sideKey = ''; me.x = 0; me.shown = true;
  me.frame = el('rect', { x: 10, y: 3, width: 336, height: 522, rx: 26, 'class': 'ob-frame' }, root);
  /* Its heading (with the pill that says how it is) above the picture, and its last step under it. */
  me.head = tag('div', 'ohead', null, $('heads')); me.title = tag('h2', '', '', me.head); me.slot = tag('span', '', null, me.head); tag('span', 'grow', null, me.head);
  me.pill = tag('span', 'ob-pill off', null, me.head); tag('i', '', null, me.pill); tag('span', '', '…', me.pill);
  me.now = tag('div', 'now', null, $('nows'));
  root.setAttribute('class', 'ob');
  var p = MAIN_AT.map(function (a) { return xy(at(a[0], a[1])); }), core = CX + ' ' + CY, top = 'M' + CX + ' 56L', bottom = 'L' + CX + ' 474';
  /* The trip of each step: into «معي» for the ones that read, out of it for the ones that act. */
  me.trip = { 0: top + p[0] + 'L' + core, 1: top + p[1] + 'L' + core, 2: 'M' + core + 'L' + p[2], 3: 'M' + p[2] + 'A' + RI + ' ' + RI + ' 0 0 1 ' + p[3], 4: 'M' + p[3] + 'L' + p[4], end: 'M' + p[4] + bottom };
  if (spec.direct) { me.trip[3] = 'M' + core + 'L' + p[3]; me.trip[4] = 'M' + p[2] + 'L' + p[4]; }
  el('circle', { class: 'orbit', cx: CX, cy: CY, r: RI }, root); el('circle', { class: 'orbit outer', cx: CX, cy: CY, r: RO }, root);
  (spec.direct ? [me.trip[0], me.trip[1], 'M' + core + 'L' + p[2] + 'L' + p[4] + bottom, 'M' + core + 'L' + p[3] + 'L' + p[4]] : [me.trip[0], me.trip[1], 'M' + core + 'L' + p[2] + 'A' + RI + ' ' + RI + ' 0 0 1 ' + p[3] + 'L' + p[4] + bottom]).forEach(function (d) { el('path', { class: 'route', d: d }, root); });
  el('circle', { class: 'core', cx: CX, cy: CY, r: 56, fill: 'url(#coreg)' }, root); orb(CX, CY, 70, root); el('text', { class: 'me', x: CX, y: CY + 52 }, root).textContent = 'معي';
  me.sides = el('g', {}, root);
  spec.main.forEach(function (n, i) { var q = at(MAIN_AT[i][0], MAIN_AT[i][1]); me.node(n, q[0], q[1], 20, false, root); });
  ['start', 'end'].forEach(function (k) { me.capsule(k, spec[k], k === 'start' ? 10 : 474); });
}
function pressable(g, name, fn) {
  g.setAttribute('role', 'button'); g.setAttribute('tabindex', '0'); g.setAttribute('aria-label', name);
  g.addEventListener('click', fn); g.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); } });
}
/* What a robot says in a small bubble, in place of its name, while its step runs: fixed words, never what the message or the order holds. */
var SAY = { in: 'وصلت رسالة', voice: 'أسمعها…', write: 'أكتب الرد…', task: 'أنفّذ المهمة', out: 'أرسلت ✓', technical: 'أقرأ الشارت…', news: 'أقرأ الأخبار…', decision: 'أقرّر…', risk: 'أفحص المخاطر', executor: 'أنفّذ الأمر' };
Orbit.prototype.node = function (n, x, y, r, above, parent) {
  var me = this, c = 'var(--' + n.color + ')', half = r * 1.35, g = el('g', { class: 'nd' }, parent);
  el('circle', { class: 'halo', cx: x, cy: y, r: half + 5, style: 'fill:' + c, filter: 'url(#blur)' }, g);
  el('circle', { class: 'ring', cx: x, cy: y, r: half + 4, style: 'fill:none;stroke:' + c }, g);
  el('circle', { class: 'spin', cx: x, cy: y, r: half + 7, style: 'stroke:' + c }, g);
  robot(n.icon || n.id, n.color, x, y, half * 2, el('g', { 'class': 'bob', style: 'animation-delay:-' + (Math.round(x * 7 + y * 3) % 40) / 10 + 's' }, g));
  el('text', { class: 'lbl', x: x, y: above ? y - half - 6 : y + half + 13 }, g).textContent = n.name;
  el('circle', { class: 'flag', cx: x + half * 0.75, cy: y - half * 0.75, r: 5, fill: 'var(--bad)', stroke: 'var(--panel)', 'stroke-width': 1.5 }, g);
  if (SAY[n.id]) { var by = above ? y - half - 6 : y + half + 13, bw = SAY[n.id].length * 6.4 + 20, say = el('g', { class: 'say' }, g); el('rect', { x: x - bw / 2, y: by - 14, width: bw, height: 20, rx: 10 }, say); el('text', { x: x, y: by, direction: 'rtl' }, say).textContent = SAY[n.id]; }
  pressable(g, n.name, function () { if (!locked) me.spec.pick(n.id); });
  me.nodes[n.id] = g;
};
Orbit.prototype.capsule = function (id, c, y) {
  var me = this, ink = 'var(--' + c.color + ')', g = el('g', { class: 'cap' }, me.root);
  el('rect', { class: 'halo', x: 58, y: y - 4, width: 240, height: 52, rx: 26, style: 'fill:' + ink, filter: 'url(#blur)' }, g);
  el('rect', { class: 'body', x: 62, y: y, width: 232, height: 44, rx: 22, style: 'fill:var(--' + c.color + '-soft);stroke:' + ink }, g);
  glyph(c.icon, 273, y + 22, 22, ink, g);
  el('text', { class: 'ttl', x: 252, y: y + 19 }, g).textContent = c.title; var sub = el('text', { class: 'csub', x: 252, y: y + 36 }, g); sub.textContent = c.sub;
  el('rect', { x: 72, y: y + 11, width: 54, height: 22, rx: 11, style: 'fill:' + ink }, g); el('text', { class: 'tag', x: 99, y: y + 26 }, g).textContent = c.tag;
  pressable(g, c.title, function () { if (!locked) me.spec.pick(id); });
  me.nodes[id] = g; g.sub = sub;
};
/* The outer ring: near on the side the picture faces, far on the other, each spread evenly around its middle. */
Orbit.prototype.side = function (near, far) {
  var key = near.concat(['|'], far).map(function (n) { return n.id || n; }).join(); if (key === this.sideKey) return; this.sideKey = key;
  var me = this, face = this.spec.facing; this.sides.textContent = '';
  [[near, face, this.spec.nearStep || 27], [far, face + 180, 30]].forEach(function (g) { g[0].forEach(function (n, i) { var q = at(g[1] + (i - (g[0].length - 1) / 2) * g[2], RO); me.node(n, q[0], q[1], 15, q[1] < CY - 50, me.sides); }); });
};
Orbit.prototype.show = function (on, x, title) {
  this.shown = on; this.x = x; this.root.style.display = on ? '' : 'none'; this.root.setAttribute('transform', 'translate(' + x + ' 0)'); this.head.hidden = this.now.hidden = !on; this.title.textContent = title;
};
Orbit.prototype.state = function (id, cls, bad) { var g = this.nodes[id]; if (g) g.setAttribute('class', (id === 'start' || id === 'end' ? 'cap ' : 'nd ') + (this.hot === id ? 'hot' : cls) + (bad ? ' bad' : '')); };
Orbit.prototype.play = function (steps) { this.queue = this.queue.concat(steps).slice(-14); if (!this.busy) this.next(); };
Orbit.prototype.next = function () {
  var me = this, s = this.queue.shift(); this.busy = Boolean(s); this.hot = s ? s.stop : ''; this.current = s || null; this.root.classList.toggle('busy', this.busy);
  this.spec.redraw(); if (!s) return;
  var i = this.spec.main.map(function (n) { return n.id; }).indexOf(s.stop), trip = this.trip[s.stop === 'end' ? 'end' : i];
  if (trip && this.shown) spark(trip, this.x, s.color || 'tint', i === 0 || i === 1);
  setTimeout(function () { me.next(); }, i === 0 || i === 1 ? 1100 : 1500);
};
/* A light on its way; one that reached «معي» goes on over the bridge to the logo in the middle. */
var calm = matchMedia('(prefers-reduced-motion: reduce)');
function spark(d, dx, color, intoMe) {
  if (calm.matches || document.hidden) return;
  var layer = $('sparks'), path = el('path', { d: d, fill: 'none' }, layer), len = path.getTotalLength(), t0 = performance.now(), g = el('g', { class: 'spark' }, layer);
  el('circle', { r: 8, filter: 'url(#blur-s)', style: 'fill:var(--' + color + ')' }, g); el('circle', { r: 3.8 }, g);
  (function step(now) {
    var f = Math.max(0, Math.min(1, (now - t0) / 950)), pt = path.getPointAtLength(f * len); g.setAttribute('transform', 'translate(' + (pt.x + dx) + ' ' + pt.y + ')');
    if (f < 1) return requestAnimationFrame(step);
    g.remove(); path.remove(); if (intoMe) { var c = dx + CX, side = hubX > c ? 1 : -1; spark('M' + (c + 26 * side) + ' 270L' + (hubX - 28 * side) + ' 270', 0, color, false); }
  })(t0);
}
var hubX = 380;
function pill(o, tone, text) { var p = o.pill; p.className = 'ob-pill ' + tone; p.lastElementChild.textContent = text; }
function now(o, icon, color, name, text, when) {
  var box = o.now, key = [icon, name, text, when].join('|'); if (box.key === key) return; box.key = key; box.textContent = '';
  box.style.background = icon ? 'var(--' + color + '-soft)' : '';
  /* The start and the end of a route are places, not agents: they keep their sign. */
  if (icon) { var s = ['chat', 'done', 'market', 'broker'].indexOf(icon) < 0 ? robot(icon, color, 17, 17, 34, box) : glyph(icon, 12, 12, 24, 'var(--' + color + ')', box); s.removeAttribute('x'); s.removeAttribute('y'); }
  var w = document.createElement('span'); w.className = 'w'; if (name) { var b = document.createElement('b'); b.style.color = 'var(--' + color + ')'; b.textContent = name + ': '; w.append(b); }
  var t = document.createElement('span'); t.dir = 'auto'; t.textContent = text; w.append(t);
  if (when) { var m = document.createElement('time'); m.textContent = ' · ' + new Date(when).toLocaleTimeString('ar-SA-u-nu-latn', { hour: 'numeric', minute: '2-digit' }); w.append(m); }
  box.append(w);
}

/* WhatsApp: what the bot itself is doing, from its own log. */
var WA = [{ id: 'in', name: 'المستقبل', icon: 'inbox', color: 'tech', log: 'in' }, { id: 'voice', name: 'الصوت', icon: 'mic', color: 'rem', log: 'voice' }, { id: 'write', name: 'كاتب الرد', icon: 'pen', color: 'task', log: 'maai' }, { id: 'task', name: 'المهام', icon: 'risk', color: 'mail', log: 'task' }, { id: 'out', name: 'المرسل', icon: 'send', color: 'chat', log: 'out' }];
var WA_SIDE = [{ id: 'queue', name: 'الطابور', color: 'tech' }, { id: 'contacts', name: 'جهات الاتصال', icon: 'holders', color: 'tech' }, { id: 'grok', name: 'Grok', icon: 'brain', color: 'rem' }, { id: 'budget', name: 'حد الذكاء', icon: 'money', color: 'task' }, { id: 'update', name: 'التحديث', color: 'rem' }];
var DID = { in: 'وصلت رسالة وراحت لمعي', voice: 'كتبت رسالة صوتية', write: 'معي يكتب الرد', task: 'أنفّذ مهمة وافقت عليها', out: 'أرسلت الرد' };
var waBad = {}, waLast = null;
var waOrbit = new Orbit({
  main: WA, facing: 180, nearStep: 54, direct: true, redraw: drawAgents,
  start: { title: 'واتساب · الوارد', sub: '…', tag: 'البداية', icon: 'chat', color: 'chat' }, end: { title: 'واتساب · المحادثة', sub: 'الرد يوصل لصاحبه', tag: 'النهاية', icon: 'done', color: 'chat' },
  pick: function (id) { var n = WA.filter(function (x) { return x.id === id; })[0]; go('log'); pick(n ? n.log : { start: 'wa', end: 'out', update: 'update', grok: 'task', contacts: 'maai', queue: 'maai', budget: 'maai' }[id] || 'all'); }
});
waOrbit.side(WA_SIDE.slice(0, 2), WA_SIDE.slice(2));
function stepsOf(l) {
  if (l.level !== 'log') return [];
  if (l.kind === 'in') return [{ stop: 'start' }, { stop: 'in' }];
  if (l.kind === 'voice') return l.said ? [{ stop: 'voice' }] : [];
  if (l.kind === 'maai') return l.writes ? [{ stop: 'write' }] : [];
  if (l.kind === 'task') return [{ stop: 'task' }];
  if (l.kind === 'out') return [{ stop: 'out' }, { stop: 'end' }];
  return [];
}
function react(l) {
  if (l.level !== 'log') {
    waBad[l.kind === 'voice' ? 'voice' : l.kind === 'out' ? 'out' : l.kind === 'task' ? 'task' : l.kind === 'maai' ? 'hub' : 'start'] = Date.now() + 20000;
    if (l.text && (l.level === 'error' || /⚠/.test(l.text))) toast('⚠ ' + l.text.slice(0, 120));
  }
  waOrbit.play(stepsOf(l).map(function (s) { s.at = l.at; s.text = DID[s.stop] || DID[l.kind]; return s; }));
}
/* The last thing the bot did, for the line under its ring when nothing is playing. */
function lastStep() { for (var i = lines.length - 1; i >= 0; i--) { var s = stepsOf(lines[i]).filter(function (x) { return DID[x.stop]; })[0]; if (s) return { stop: s.stop, text: DID[s.stop], at: lines[i].at }; } return null; }
function drawWa() {
  var s = state, t = Date.now(); if (!s) return;
  var ready = s.wa === 'ready', o = waOrbit, off = down || !ready;
  o.root.classList.toggle('awake', !off);
  function bad(id) { return (waBad[id] || 0) > t; }
  WA.forEach(function (n) { o.state(n.id, off ? 'sleep' : n.id === 'voice' && s.voice === 'off' ? 'idle' : '', bad(n.id)); });
  o.state('start', off ? 'sleep' : '', false); o.state('end', off ? 'sleep' : '', false);
  o.nodes.start.sub.textContent = down ? 'البوت متوقف' : { starting: 'يفتح واتساب…', link: 'يحتاج ربط من الجوال', linked: 'يجهّز المحادثات', ready: 'مربوط ويستقبل', lost: 'انفصل، يعيد المحاولة' }[s.wa] || '';
  o.state('queue', off ? 'sleep' : s.queue ? '' : 'idle', false); o.state('contacts', off ? 'sleep' : s.contacts ? '' : 'idle', false); o.state('grok', off ? 'sleep' : s.grok ? '' : 'idle', false);
  o.state('budget', off ? 'sleep' : '', Boolean(s.budget && s.budget.paused)); o.state('update', off ? 'sleep' : s.latest && s.latest !== s.version ? '' : 'idle', false);
  pill(o, down ? 'off' : s.wa === 'link' || s.wa === 'lost' ? 'bad' : o.busy ? 'hot' : ready ? '' : 'off', down ? 'البوت متوقف' : s.wa === 'link' ? 'يحتاج ربط' : s.wa === 'lost' ? 'انفصل' : !ready ? 'يجهّز…' : o.busy ? 'يشتغلون الآن' : s.queue ? s.queue + ' تنتظر الإرسال' : 'جاهزين');
  var cur = o.current && DID[o.current.stop] ? o.current : lastStep(), n = cur && WA.filter(function (x) { return x.id === cur.stop; })[0];
  if (n) now(o, n.icon, n.color, o.busy ? n.name : 'آخر حركة', cur.text, cur.at); else now(o, '', '', '', 'ما فيه حركة من بدأ البوت. اضغط أي وكيل وتشوف سطوره في السجل.');
  var ok = !down && s.maaiAt && t - s.maaiAt < 3 * 60000 && !s.maaiError && !bad('hub'), hub = $('hub');
  hub.setAttribute('class', ok ? '' : 'bad'); $('hub-st').textContent = ok ? 'متصل' : s.maaiAt && !down ? 'متأخر' : 'غير متصل';
  $('bridge').setAttribute('class', 'bridge' + (ok ? ' flow' : ''));
}

/* The market: what MAAI's agents are doing on each desk, asked by the bot every few seconds. */
var MK = [{ id: 'technical', name: 'التحليل الفني', color: 'tech' }, { id: 'news', name: 'الأخبار', color: 'tech' }, { id: 'decision', name: 'القرار', color: 'task' }, { id: 'risk', name: 'بوابة المخاطر', color: 'mail' }, { id: 'executor', name: 'المنفّذ', color: 'chat' }];
var MK_SIDE = { calendar: ['التقويم', 'tech'], second: ['الرأي الثاني', 'task'], fundamentals: ['الأساسيات', 'tech'], holders: ['كبار الملاك', 'tech'], scoring: ['التقييم', 'rem'], review: ['المراجعة', 'rem'], shariah: ['الشرعي', 'rem'] };
var DESK = { sa: 'السعودي', us: 'الأمريكي', crypto: 'الكريبتو' };
var desk = '', deskUntil = 0, seen = {}, asked = null, mk = {}, arranged = '';
['sa', 'us', 'crypto'].forEach(function (id) {
  mk[id] = new Orbit({
    main: MK, facing: 0, redraw: drawAgents,
    start: { title: 'السوق', sub: 'أسعار وأخبار', tag: 'البداية', icon: 'market', color: 'tech' }, end: { title: 'الوسيط · Broker', sub: 'الأوامر توصل هنا', tag: 'النهاية', icon: 'broker', color: 'chat' },
    pick: function (stop) { if (stop === 'start') return go('market'); var mine = asked = { desk: id, stop: stop }; setTimeout(function () { if (asked === mine) asked = null; drawAgents(); }, 12000); drawAgents(); }
  });
});
/* Open: WhatsApp and one desk. Frozen: everyone on one screen, WhatsApp and the three desks, all joined through «معي». */
function arrange() {
  var all = ['sa', 'us', 'crypto'], open = {}; markets().forEach(function (m) { open[m.id] = m.open; });
  /* Frozen: a market's agents come on the wall when it opens and leave when it closes; closed ones wait in the side list. */
  var shown = locked ? all.filter(function (id) { return open[id]; }) : [desk || 'sa'], key = shown.join() + locked; if (key === arranged) return; arranged = key;
  var n = shown.length + 1, alone = n === 1, w = alone ? 476 : n * 404 - 48, x = w - 356; hubX = alone ? 56 : x - 24;
  $('scene').setAttribute('viewBox', '0 0 ' + w + ' 528'); $('hub').setAttribute('transform', 'translate(' + hubX + ' 270)'); $('bridge').setAttribute('d', 'M' + (alone ? hubX : 204) + ' 270L' + (w - 204) + ' 270');
  $('heads').style.gridTemplateColumns = $('nows').style.gridTemplateColumns = 'repeat(' + n + ', minmax(0, 1fr))';
  waOrbit.show(true, x, 'وكلاء الواتساب');
  all.forEach(function (id) { var i = shown.indexOf(id); mk[id].show(i >= 0, i < 0 ? 0 : x - 404 * (i + 1), locked ? 'أسهمي · ' + DESK[id] : 'وكلاء أسهمي'); });
  (mk[shown[0]] || waOrbit).slot.append($('desks'));
}
function markets() { return (state && state.board && state.board.markets) || []; }
function stopName(id) { var n = MK.filter(function (x) { return x.id === id; })[0]; return n || { name: 'الوسيط', icon: 'broker', color: 'chat' }; }
function mins(ms) { return Math.max(0, Math.ceil((ms - Date.now()) / 60000)); }
function hhmm(t) { return new Date(t).toLocaleTimeString('ar-SA-u-nu-latn', { hour: 'numeric', minute: '2-digit' }); }
var PRAYER = { fajr: 'الفجر', dhuhr: 'الظهر', asr: 'العصر', maghrib: 'المغرب', isha: 'العشاء' };
var ALERT_NAME = { pin: 'رقم سري خاطئ', errors: 'أخطاء في البوت', test: 'تنبيه تجريبي' };
var SENT = { whatsapp: 'واتساب', push: 'إشعار', held: 'ما انرسل', failed: 'ما وصل لمعي' };
function alertTone(a) { return a.kind === 'pin' ? 'bad' : a.kind === 'errors' ? 'warn' : a.kind === 'status' ? a.tone : ''; }
function alertLine(a) { return a.kind === 'status' ? (a.items && a.items.length ? a.items.join(' · ') : a.tone === 'good' ? 'رجع كل شي سليم' : 'تنبيه') : (ALERT_NAME[a.kind] || 'تنبيه') + (a.count ? ' · ' + a.count : ''); }
function alertRows(box, list) { list.forEach(function (a) { var r = tag('div', 'wrow', null, box); tag('span', 'led ' + alertTone(a), null, r); var n = tag('span', '', alertLine(a), r); tag('small', '', ' · ' + (SENT[a.sent] || ''), n); tag('b', 'dim', hhmm(a.at), r); }); }
function until(m) { return m < 60 ? m + ' د' : m < 2880 ? Math.round(m / 60) + ' س' : Math.round(m / 1440) + ' يوم'; }
/* Which desk to show: the one picked in the last two minutes, else the one at work, else the one that last did something. */
function chooseDesk() {
  var all = markets(); if (!all.length) return null;
  function last(m) { var e = m.agents.events; return e.length ? Date.parse(e[e.length - 1].at) : 0; }
  if (!(Date.now() < deskUntil) && !(mk[desk] && mk[desk].busy)) desk = all.slice().sort(function (a, b) { return b.agents.running - a.agents.running || last(b) - last(a) || b.open - a.open; })[0].id;
  return all.filter(function (m) { return m.id === desk; })[0] || all[0];
}
function readMarkets() {
  chooseDesk();
  markets().forEach(function (m) {
    var ev = m.agents.events, newest = ev.length ? ev[ev.length - 1].id : 0, before = seen[m.id];
    seen[m.id] = Math.max(before || 0, newest);
    if (before === undefined || !mk[m.id]) return;
    var fresh = ev.filter(function (e) { return e.id > before; });
    if (fresh.length) mk[m.id].play((mk[m.id].busy ? [] : [{ stop: 'start', text: 'وصلت أسعار وأخبار جديدة' }]).concat(fresh.map(function (e) { return { stop: e.stop, text: e.text || stopName(e.stop).name + ' خلّص خطوته', at: e.at }; })));
  });
}
function drawMk(m) {
  var o = mk[m.id], box = $('desks');
  if (!box.children.length) markets().forEach(function (x) { var b = document.createElement('button'); b.type = 'button'; b.textContent = DESK[x.id] || x.name; b.dataset.id = x.id; b.onclick = function () { desk = x.id; deskUntil = Date.now() + 120000; asked = null; drawAgents(); }; box.append(b); });
  Array.prototype.forEach.call(box.children, function (b) { b.setAttribute('aria-pressed', b.dataset.id === desk); });
  var a = m.agents, stale = down || !state.boardAt || Date.now() - state.boardAt > 3 * 60000, sleep = !m.open || a.halted || stale, count = 0;
  o.root.classList.toggle('awake', !sleep);
  var ring = a.side.filter(function (x) { return MK_SIDE[x.id]; }).map(function (x) { return { id: x.id, name: MK_SIDE[x.id][0], color: MK_SIDE[x.id][1] }; });
  /* As in the app: the ones that read (and the second opinion) on one side, the ones that learn on the other. */
  o.side(ring.filter(function (n) { return n.color !== 'rem'; }), ring.filter(function (n) { return n.color === 'rem'; }));
  a.main.forEach(function (x) { count += x.enabled; o.state(x.id, sleep ? 'sleep' : x.enabled ? '' : 'idle', x.failed); });
  a.side.forEach(function (x) { count += x.on; o.state(x.id, sleep ? 'sleep' : x.on ? '' : 'idle', false); });
  o.state('start', sleep ? 'sleep' : '', false); o.state('end', sleep ? 'sleep' : '', false);
  o.nodes.start.sub.textContent = (DESK[m.id] || '') + ' · ' + (m.open ? 'مفتوح' : 'مقفل'); o.nodes.end.sub.textContent = 'الأوامر توصل هنا · ' + (a.live ? 'حقيقي' : 'تجريبي');
  var next = a.nextAt ? mins(Date.parse(a.nextAt)) : null;
  pill(o, stale || a.halted || !m.open ? 'off' : a.running || o.busy ? 'hot' : '', (stale ? 'ما وصل تحديث' : a.halted ? 'متوقفين' : a.running || (o.busy && m.open) ? 'يشتغلون الآن' : !m.open ? 'نايمين · يفتح بعد ' + until(m.minutesToChange) : count + ' جاهزين' + (next === null ? '' : next ? ' · الجولة بعد ' + next + ' د' : ' · الجولة الحين')));
  var ev = a.events, c = o.current, e;
  if (asked && asked.desk === m.id && !o.busy) {
    var q = asked.stop; e = ev.filter(function (x) { return x.stop === q; }).pop(); var name = MK_SIDE[q] ? { name: MK_SIDE[q][0], color: MK_SIDE[q][1], icon: q } : q === 'end' ? stopName('end') : { name: stopName(q).name, color: stopName(q).color, icon: q };
    now(o, name.icon, name.color, name.name, e ? e.text : MK_SIDE[q] ? 'تفاصيله في معي ← أسهمي.' : 'ما له حركة قريبة.', e && e.at); return;
  }
  e = c || ev[ev.length - 1];
  if (!e) return now(o, '', '', '', 'ما فيه حركة مسجلة لهذا السوق.');
  var who = c && c.stop === 'start' ? { name: 'السوق', color: 'tech', icon: 'market' } : stopName(e.stop);
  now(o, who.icon || e.stop, who.color, c ? who.name : 'آخر حركة', e.text || who.name + ' خلّص خطوته', e.at);
}
function drawAgents() {
  if (!waOrbit || !mk || !mk.crypto) return;
  chooseDesk(); arrange(); drawWa();
  var all = markets(); all.forEach(function (m) { if (mk[m.id] && mk[m.id].shown) drawMk(m); });
  if (!all.length) Object.keys(mk).forEach(function (id) { mk[id].root.classList.remove('awake'); now(mk[id], '', '', '', 'ينتظر حالة وكلاء السوق من معي…'); });
  drawStrip(); drawAlerts(); drawWall(); drawWx();
}
/* Today's weather, up with the battery and the network. */
function drawWx() {
  var w = state && state.weather, p = $('p-wx'); p.hidden = !(w && typeof w.temp === 'number'); if (p.hidden) return;
  var k = WX[w.code] || ['🌡️', '']; $('i-wx').textContent = k[0]; $('v-wx').textContent = '\u2066' + w.temp + '°\u2069'; $('c-wx').textContent = [k[1], w.city].filter(Boolean).join(' · ');
  p.title = (typeof w.max === 'number' ? 'العظمى ' + w.max + '° · الصغرى ' + w.min + '°' : '') + (typeof w.wind === 'number' ? ' · رياح ' + w.wind + ' كم/س' : '');
}
/* Under the pictures: MAAI's own agents, and what the bot counted since it started. */
function drawStrip() {
  var s = state, box = $('strip'); if (!s) return;
  var a = (s.board && s.board.admin && s.board.admin.agents) || [], c = s.counts || {}, key = JSON.stringify([a, c, locked]); if (box.key === key) return; box.key = key; box.textContent = '';
  if (a.length) tag('b', '', 'وكلاء معي:', box);
  a.forEach(function (x) { var p = tag('span', 'pill' + (x.enabled ? '' : ' off'), null, box); tag('span', 'led' + (x.enabled ? ' good' : ''), null, p); tag('span', '', x.name, p); });
  if (locked) tag('span', '', 'وصلت ' + (c.in || 0) + ' · أُرسلت ' + (c.out || 0) + ' · صوت ' + (c.voice || 0) + ' · تنبيهات ' + (c.problems || 0), box).style.marginInlineStart = 'auto';
}
/* This computer: its battery and its network, as the browser knows them. */
function drawNet() { var c = navigator.connection, on = navigator.onLine; $('l-net').className = 'led ' + (on ? 'good' : 'bad'); $('v-net').textContent = on ? 'متصلة' : 'مقطوعة'; $('p-net').title = on && c && c.downlink ? 'السرعة التقريبية ' + c.downlink + ' Mb' : ''; if (typeof alertKey === 'string') { drawAlerts(); drawWall(); } }
addEventListener('online', drawNet); addEventListener('offline', drawNet); if (navigator.connection && navigator.connection.addEventListener) navigator.connection.addEventListener('change', drawNet); drawNet();
if (navigator.getBattery) navigator.getBattery().then(function (b) {
  function draw() { var p = Math.round(b.level * 100); $('p-bat').hidden = false; $('l-bat').className = 'led ' + (b.charging || p >= lim().warn ? 'good' : p < lim().bad ? 'bad' : 'warn'); $('v-bat').textContent = '\u2066' + p + '%\u2069' + (b.charging ? ' ⚡' : ''); $('p-bat').title = b.charging ? 'على الشاحن' : 'بدون شاحن'; power = { level: p, charging: b.charging }; drawAlerts(); drawWall(); call('/api/power?level=' + p + '&charging=' + (b.charging ? 1 : 0), { method: 'POST' }).catch(function () {}); }
  b.addEventListener('levelchange', draw); b.addEventListener('chargingchange', draw); draw();
}, function () {});
/* The clock also sets the sky behind the robots: dawn, day, dusk or night by this computer's hour. */
function clock() { var d = new Date(), h = d.getHours(); $('now').textContent = d.toLocaleTimeString('ar-SA-u-nu-latn', { hour: 'numeric', minute: '2-digit' }); document.body.setAttribute('data-part', h >= 5 && h < 7 ? 'dawn' : h >= 7 && h < 17 ? 'day' : h >= 17 && h < 19 ? 'dusk' : 'night'); }

/* ---------- The other views ---------- */
function lim() { var l = state && state.limits; return { warn: (l && l.warn) || 50, bad: (l && l.bad) || 15 }; }
function tag(name, cls, text, parent) { var e = document.createElement(name); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = text; if (parent) parent.append(e); return e; }
function pct(n) { return '\u2066' + (n > 0 ? '+' : '') + n.toFixed(2) + '%\u2069'; }
function toneOf(n) { return n > 0 ? 'up' : n < 0 ? 'down' : ''; }
var MOOD = { strong_up: 'صاعد بقوة', up: 'إيجابي', mixed: 'متذبذب', down: 'سلبي', strong_down: 'هابط بقوة' };
var view = 'agents', drawnBoard = '';
function go(v) {
  view = v; ['agents', 'market', 'watch', 'admin', 'log'].forEach(function (x) { $('v-' + x).hidden = x !== v; });
  Array.prototype.forEach.call($('nav').querySelectorAll('button'), function (b) { if (b.dataset.view === v) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  if (v === 'log') drawLog();
}
Array.prototype.forEach.call($('nav').querySelectorAll('button'), function (b) { b.onclick = function () { go(b.dataset.view); }; });
function stat(parent, name, value) { var s = tag('div', 'stat', null, parent); tag('span', '', name, s); tag('b', '', value, s).dir = 'auto'; }
function drawMarket(b) {
  var root = $('v-market'), cards = tag('div', 'cards'); root.textContent = ''; root.append(cards);
  b.markets.forEach(function (m) {
    var c = tag('div', 'card', null, cards), h = tag('div', 'between', null, c); tag('h2', '', DESK[m.id] || m.name, h);
    var p = tag('span', 'ob-pill' + (m.open ? '' : ' off'), null, h); tag('i', '', null, p); tag('span', '', m.open ? (m.id === 'crypto' ? 'مفتوح دائماً' : 'مفتوح · يقفل بعد ' + until(m.minutesToChange)) : (m.label === 'holiday' ? 'إجازة' : m.label === 'weekend' ? 'نهاية الأسبوع' : 'مقفل') + ' · يفتح بعد ' + until(m.minutesToChange), p);
    if (m.index) { tag('div', 'dim', m.indexName, c); var r = tag('div', 'between', null, c); tag('span', 'big', m.index.value.toLocaleString('en', { maximumFractionDigits: 2 }), r); tag('b', toneOf(m.index.changePct), pct(m.index.changePct), r).style.fontSize = '18px'; } else tag('div', 'dim', 'المؤشر ما وصل للحين.', c);
    var n = m.breadth.up + m.breadth.down + m.breadth.flat;
    if (n) {
      tag('div', '', 'النبض: ' + (MOOD[m.mood] || m.mood), c);
      var bar = tag('div', 'breadth', null, c); [['up', 'good'], ['flat', 'line'], ['down', 'bad']].forEach(function (x) { if (m.breadth[x[0]]) { var i = tag('i', '', null, bar); i.style.flex = m.breadth[x[0]]; i.style.background = 'var(--' + x[1] + ')'; } });
      tag('div', 'dim', m.breadth.up + ' طالع · ' + m.breadth.down + ' نازل · ' + m.breadth.flat + ' ثابت', c);
      var mv = tag('div', 'movers', null, c); [['الأكثر ارتفاعاً', m.gainers], ['الأكثر انخفاضاً', m.losers]].forEach(function (x) { var d = tag('div', '', null, mv); tag('h3', '', x[0], d); if (!x[1].length) tag('p', 'dim', 'ما فيه', d); x[1].forEach(function (g) { var l = tag('p', '', null, d); tag('span', '', g.name, l); tag('b', toneOf(g.changePct), pct(g.changePct), l); }); });
    } else tag('div', 'dim', 'الأسعار ما وصلت للحين.', c);
    m.reasons.forEach(function (x) { tag('div', 'dim', '• ' + x, c); });
    tag('div', 'dim', (m.simulated ? 'أسعار تجريبية' : 'الأسعار') + (m.asOf ? ' حتى ' + new Date(m.asOf).toLocaleString('ar-SA-u-ca-gregory-nu-latn', { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : ''), c);
  });
}
var LEVEL = { ok: 'good', warn: 'warn', fail: 'bad', off: '' }, SAYS = { ok: 'سليم', warn: 'تنبيه', fail: 'مشكلة', off: 'غير مستخدم' };
function drawWatch(b) {
  var root = $('v-watch'), c = tag('div', 'card'), h = tag('div', 'between', null, c), rank = { fail: 0, warn: 1, ok: 2, off: 3 }; root.textContent = ''; root.append(c);
  tag('h2', '', 'صحة معي', h); var p = tag('span', 'ob-pill' + (b.health.status === 'ok' ? '' : ' bad'), null, h); tag('i', '', null, p); tag('span', '', b.health.status === 'ok' ? 'كل شي شغال' : b.health.status === 'warn' ? 'فيه تنبيه' : 'فيه مشكلة', p);
  var g = tag('div', 'checks', null, c);
  b.health.checks.slice().sort(function (x, y) { return rank[x.status] - rank[y.status]; }).forEach(function (x) { var r = tag('div', 'check', null, g); tag('span', 'led ' + LEVEL[x.status], null, r); tag('b', '', x.name, r); tag('span', 'dim', SAYS[x.status], r); if (x.detail) tag('small', '', x.detail, r); });
  var s = tag('div', 'card', null, root); tag('h2', '', 'موقعك الثاني · آخر ٧ أيام', s);
  if (!b.site.configured) tag('div', 'dim', 'مفتاح المراقبة غير مضاف في الخادم.', s); else if (!b.site.ok) tag('div', 'dim', 'الموقع ما رد الحين؛ يعيد المحاولة لحاله.', s); else if (!b.site.groups.length) tag('div', 'dim', 'الموقع رد بدون أرقام.', s);
  b.site.groups.forEach(function (x) { if (x.title) tag('h3', '', x.title, s); var d = tag('div', 'stats', null, s); x.tiles.forEach(function (t) { stat(d, t.name || 'القيمة', t.value); }); });
}
function money(n) { return '\u2066$' + n.toFixed(2) + '\u2069'; }
function drawAdmin(b) {
  var root = $('admin-body'), a = b.admin; root.textContent = '';
  if (!a || locked) return;
  var c = tag('div', 'card', null, root), h = tag('div', 'between', null, c); tag('h2', '', 'إدارة معي', h);
  if (state.app) { var acts = tag('div', 'acts', null, h), link = tag('a', '', 'افتح الإدارة في معي', acts); link.href = state.app + '/#/admin'; link.target = '_blank'; link.rel = 'noopener'; }
  var s = tag('div', 'stats', null, c); stat(s, 'بطاقات تنتظر موافقتك', a.waiting); stat(s, 'صرف Claude اليوم', money(a.spentToday)); stat(s, 'حد القراءة اليومي', money(a.dailyBudget)); stat(s, 'طلبات اليوم', a.requestsToday); stat(s, 'نسخة الخادم', a.version || '—'); stat(s, 'الخادم شغال من', since(Date.parse(a.startedAt)));
  var al = tag('div', 'card', null, root), ah = tag('h2', '', 'التنبيهات اللي انرسلت لك', al); if (state.quiet) tag('span', 'dim', ' 🌙 وقت الهدوء: الأحمر فقط، والباقي ينتظر للصبح', ah);
  if (state.alerts && state.alerts.length) alertRows(al, state.alerts); else tag('div', 'dim', 'ما انرسل شي من تشغيل البوت', al);
  var w = tag('div', 'card', null, root); tag('h2', '', 'وكلاء معي', w); var g = tag('div', 'checks', null, w);
  a.agents.forEach(function (x) { var r = tag('div', 'check', null, g); tag('span', 'led' + (x.enabled ? ' good' : ''), null, r); tag('b', '', x.name, r); tag('span', 'dim', x.enabled ? 'مفعّل' : 'موقوف', r); });
  tag('div', 'dim', 'التعديل والموافقات من تطبيق معي؛ هذي الشاشة للعرض.', w);
}
function drawBoard() {
  var b = state && state.board, at = state && state.boardAt; $('board-at').textContent = at ? 'تحديث معي ' + ago(at) : '';
  if (!b) { ['v-market', 'v-watch'].forEach(function (id) { if (!$(id).children.length) tag('div', 'card', 'ينتظر أول تحديث من معي…', $(id)); }); return; }
  var key = b.at + locked; if (key === drawnBoard) return; drawnBoard = key;
  readMarkets(); drawMarket(b); drawWatch(b); drawAdmin(b);
}

/* ---------- Frozen: a screen to look at, opened only with the PIN ---------- */
var typed = '', pinStep = null;
function dots() { var d = $('dots'); d.textContent = ''; for (var i = 0; i < Math.max(4, typed.length); i++) tag('i', i < typed.length ? 'on' : '', null, d); }
/* Asks for each PIN in turn, then hands them to done(), which answers with an error to show or nothing. */
function askPin(title, steps, done) {
  pinStep = { steps: steps, got: [], done: done, sending: false }; typed = ''; $('pin-title').textContent = title; pinSay(steps[0]); dots(); if (!$('pin').open) $('pin').showModal(); $('pin-ok').focus();
}
function pinSay(text, bad) { $('pin-say').textContent = text; $('pin-say').className = bad ? 'bad' : ''; }
function pinKey(k) {
  if (!pinStep || pinStep.sending) return;
  if (k === 'del') typed = typed.slice(0, -1); else if (typed.length < 8) typed += k;
  dots();
}
function pinDone() {
  var p = pinStep; if (!p || p.sending) return;
  if (typed.length < 4) return pinSay('الرقم السري من ٤ إلى ٨ أرقام.', true);
  p.got.push(typed); typed = ''; dots();
  if (p.got.length < p.steps.length) return pinSay(p.steps[p.got.length]);
  p.sending = true; pinSay('لحظة…');
  p.done(p.got).then(function () { pinStep = null; $('pin').close(); }, function (e) { p.sending = false; p.got = []; pinSay(e.message + (p.steps.length > 1 ? ' ' + p.steps[0] : ''), true); });
}
[1, 2, 3, 4, 5, 6, 7, 8, 9, 'del', 0].forEach(function (k) { var b = tag('button', '', k === 'del' ? '⌫' : k, $('pad')); b.type = 'button'; if (k === 'del') b.setAttribute('aria-label', 'امسح رقم'); b.onclick = function () { pinKey(String(k)); }; });
$('pin-ok').onclick = pinDone; $('pin-no').onclick = function () { $('pin').close(); }; $('pin').addEventListener('close', function () { pinStep = null; typed = ''; });
function same(got) { return got[got.length - 1] === got[got.length - 2] ? null : Promise.reject(new Error('الرقمين ما تطابقوا.')); }
function post(path, body) { return call(path, { method: 'POST', body: JSON.stringify(body || {}) }); }
function hold() {
  /* Full screen, with the keys the browser may keep (Esc, Alt+Tab, Windows): only a page in full screen can ask. */
  var full = document.fullscreenElement ? Promise.resolve() : document.documentElement.requestFullscreen();
  full.then(function () { if (navigator.keyboard && navigator.keyboard.lock) return navigator.keyboard.lock(); }).catch(function () {});
}
function setLocked(on) {
  if (on === locked) return false; locked = on; document.body.classList.toggle('locked', on);
  lines = []; after = -1; first = true; drawnBoard = ''; $('log').textContent = ''; $('q').value = ''; query = ''; asked = null; [waOrbit, mk.sa, mk.us, mk.crypto].forEach(function (o) { o.queue = []; o.current = null; }); if ($('hc').open) $('hc').close(); $('hc-list').textContent = ''; $('toast').classList.remove('show');
  if (on) { go('agents'); $('admin-body').textContent = ''; hold(); } else if (navigator.keyboard && navigator.keyboard.unlock) navigator.keyboard.unlock();
  drawAgents();
  return true;
}
$('freeze').onclick = function () {
  hold();
  if (state && state.hasPin) return post('/api/lock').then(function () { setLocked(true); }, function (e) { toast(e.message); });
  askPin('رقم سري لفتح الشاشة', ['اختر رقم من ٤ إلى ٨ أرقام. ينحفظ على هذا الجهاز فقط.', 'اكتبه مرة ثانية.'], function (g) { return (same(g) || post('/api/lock', { pin: g[0] })).then(function () { setLocked(true); }); });
};
$('unlock').onclick = function () { hold(); askPin('فتح الشاشة', ['اكتب الرقم السري.'], function (g) { return post('/api/unlock', { pin: g[0] }).then(function () { setLocked(false); toast('انفتحت الشاشة ✓'); }); }); };
/* The panel's own settings: built once, filled from the bot until the user touches them, saved with one button. */
var CITIES = [['الرياض', '24.71,46.68'], ['جدة', '21.54,39.17'], ['مكة المكرمة', '21.42,39.83'], ['المدينة المنورة', '24.47,39.61'], ['الدمام', '26.43,50.1'], ['الخبر', '26.28,50.21'], ['الطائف', '21.27,40.42'], ['أبها', '18.22,42.51'], ['تبوك', '28.38,36.57'], ['بريدة', '26.33,43.97'], ['حائل', '27.52,41.69'], ['جازان', '16.89,42.55'], ['نجران', '17.49,44.13'], ['الجبيل', '27,49.66'], ['ينبع', '24.09,38.06']];
var setForm = null, setDirty = false;
function hourName(h) { return (h % 12 || 12) + ' ' + (h < 12 ? 'ص' : 'م'); }
function buildSettings() {
  var root = $('set-body'), f = {};
  function row(label) { var r = tag('label', 'set-row', null, root); tag('span', '', label, r); return tag('span', 'set-in', null, r); }
  function pick(parent, items) { var e = tag('select', '', null, parent); items.forEach(function (x) { var o = tag('option', '', x[1], e); o.value = x[0]; }); e.onchange = function () { setDirty = true; }; return e; }
  function num(parent) { var e = tag('input', '', null, parent); e.type = 'number'; e.min = 5; e.max = 95; e.step = 5; e.inputMode = 'numeric'; e.oninput = function () { setDirty = true; }; return e; }
  var hours = []; for (var h = 0; h < 24; h++) hours.push([String(h), hourName(h)]);
  var q = row('وقت الهدوء (الأحمر فقط)'); f.quietOn = pick(q, [['on', 'مفعّل'], ['off', 'موقوف']]); tag('span', 'dim', 'من', q); f.from = pick(q, hours); tag('span', 'dim', 'إلى', q); f.to = pick(q, hours);
  var w = row('مدينة الجو'); f.city = pick(w, CITIES.map(function (c) { return [c[1] + ',' + c[0], c[0]]; }).concat([['off', 'بدون الجو']]));
  var b = row('البطارية'); tag('span', 'dim', 'أصفر تحت', b); f.warn = num(b); tag('span', 'dim', '٪ · أحمر تحت', b); f.bad = num(b); tag('span', 'dim', '٪', b);
  var acts = tag('div', 'acts', null, root), save = tag('button', 'primary', 'احفظ', acts); save.type = 'button';
  save.onclick = function () {
    var body = { quiet: f.quietOn.value === 'off' ? 'off' : f.from.value + '-' + f.to.value, warn: Number(f.warn.value), bad: Number(f.bad.value) };
    if (f.city.value !== 'keep') body.weather = f.city.value;
    post('/api/settings', body).then(function () { setDirty = false; toast('انحفظت الإعدادات ✓'); tick(); }, function (e) { toast(e.message || 'ما انحفظ'); });
  };
  return f;
}
function fillSettings() {
  var v = state && state.settings; $('set-card').hidden = !v;
  if (!v || setDirty) return;
  if (!setForm) setForm = buildSettings();
  var f = setForm, m = /^(\d+)-(\d+)$/.exec(v.quiet || '');
  f.quietOn.value = m ? 'on' : 'off'; f.from.value = m ? m[1] : '23'; f.to.value = m ? m[2] : '7';
  var known = false, i; for (i = 0; i < f.city.options.length; i++) if (f.city.options[i].value === v.weather && f.city.options[i].value !== 'keep') known = true;
  var keep = f.city.querySelector('option[value="keep"]');
  if (known) { if (keep) keep.remove(); f.city.value = v.weather; }
  else { if (!keep) { keep = tag('option', '', '', f.city); keep.value = 'keep'; } keep.textContent = (String(v.weather).split(',')[2] || 'مكان مخصص') + ' (من ملف الإعدادات)'; f.city.value = 'keep'; }
  f.warn.value = v.warn; f.bad.value = v.bad;
}
/* Ultron: the other assistant on this computer. The bot runs it and passes it orders; this card only shows and asks. */
var ulKey = '';
function drawUltron() {
  var u = state && state.ultron; $('ul-card').hidden = !u; if (!u) return;
  var key = JSON.stringify(u); if (key === ulKey) return; ulKey = key;
  $('ul-led').className = 'led ' + ({ on: u.mouse ? 'warn' : 'good', starting: 'warn', off: u.problem ? 'bad' : '' }[u.state] || '');
  $('ul-st').textContent = u.state === 'on' ? (u.mouse ? 'شغّال، والتحكم بالماوس مفتوح' : 'شغّال') : u.state === 'starting' ? 'جاري التشغيل… (أول مرة ياخذ دقايق)' : u.state === 'none' ? 'مو مثبّت' : 'واقف';
  $('ul-note').textContent = u.state === 'none' ? 'ما لقيت مجلد OpenUltron مثبّت على سطح المكتب. إذا هو في مكان ثاني حط مساره في ملف .env باسم ULTRON_DIR.' : u.problem ? u.problem : u.mouse ? 'اضغط «إيقاف» ثم «تشغيل» من هنا عشان يشتغل بدون تحكم بالماوس. قبلها ما ينفّذ إلا الأوامر المباشرة.' : 'التحكم بالماوس مقفل. والأفعال اللي تحتاج موافقة ما تتنفّذ في هذي المرحلة.';
  $('ul-start').hidden = u.state !== 'off'; $('ul-stop').hidden = u.state !== 'on' && u.state !== 'starting';
  
  var list = $('ul-list'); list.textContent = '';
  u.log.forEach(function (x) {
    var li = tag('li', '', null, list); tag('span', 'dim', (x.from === 'site' ? 'من الموقع · ' : 'من هنا · ') + ago(x.at), li);
    var q = tag('p', '', null, li); tag('b', '', x.text, q).dir = 'auto';
    var a = tag('p', x.ok === false ? 'bad' : '', x.ok === null ? 'ينتظر الرد…' : x.output, li); a.dir = 'auto';
  });
}
$('ul-start').onclick = function () { $('ul-start').disabled = true; post('/api/ultron/start').then(function () { toast('يشغّل Ultron…'); }, function (e) { toast(e.message); }).then(function () { $('ul-start').disabled = false; }); };
$('ul-stop').onclick = function () { if (!confirm('توقّف Ultron؟')) return; $('ul-stop').disabled = true; post('/api/ultron/stop').then(function () { toast('وقف Ultron ✓'); }, function (e) { toast(e.message); }).then(function () { $('ul-stop').disabled = false; }); };
$('ul-form').onsubmit = function (e) {
  e.preventDefault(); var text = $('ul-text').value.trim(); if (!text) return;
  post('/api/ultron/ask', { text: text }).then(function () { $('ul-text').value = ''; }, function (err) { toast(err.message); });
};
function changePin() {
  var has = state && state.hasPin, steps = (has ? ['اكتب الرقم الحالي.'] : []).concat(['الرقم الجديد، من ٤ إلى ٨ أرقام.', 'اكتبه مرة ثانية.']);
  askPin(has ? 'تغيير الرقم السري' : 'رقم سري لفتح الشاشة', steps, function (g) { return (same(g) || post('/api/pin', { old: has ? g[0] : '', pin: g[g.length - 1] })).then(function () { toast('انحفظ الرقم السري ✓'); }); });
}
[['فحص البوت', function () { $('health').onclick(); }], ['أرسل الحين', function () { $('sync').onclick(); }], ['إعادة تشغيل', function () { $('restart').onclick(); }], ['تنبيه تجريبي', function () { call('/api/test-alert', { method: 'POST' }).then(function () { toast('أُرسل: يوصلك على رقم التنبيهات خلال ثواني'); }, function (e) { toast(e.message || 'ما انرسل'); }); }], ['غيّر الرقم السري', changePin]].forEach(function (x) { var b = tag('button', '', x[0], $('admin-acts')); b.type = 'button'; b.onclick = x[1]; });
addEventListener('pointerdown', function () { if (locked && !document.fullscreenElement) hold(); });
addEventListener('contextmenu', function (e) { if (locked) e.preventDefault(); });
addEventListener('beforeunload', function (e) { if (locked && !leaving) e.preventDefault(); });

/* The linking code as the bot's window prints it (half blocks, two rows a line), drawn as a picture a phone can scan. */
function drawQr(text, box) {
  var rows = text.split('\n').filter(function (r) { return r.length; }), n = Math.max.apply(null, rows.map(function (r) { return r.length; })), k = 6, c = document.createElement('canvas'), g = c.getContext('2d');
  c.width = n * k; c.height = rows.length * 2 * k; c.className = 'qr'; g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.fillStyle = '#000';
  rows.forEach(function (r, y) { for (var x = 0; x < r.length; x++) { var ch = r.charAt(x); if (ch === ' ' || ch === '\u2584') g.fillRect(x * k, y * 2 * k, k, k); if (ch === ' ' || ch === '\u2580') g.fillRect(x * k, (y * 2 + 1) * k, k, k); } });
  box.append(c);
}
/* ---------- Alerts: one colour for the whole place ---------- */
/* What needs a look: the bot's own alertsOf (it decides the messages to the alert number with the same rules). */
__ALERTS_FN__;
var power = null, alertKey = '', redKeys = {}, lastBeep = 0, audio = null, sound = true;
try { sound = localStorage.getItem('panel-sound') !== 'off'; } catch (e) {}
/* Browsers allow sound only after a press: the first press anywhere (the freeze button, the PIN) opens it. */
addEventListener('pointerdown', function () { try { audio = audio || new (window.AudioContext || window.webkitAudioContext)(); if (audio.state === 'suspended') audio.resume(); } catch (e) {} });
function beep() {
  if (!sound || !audio || audio.state !== 'running') return; lastBeep = Date.now();
  [[880, 0], [660, .22], [880, .44]].forEach(function (n) { var o = audio.createOscillator(), g = audio.createGain(), at = audio.currentTime + n[1]; o.frequency.value = n[0]; g.gain.setValueAtTime(.0001, at); g.gain.exponentialRampToValueAtTime(.25, at + .02); g.gain.exponentialRampToValueAtTime(.0001, at + .2); o.connect(g); g.connect(audio.destination); o.start(at); o.stop(at + .22); });
}
function drawBell() { var b = $('bell'); b.textContent = sound ? '🔔' : '🔕'; b.setAttribute('aria-pressed', sound); }
$('bell').onclick = function () { sound = !sound; try { localStorage.setItem('panel-sound', sound ? 'on' : 'off'); } catch (e) {} drawBell(); if (sound) setTimeout(beep, 50); };
drawBell();
function drawAlerts() {
  var list = alertsOf(state, { now: Date.now(), down: down, online: navigator.onLine, battery: power, limits: state && state.limits }), tone = !list.length ? 'good' : list[0].tone, reds = {}, fresh = false;
  list.forEach(function (a) { if (a.tone === 'bad') { reds[a.text] = 1; if (!redKeys[a.text]) fresh = true; } }); redKeys = reds;
  /* A new red rings once, and a red left standing rings again every two minutes. */
  if (fresh || (tone === 'bad' && Date.now() - lastBeep > 120000)) beep();
  var frames = { wa: '' }; list.forEach(function (a) { if (a.who && frames[a.who] !== 'bad') frames[a.who] = a.tone; });
  [['wa', waOrbit], ['sa', mk.sa], ['us', mk.us], ['crypto', mk.crypto]].forEach(function (x) { if (x[1]) x[1].frame.setAttribute('class', 'ob-frame ' + (frames[x[0]] || '')); });
  var key = JSON.stringify(list) + (state ? 1 : 0); if (key === alertKey) return; alertKey = key;
  $('alertbar').className = tone; document.title = (tone === 'bad' ? '🔴 ' : tone === 'warn' ? '🟡 ' : '') + 'مكتب معي';
  $('al-head').textContent = !state && !down ? 'يقرأ الحالة…' : !list.length ? 'كل شي سليم' : list[0].text;
  var box = $('al-list'); box.textContent = ''; list.slice(1, 4).forEach(function (a) { tag('span', 'al-chip', (a.tone === 'bad' ? '● ' : '') + a.text, box); });
  if (list.length > 4) tag('span', 'al-chip', '+' + (list.length - 4), box);
}

/* ---------- The wall: what a room watches, beside the pictures (frozen only) ---------- */
var WX = { 0: ['☀️', 'صحو'], 1: ['🌤️', 'صحو غالبًا'], 2: ['⛅', 'غائم جزئيًا'], 3: ['☁️', 'غائم'], 45: ['🌫️', 'ضباب'], 48: ['🌫️', 'ضباب'], 51: ['🌦️', 'رذاذ'], 53: ['🌦️', 'رذاذ'], 55: ['🌦️', 'رذاذ'], 61: ['🌧️', 'مطر خفيف'], 63: ['🌧️', 'مطر'], 65: ['🌧️', 'مطر غزير'], 71: ['🌨️', 'ثلج'], 73: ['🌨️', 'ثلج'], 75: ['🌨️', 'ثلج'], 80: ['🌦️', 'زخات'], 81: ['🌧️', 'زخات'], 82: ['⛈️', 'زخات قوية'], 95: ['⛈️', 'عواصف رعدية'], 96: ['⛈️', 'عواصف وبَرَد'], 99: ['⛈️', 'عواصف وبَرَد'] };
var wallKey = '';
function meter(box, name, v, tone) { if (typeof v !== 'number') return; var r = tag('div', 'gauge ' + (tone !== undefined ? tone : v >= 92 ? 'bad' : v >= 80 ? 'warn' : ''), null, box); tag('span', '', name, r); tag('u', '', null, tag('i', '', null, r)).style.width = Math.max(2, Math.min(100, v)) + '%'; tag('b', '', v + '%', r); }
function drawWall() {
  var s = state, root = $('wall'); if (!locked || !s) return;
  var b = s.board, d = s.device || {}, key = JSON.stringify([b && b.at, d, power, navigator.onLine, s.quiet, s.alerts && s.alerts.length && s.alerts[0].at, Math.floor(Date.now() / 60000)]); if (key === wallKey) return; wallKey = key; root.textContent = '';
  var c = tag('div', 'card', null, root), h = tag('h2', '', 'الأسواق', c);
  markets().forEach(function (m) {
    var r = tag('div', 'wrow', null, c), i = m.index, up = i && i.changePct >= 0; tag('span', 'led ' + (m.open ? 'good' : ''), null, r);
    var n = tag('span', '', DESK[m.id] || m.name, r); tag('small', '', m.open ? ' · مفتوح' : ' · يفتح بعد ' + until(m.minutesToChange), n);
    if (i && typeof i.changePct === 'number') tag('b', up ? 'up' : 'down', '\u2066' + (up ? '+' : '') + i.changePct.toFixed(2) + '%\u2069', r); else tag('b', 'dim', '—', r);
  });
  if (!markets().length) tag('div', 'dim', 'ينتظر معي…', c);
  c = tag('div', 'card', null, root); tag('h2', '', 'هذا الجهاز', c);
  if (power) meter(c, power.charging ? 'البطارية ⚡' : 'البطارية', power.level, power.charging || power.level >= lim().warn ? '' : power.level < lim().bad ? 'bad' : 'warn');
  var r = tag('div', 'wrow', null, c); tag('span', 'led ' + (navigator.onLine ? 'good' : 'bad'), null, r); tag('span', '', 'الشبكة', r); tag('b', '', navigator.onLine ? 'متصلة' : 'مقطوعة', r);
  meter(c, 'المعالج', d.cpu); meter(c, 'الذاكرة', d.mem); meter(c, 'القرص', d.disk);
  if (b && b.health) {
    c = tag('div', 'card', null, root); h = tag('h2', '', 'صحة معي', c); tag('span', b.health.status === 'ok' ? 'up' : 'down', b.health.status === 'ok' ? 'سليم' : b.health.status === 'warn' ? 'تنبيه' : 'مشكلة', h);
    var g = tag('div', 'dots', null, c), rank = { fail: 0, warn: 1, ok: 2, off: 3 };
    b.health.checks.filter(function (x) { return x.status !== 'off'; }).sort(function (x, y) { return rank[x.status] - rank[y.status]; }).forEach(function (x) { var e = tag('span', '', null, g); tag('i', 'led ' + LEVEL[x.status], null, e); e.append(x.name); });
  }
  if (s.quiet || (s.alerts && s.alerts.length)) {
    c = tag('div', 'card', null, root); h = tag('h2', '', 'آخر التنبيهات', c); if (s.quiet) tag('span', 'dim', '🌙 وقت الهدوء: الأحمر فقط', h);
    if (s.alerts && s.alerts.length) alertRows(c, s.alerts.slice(0, 4)); else tag('div', 'dim', 'ما انرسل شي', c);
  }
  var day = b && b.day;
  if (day && day.next) {
    c = tag('div', 'card', null, root); tag('h2', '', 'اليوم', c);
    r = tag('div', 'wrow', null, c); tag('span', 'led', null, r); tag('span', '', 'الصلاة الجاية · ' + (PRAYER[day.next.name] || ''), r); tag('b', '', hhmm(day.next.at), r);
    r = tag('div', 'wrow', null, c); tag('span', 'led ' + (day.events.left ? 'good' : ''), null, r); tag('span', '', 'مواعيد باقية اليوم', r); tag('b', '', day.events.left ? day.events.left + ' · الجاي ' + hhmm(day.events.nextAt) : 'ما فيه', r);
  }
  var ad = b && b.admin;
  if (ad && typeof ad.waiting === 'number') {
    c = tag('div', 'card', null, root); tag('h2', '', 'إدارة معي', c);
    var row = function (tone, name, value) { var r = tag('div', 'wrow', null, c); tag('span', 'led ' + tone, null, r); tag('span', '', name, r); tag('b', '', value, r); };
    row(ad.waiting ? 'warn' : 'good', 'بطاقات تنتظر موافقتك', String(ad.waiting));
    if (ad.dailyBudget) meter(c, 'صرف اليوم', Math.min(100, Math.round(100 * ad.spentToday / ad.dailyBudget)));
    row('', 'طلبات الذكاء اليوم', String(ad.requestsToday));
    if (ad.keys) row(ad.keys.urgent ? 'bad' : ad.keys.soon ? 'warn' : 'good', 'المفاتيح', ad.keys.urgent ? ad.keys.urgent + ' تنتهي خلال ٣ أيام' : ad.keys.soon ? ad.keys.soon + ' تنتهي قريب' : ad.keys.total + ' سليمة');
    if (ad.audit) row(ad.audit.refused ? 'warn' : 'good', 'سجل اليوم', ad.audit.today + ' عملية' + (ad.audit.refused ? ' · ' + ad.audit.refused + ' مرفوضة' : ''));
  }
  if (b && b.site && b.site.configured && b.site.ok && b.site.groups.length) {
    c = tag('div', 'card', null, root); tag('h2', '', 'موقعك الثاني · ٧ أيام', c);
    b.site.groups[0].tiles.slice(0, 4).forEach(function (t) { var r = tag('div', 'wrow', null, c); tag('span', '', null, r); tag('span', '', t.name || 'القيمة', r); tag('b', '', String(t.value), r); });
  }
}

/* ---------- Tiles, status and chart ---------- */
var shownCounts = {};
function show(s) {
  state = s; restartable = s.restartable;
  if (!$('hc-again').disabled) drawHealth(s.health);
  $('sub').textContent = 'النسخة \u2066' + s.version + '\u2069' + (s.host ? ' · \u2068' + s.host + '\u2069' : '');
  $('uptime').textContent = since(s.startedAt);
  var c = s.counts || {};
  ['in', 'out', 'voice', 'problems'].forEach(function (k) { var n = c[k] || 0; var e = $('n-' + k); if (shownCounts[k] !== undefined && n > shownCounts[k]) { var t = e.parentNode; t.classList.remove('bump'); void t.offsetWidth; t.classList.add('bump'); } shownCounts[k] = n; e.textContent = n.toLocaleString('en'); });
  var waTone = s.wa === 'ready' ? 'good' : s.wa === 'link' || s.wa === 'lost' ? 'bad' : 'warn';
  $('l-wa').className = 'led ' + waTone;
  $('v-wa').textContent = { starting: 'يفتح واتساب ويب…', link: 'يحتاج ربط من الجوال', linked: 'مربوط، يجهّز المحادثات', ready: 'شغال ويستقبل الرسائل', lost: 'انفصل، يعيد المحاولة' }[s.wa] || s.wa;
  var fresh = s.maaiAt && Date.now() - s.maaiAt < 3 * 60000;
  $('l-maai').className = 'led ' + (fresh ? 'good' : s.maaiAt ? 'warn' : 'bad');
  $('v-maai').textContent = s.maaiError ? 'خطأ: ' + s.maaiError : fresh ? 'متصل' : s.maaiAt ? 'متأخر' : 'غير متصل';
  $('v-maai').title = s.maaiError || '';
  $('w-maai').textContent = ago(s.maaiAt);
  $('l-queue').className = 'led ' + (s.queue ? 'warn' : 'good');
  $('v-queue').textContent = s.queue ? s.queue + ' رسالة تنتظر الإرسال' : 'ما فيه انتظار';
  $('w-sync').textContent = 'آخر إرسال ' + ago(s.syncAt);
  var bg = s.budget;
  function d(n) { return '\u2066$' + (Math.round(n * 100) / 100).toFixed(2) + '\u2069'; }
  if (bg && bg.max) {
    var tone = bg.paused ? 'bad' : bg.spent >= bg.first ? 'warn' : 'good';
    $('l-budget').className = 'led ' + tone;
    $('v-budget').textContent = d(bg.spent) + ' من ' + d(bg.cap) + (bg.paused ? (bg.needsApproval ? ' · موقوف، يحتاج موافقتك في معي' : ' · موقوف لآخر الشهر') : '');
    $('w-budget').textContent = 'تنبيه ' + bg.first + ' و' + bg.second + ' · يوقف ' + bg.stop + ' · أعلى ' + bg.max;
    var m = $('m-budget'); m.style.width = Math.min(100, (bg.spent / bg.max) * 100) + '%'; m.style.background = 'var(--' + tone + ')';
    var ticks = m.parentNode.querySelectorAll('b'); [bg.first, bg.second, bg.stop].forEach(function (v, i) { if (ticks[i]) ticks[i].style.left = (v / bg.max) * 100 + '%'; });
  } else { $('v-budget').textContent = 'ينتظر من معي'; }
  $('l-grok').className = 'led ' + (s.grok ? 'good' : '');
  $('v-grok').textContent = s.grok || 'غير مفعّل (اختياري)';
  var lb = $('linkbanner');
  if (s.wa === 'link') {
    lb.textContent = '';
    lb.append(locked ? 'واتساب يحتاج ربط: افتح الشاشة بالرقم السري.' : s.code ? 'اربط واتساب: في الجوال ← الأجهزة المرتبطة ← ربط جهاز ← الربط برقم الهاتف، واكتب:' : s.qr ? 'اربط واتساب: من الجوال ← الأجهزة المرتبطة ← ربط جهاز، وامسح هذا الرمز:' : 'اربط واتساب: امسح الرمز اللي في نافذة الطرفية من الجوال ← الأجهزة المرتبطة');
    if (!s.code && s.qr && !locked) drawQr(s.qr, lb);
    if (s.code) { var cd = document.createElement('span'); cd.className = 'code'; cd.textContent = s.code.slice(0, 4) + '-' + s.code.slice(4); lb.append(cd); }
    lb.classList.add('show');
  } else lb.classList.remove('show');
  var bb = $('budgetbanner');
  if (bg && bg.paused) { bb.textContent = bg.needsApproval ? 'وقف الذكاء الاصطناعي لواتساب عند ' + d(bg.stop) + ' هذا الشهر. الردود بالرسالة الثابتة. للرفع إلى ' + d(bg.max) + ': وافق من معي ← الإدارة ← الاستخدام.' : 'وصل الذكاء الاصطناعي لواتساب الحد الأعلى ' + d(bg.max) + ' ووقف لآخر الشهر.'; bb.classList.toggle('show', s.wa !== 'link'); } else bb.classList.remove('show');
  $('restart').disabled = !restartable;
  $('restart').title = restartable ? 'يعيد تشغيل البوت بعد ما يخلّص اللي بيده' : 'شغّل البوت بـ npm start عشان يقدر يعيد تشغيل نفسه';
}
function buckets(kind) {
  var out = new Array(60).fill(0), now = Date.now();
  for (var i = lines.length - 1; i >= 0; i--) {
    var l = lines[i], m = Math.floor((now - l.at) / 60000); if (m >= 60) break;
    var k = l.level !== 'log' ? 'problems' : l.kind;
    if (kind === k) out[59 - m]++;
  }
  return out;
}
function sparkline(id, data) { var max = Math.max(1, Math.max.apply(null, data)), d = 'M0 20'; data.forEach(function (v, i) { d += ' L' + i + ' ' + (20 - (v / max) * 18); }); d += ' L59 20 Z'; $(id).setAttribute('d', d); }
function drawChart() {
  var svg = $('chart'); svg.textContent = '';
  var series = [['in', 'var(--in)'], ['out', 'var(--out)'], ['voice', 'var(--voice)'], ['maai', 'var(--maai)'], ['problems', 'var(--bad)']];
  var data = series.map(function (s) { return buckets(s[0]); });
  var max = 1; for (var i = 0; i < 60; i++) { var sum = 0; data.forEach(function (d) { sum += d[i]; }); max = Math.max(max, sum); }
  for (var g = 0; g <= 3; g++) el('line', { x1: 0, x2: 600, y1: 10 + g * 33, y2: 10 + g * 33, stroke: 'var(--line)', 'stroke-width': 1 }, svg);
  for (var x = 0; x < 60; x++) {
    var y = 110;
    data.forEach(function (d, si) { if (!d[x]) return; var h = (d[x] / max) * 96; y -= h; el('rect', { x: x * 10 + 1.5, y: y, width: 7, height: h, rx: 2, fill: series[si][1] }, svg); });
  }
  el('text', { x: 596, y: 118, 'text-anchor': 'end', fill: 'var(--soft)', 'font-size': 10 }, svg).textContent = 'الحين';
  el('text', { x: 4, y: 118, fill: 'var(--soft)', 'font-size': 10 }, svg).textContent = 'قبل ساعة';
  ['in', 'out', 'voice', 'problems'].forEach(function (k) { sparkline('sp-' + k, buckets(k)); });
}

/* ---------- The log ---------- */
function kindOf(l) { return l.level !== 'log' ? 'problems' : l.kind || 'other'; }
function drawChips() {
  var counts = { all: lines.length }; lines.forEach(function (l) { var k = kindOf(l); counts[k] = (counts[k] || 0) + 1; if (k === 'problems') counts[l.kind || 'other'] = (counts[l.kind || 'other'] || 0) + 1; });
  var box = $('chips'); box.textContent = '';
  Object.keys(KINDS).forEach(function (k) {
    if (k !== 'all' && k !== 'problems' && !counts[k]) return;
    var b = document.createElement('button'); b.type = 'button'; b.className = 'chip'; b.style.color = KINDS[k].color; b.setAttribute('aria-pressed', filter === k);
    b.append(KINDS[k].ar + ' '); var c = document.createElement('span'); c.className = 'c'; c.textContent = counts[k] || 0; b.append(c);
    b.onclick = function () { pick(filter === k ? 'all' : k); };
    box.appendChild(b);
  });
}
function pick(k) { filter = k; drawChips(); drawLog(); }
function matches(l) {
  if (filter === 'problems' && l.level === 'log') return false;
  if (filter !== 'all' && filter !== 'problems' && (l.kind || 'other') !== filter) return false;
  return !query || l.text.toLowerCase().indexOf(query) >= 0;
}
function textWithMarks(text) {
  var span = document.createElement('span'); span.className = 'x';
  if (!query) { span.textContent = text; return span; }
  var low = text.toLowerCase(), i = 0, at;
  while ((at = low.indexOf(query, i)) >= 0) { span.append(text.slice(i, at)); var m = document.createElement('mark'); m.textContent = text.slice(at, at + query.length); span.append(m); i = at + query.length; }
  span.append(text.slice(i)); return span;
}
function row(l, fresh) {
  var r = document.createElement('div'); r.className = 'l' + (l.level !== 'log' ? ' ' + l.level : '') + (fresh ? ' new' : '');
  var t = document.createElement('span'); t.className = 't'; t.textContent = new Date(l.at).toLocaleTimeString('en-GB');
  var k = l.kind || 'other', tag = document.createElement('span'); tag.className = 'tag'; tag.style.background = KINDS[k] ? KINDS[k].color : 'var(--other)'; tag.textContent = KINDS[k] ? KINDS[k].ar : k;
  r.append(t, tag, textWithMarks(l.text)); return r;
}
function drawLog(freshFrom) {
  var box = $('log'), frag = document.createDocumentFragment(), shown = 0, lastMin = '';
  lines.forEach(function (l) {
    if (!matches(l)) return;
    var min = new Date(l.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    if (min !== lastMin && shown) { var sep = document.createElement('div'); sep.className = 'minute'; sep.textContent = min; frag.appendChild(sep); }
    lastMin = min; shown++;
    frag.appendChild(row(l, freshFrom !== undefined && l.n >= freshFrom));
  });
  box.textContent = '';
  if (!shown) { var e = document.createElement('div'); e.className = 'empty'; e.textContent = lines.length ? 'ما فيه سطور تطابق.' : 'السجل فاضي لين يكتب البوت شي.'; box.appendChild(e); }
  box.appendChild(frag);
  if ($('follow').checked) box.scrollTop = box.scrollHeight;
}

/* ---------- Talking to the bot ---------- */
function call(path, opts) {
  return fetch(path, Object.assign({}, opts, { headers: { 'x-panel-token': TOKEN } })).then(function (r) {
    if (r.status === 403) { leaving = true; location.reload(); throw new Error('reload'); }
    if (!r.ok) return r.text().then(function (t) { throw new Error(t); });
    return r.json();
  });
}
function tick() {
  call('/api/state?after=' + after).then(function (s) {
    failures = 0; down = false; $('down').classList.remove('show');
    if (setLocked(Boolean(s.locked))) { state = s; return; }
    show(s); drawBoard(); fillSettings(); drawUltron();
    if (s.lines.length) {
      var fresh = first ? undefined : s.lines[0].n;
      lines = lines.concat(s.lines).slice(-KEEP); after = lines[lines.length - 1].n;
      if (!first) s.lines.forEach(react);
      drawChips(); drawLog(fresh);
    }
    first = false; drawAgents(); drawChart();
  }).catch(function () {
    if (++failures > 1) { down = true; $('down').classList.add('show'); drawAgents(); $('p-up').querySelector('.led').className = 'led bad'; }
  }).then(function () { setTimeout(tick, 1500); });
}
$('restart').onclick = function () {
  if (!confirm('إعادة تشغيل البوت؟ واتساب يرجع خلال دقيقة تقريباً.')) return;
  $('restart').disabled = true; toast('يعيد التشغيل بعد ما يخلّص اللي بيده…');
  call('/api/restart', { method: 'POST' }).catch(function () {});
};
$('sync').onclick = function () {
  $('sync').disabled = true; toast('يرسل…');
  call('/api/sync', { method: 'POST' }).then(function () { toast('تم الإرسال ✓'); }, function (e) { toast('ما تم: ' + e.message); }).then(function () { $('sync').disabled = false; });
};
function drawHealth(h) {
  $('l-health').className = 'led ' + (h ? h.state : '');
  if (!h) return;
  var bad = h.items.filter(function (x) { return x.state === 'bad' || x.state === 'warn'; }).length;
  $('hc-at').textContent = ago(h.at);
  $('hc-sum').textContent = !bad ? 'كل شي شغال تمام ✓' : bad === 1 ? 'شي واحد يحتاج انتباهك' : bad === 2 ? 'شيئين يحتاجون انتباهك' : 'أشياء تحتاج انتباهك: ' + bad;
  var rank = { bad: 0, warn: 1, good: 2, off: 3 }, list = $('hc-list'); list.textContent = '';
  h.items.slice().sort(function (a, b) { return rank[a.state] - rank[b.state]; }).forEach(function (x) {
    var li = document.createElement('li');
    var led = document.createElement('span'); led.className = 'led ' + (x.state === 'off' ? '' : x.state); led.setAttribute('role', 'img'); led.setAttribute('aria-label', { good: 'سليم', warn: 'تنبيه', bad: 'مشكلة', off: 'غير مستخدم' }[x.state]);
    var name = document.createElement('span'); name.className = 'name'; name.textContent = x.name;
    var val = document.createElement('span'); val.className = 'val'; val.textContent = x.text;
    li.append(led, name, val);
    if (x.fix) { var fix = document.createElement('span'); fix.className = 'fix'; fix.textContent = x.fix; li.append(fix); }
    list.appendChild(li);
  });
}
function runHealth() {
  $('hc-again').disabled = true; $('hc-sum').textContent = 'أفحص…';
  if (!$('hc').open) $('hc').showModal();
  call('/api/health', { method: 'POST' }).then(drawHealth, function (e) { $('hc-sum').textContent = 'ما تم الفحص: ' + e.message; }).then(function () { $('hc-again').disabled = false; });
}
$('health').onclick = runHealth; $('hc-again').onclick = runHealth;
$('hc-close').onclick = function () { $('hc').close(); };
$('q').oninput = function () { query = $('q').value.trim().toLowerCase(); drawLog(); };
$('copy').onclick = function () { var text = lines.filter(matches).map(function (l) { return new Date(l.at).toLocaleTimeString('en-GB') + ' [' + (l.kind || 'other') + '] ' + l.text; }).join('\n'); navigator.clipboard.writeText(text).then(function () { toast('نُسخت السطور الظاهرة.'); }); };
Array.prototype.forEach.call(document.querySelectorAll('.tile'), function (t) { t.onclick = function () { if (locked) return; go('log'); pick(t.dataset.kind); }; });
function fullscreen() { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen().catch(function () { toast('اضغط F11 لملء الشاشة'); }); }
$('full').onclick = fullscreen;
addEventListener('keydown', function (e) {
  if (pinStep) {
    var digit = '٠١٢٣٤٥٦٧٨٩'.indexOf(e.key); if (digit < 0 || e.key.length !== 1) digit = /^[0-9]$/.test(e.key) ? Number(e.key) : -1;
    if (digit >= 0) { e.preventDefault(); pinKey(String(digit)); } else if (e.key === 'Backspace') { e.preventDefault(); pinKey('del'); } else if (e.key === 'Enter' && document.activeElement !== $('pin-no')) { e.preventDefault(); pinDone(); } else if (e.key === 'Escape') { e.preventDefault(); $('pin').close(); } else if (locked && e.key !== 'Tab') e.preventDefault();
    return;
  }
  if (locked) { if (e.key !== 'Tab' && e.key !== 'Enter' && e.key !== ' ') e.preventDefault(); return; }
  if (e.target.tagName === 'INPUT') { if (e.key === 'Escape') { e.target.value = ''; query = ''; drawLog(); e.target.blur(); } return; }
  if (e.key === '/') { e.preventDefault(); go('log'); $('q').focus(); }
  if (e.key === 'f' || e.key === 'F') fullscreen();
});
var installer = null;
addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); installer = e; $('install').hidden = false; });
addEventListener('appinstalled', function () { $('install').hidden = true; toast('تثبّت: تلقاه في التطبيقات وتقدر تسحبه لسطح المكتب.'); });
$('install').onclick = function () { if (!installer) return; installer.prompt(); installer.userChoice.then(function () { installer = null; $('install').hidden = true; }); };
clock(); setInterval(clock, 1000); setInterval(drawAgents, 1000);
drawChips(); drawLog(); tick();
</script>
</body>
</html>`;

// LOCK-START (the frozen screen's rules: server/device-bot-lock.test.ts runs this block on its own; keep it free of other names)
/**
 * The panel can be frozen: it then only shows, and opens again with a PIN of 4 to 8 digits. Only a salted hash of the
 * PIN is kept, in a file beside the bot, with whether the screen is frozen, so a restart or an update leaves it
 * frozen. Five wrong tries make it wait (5 minutes, then longer, up to an hour). Deleting the file is the way back
 * in for whoever owns the computer and forgot the PIN.
 * `io`: read() and write(text) the file, hash(pin, salt), salt(), same(a, b) and now().
 */
function createScreenLock(io) {
  const s = { hash: '', salt: '', locked: false, wrong: 0, until: 0 };
  try {
    const kept = JSON.parse(io.read() || '{}');
    if (typeof kept.hash === 'string' && typeof kept.salt === 'string' && kept.hash && kept.salt) Object.assign(s, { hash: kept.hash, salt: kept.salt, locked: kept.locked === true, wrong: Number(kept.wrong) || 0, until: Number(kept.until) || 0 });
  } catch {
    // An unreadable file is as good as none: no PIN, not frozen.
  }
  const save = () => io.write(JSON.stringify(s));
  const valid = (pin) => typeof pin === 'string' && /^\d{4,8}$/.test(pin);
  const set = (pin) => {
    s.salt = io.salt();
    s.hash = io.hash(pin, s.salt);
    s.wrong = 0;
    s.until = 0;
  };
  /** '' when the PIN is right; otherwise why not, for the screen. */
  const check = (pin) => {
    const wait = s.until - io.now();
    if (wait > 0) return `محاولات كثيرة. جرّب بعد ${Math.ceil(wait / 60_000)} دقيقة.`;
    if (valid(pin) && io.same(io.hash(pin, s.salt), s.hash)) {
      s.wrong = 0;
      s.until = 0;
      return '';
    }
    s.wrong++;
    if (s.wrong >= 5) s.until = io.now() + Math.min(60, 5 * 2 ** (s.wrong - 5)) * 60_000;
    save();
    return s.until ? `الرقم غلط. جرّب بعد ${Math.ceil((s.until - io.now()) / 60_000)} دقيقة.` : `الرقم غلط. باقي ${5 - s.wrong} محاولات.`;
  };
  const BAD = 'الرقم السري من ٤ إلى ٨ أرقام.';
  return {
    locked: () => s.locked,
    wrong: () => s.wrong,
    hasPin: () => Boolean(s.hash),
    /** Freezes. The first time it needs the PIN to keep; after that none (freezing takes nothing away). */
    lock(pin) {
      if (!s.hash) {
        if (!valid(pin)) return BAD;
        set(pin);
      }
      s.locked = true;
      save();
      return '';
    },
    unlock(pin) {
      if (!s.locked) return '';
      const no = check(pin);
      if (no) return no;
      s.locked = false;
      save();
      return '';
    },
    change(old, pin) {
      if (s.locked) return 'افتح الشاشة أول.';
      if (!valid(pin)) return BAD;
      const no = s.hash ? check(old) : '';
      if (no) return no;
      set(pin);
      save();
      return '';
    },
  };
}
/** What a frozen screen is given: that things happen, never what they say, who wrote, or anything to act with. */
function frozenState(state) {
  const board = state.board && {
    at: state.board.at,
    markets: (state.board.markets ?? []).map((m) => ({ ...m, reasons: [], agents: { ...m.agents, events: (m.agents?.events ?? []).map((e) => ({ id: e.id, at: e.at, stop: e.stop, text: '' })) } })),
    site: state.board.site,
    // The day is prayer times and how many events are left: never what they are.
    day: state.board.day,
    // The admin summary is numbers only (how many wait, what was spent, how many keys run out): nothing to act with.
    admin: state.board.admin ?? { agents: [] },
    health: { status: state.board.health?.status, checks: (state.board.health?.checks ?? []).map((c) => ({ id: c.id, name: c.name, status: c.status, detail: '' })) },
  };
  return {
    ...state,
    host: '',
    code: '',
    qr: '',
    app: '',
    settings: null,
    ultron: null,
    maaiError: state.maaiError ? 'error' : '',
    health: state.health && { at: state.health.at, state: state.health.state, items: [] },
    board,
    lines: state.lines.map((l) => ({ ...l, text: '' })),
  };
}
// LOCK-END

// ALERTS-START (server/device-bot-lock.test.ts runs this block on its own; alertsOf is also handed to the page as it is written, so it keeps to plain old JavaScript and uses nothing outside itself)
/**
 * What needs a look, red before yellow: { id, tone, who, text }. who is the picture it frames on the panel (wa, sa,
 * us, crypto), or '' for the computer and MAAI.
 */
function alertsOf(s, e) {
  var out = [], t = e.now, late = 3 * 60000;
  function add(id, tone, who, text) { out.push({ id: id, tone: tone, who: who, text: text }); }
  function pct(v) { return typeof v === 'number' ? v : -1; }
  if (e.down) add('down', 'bad', 'wa', 'البوت متوقف');
  if (!e.online) add('net', 'bad', '', 'شبكة الجهاز مقطوعة');
  /* On the battery: yellow under 50%, red under 15% (the panel's settings can move both). Above that it is green, charger or not. */
  var warnAt = (e.limits && e.limits.warn) || 50, badAt = (e.limits && e.limits.bad) || 15;
  if (e.battery && !e.battery.charging && e.battery.level < warnAt) {
    var low = e.battery.level < badAt;
    add(low ? 'battery:15' : 'battery:50', low ? 'bad' : 'warn', '', 'بطارية الجهاز ' + e.battery.level + '%' + (low ? ' · اشحنه الحين' : ' بدون شاحن'));
  }
  if (s && !e.down) {
    if (s.wa === 'link') add('wa', 'bad', 'wa', 'واتساب يحتاج ربط من الجوال'); else if (s.wa === 'lost') add('wa', 'bad', 'wa', 'واتساب انفصل'); else if (s.wa !== 'ready') add('wa', 'warn', 'wa', 'واتساب يجهّز');
    if (s.maaiError) add('maai', 'bad', '', 'الاتصال بمعي مقطوع'); else if (!s.maaiAt || t - s.maaiAt > late) add('maai', 'warn', '', 'معي متأخر بالرد');
    if (s.queue >= 10) add('queue', 'warn', 'wa', s.queue + ' رسالة تنتظر الإرسال');
    var bg = s.budget;
    if (bg && bg.paused) add('budget', 'bad', 'wa', 'حد واتساب الذكي موقوف' + (bg.needsApproval ? ' · يحتاج موافقتك في معي' : '')); else if (bg && bg.max && bg.spent >= bg.first) add('budget', 'warn', 'wa', 'صرف واتساب الذكي وصل حد التنبيه');
    var d = s.device || {};
    if (pct(d.disk) >= 90) add('disk', d.disk >= 96 ? 'bad' : 'warn', '', 'قرص الجهاز ممتلئ ' + d.disk + '%');
    if (pct(d.mem) >= 93) add('mem', 'warn', '', 'ذاكرة الجهاز ممتلئة ' + d.mem + '%');
    if (pct(d.cpu) >= 95) add('cpu', 'warn', '', 'معالج الجهاز مشغول ' + d.cpu + '%');
    var b = s.board;
    if (b && s.boardAt && t - s.boardAt <= late) {
      ((b.health && b.health.checks) || []).forEach(function (c) { if (c.status === 'fail' || c.status === 'warn') add('check:' + c.id, c.status === 'fail' ? 'bad' : 'warn', '', 'معي · ' + c.name); });
      (b.markets || []).forEach(function (m) {
        var a = m.agents || {};
        if (a.halted) add('desk:' + m.id, 'bad', m.id, 'وكلاء ' + m.name + ' موقوفين');
        else if ((a.main || []).some(function (x) { return x.failed; })) add('desk:' + m.id, 'warn', m.id, m.name + ' · وكيل تعثّر');
      });
      if (b.site && b.site.configured && !b.site.ok) add('site', 'warn', '', 'موقعك الثاني ما رد');
    } else if (!s.maaiError && s.startedAt && t - s.startedAt > 90000) add('board', 'warn', '', 'ما وصل تحديث السوق من معي');
  }
  return out.filter(function (x) { return x.tone === 'bad'; }).concat(out.filter(function (x) { return x.tone !== 'bad'; }));
}

/**
 * Decides which of those are worth a WhatsApp message to the user. A thing must stay wrong for a minute and a half
 * (a restart or an update passes by itself), is told once, and messages keep ten minutes apart. When all is well
 * again after a message, that is said once too. Left out: the limit on the WhatsApp AI, which MAAI tells itself, and
 * MAAI not answering, which could not be sent through MAAI anyway (and is every update's passing minute).
 */
function createAlertWatch(opts) {
  const hold = opts?.hold ?? 90_000;
  const gap = opts?.gap ?? 10 * 60_000;
  const since = new Map();
  const told = new Set();
  let sentAt = -Infinity;
  let calmAt = 0;
  return (list, now, quiet = false) => {
    const live = list.filter((a) => !['budget', 'maai', 'board'].includes(a.id));
    for (const id of [...since.keys()]) if (!live.some((a) => a.id === id)) since.delete(id);
    for (const a of live) if (!since.has(a.id)) since.set(a.id, now);
    if (live.length) calmAt = 0;
    else calmAt ||= now;
    if (now - sentAt < gap) return null;
    if (!live.length) {
      if (!told.size || now - calmAt < hold) return null;
      // In the quiet hours "all is well" is only worth a message after a red one was told.
      if (quiet && ![...told].some((k) => k.endsWith(':bad'))) return null;
      told.clear();
      sentAt = now;
      return { kind: 'status', tone: 'good', items: [] };
    }
    // In the quiet hours a yellow one waits: it is told in the morning if it is still there.
    const due = live.filter((a) => now - since.get(a.id) >= hold && !told.has(`${a.id}:${a.tone}`) && (!quiet || a.tone === 'bad'));
    if (!due.length) return null;
    for (const a of due) told.add(`${a.id}:${a.tone}`);
    sentAt = now;
    return { kind: 'status', tone: due.some((a) => a.tone === 'bad') ? 'bad' : 'warn', items: due.slice(0, 6).map((a) => a.text) };
  };
}

/** Whether an hour of the day is inside quiet hours written "23-7" (from 23:00 up to 07:00). Never for anything else. */
function quietAt(hour, spec) {
  const m = /^(\d{1,2})\s*-\s*(\d{1,2})$/.exec(String(spec ?? '').trim());
  if (!m) return false;
  const from = Number(m[1]) % 24, to = Number(m[2]) % 24;
  return from < to ? hour >= from && hour < to : from > to && (hour >= from || hour < to);
}

/**
 * The panel's settings, each part checked on its own; a part that is not right is left out (so the caller can tell).
 * quiet: "23-7" or "off". weather: "latitude,longitude,name" or "off". warn and bad: the battery's two limits.
 */
function checkSettings(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  const q = /^(\d{1,2})\s*-\s*(\d{1,2})$/.exec(typeof raw.quiet === 'string' ? raw.quiet.trim() : '');
  if (raw.quiet === 'off') out.quiet = 'off';
  else if (q && Number(q[1]) < 24 && Number(q[2]) < 24 && Number(q[1]) !== Number(q[2])) out.quiet = Number(q[1]) + '-' + Number(q[2]);
  const w = typeof raw.weather === 'string' ? raw.weather.split(',').map((x) => x.trim()) : [];
  const lat = Number(w[0]), lon = Number(w[1]);
  if (raw.weather === 'off') out.weather = 'off';
  else if (w.length >= 2 && w[0] && w[1] && Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) out.weather = lat + ',' + lon + ',' + (w[2] || '').replace(/[\p{Cc}<>"'&]/gu, '').slice(0, 30);
  if (Number.isInteger(raw.warn) && Number.isInteger(raw.bad) && raw.bad >= 5 && raw.bad < raw.warn && raw.warn <= 95) {
    out.warn = raw.warn;
    out.bad = raw.bad;
  }
  return out;
}

/** Wrong PINs worth telling: the third in a row ("more than two"), then every fifth. */
const pinAlertDue = (wrong) => wrong === 3 || (wrong > 3 && wrong % 5 === 0);

/**
 * Why the computer was out of MAAI's reach, as far as the bot can tell, to go with its next requests so the note
 * "the computer is back" can say it: it slept (its clock jumped), it or the bot was started again, or its requests
 * failed (the network; or MAAI itself, when it was MAAI that answered with an error). Empty when nothing happened.
 */
function createAwayNote({ bootAt, uptime, hold = 3 * 60_000 }) {
  let tickAt = bootAt, wokeAt = 0, failSince = 0, failKind = '', okAt = 0, okKind = '';
  return {
    tick(now) { if (now - tickAt > 90_000) wokeAt = now; tickAt = now; },
    failed(now, status) { if (!failSince) failSince = now; failKind = status >= 500 ? 'maai' : 'network'; },
    worked(now) { if (failSince && now - failSince > 60_000) { okAt = now; okKind = failKind; } failSince = 0; },
    why(now) {
      if ((wokeAt && now - wokeAt < hold) || now - tickAt > 90_000) return 'sleep';
      if (now - bootAt < hold) return uptime < 600 ? 'reboot' : 'restart';
      if (failSince && now - failSince > 60_000) return failKind;
      return okAt && now - okAt < hold ? okKind : '';
    },
  };
}
// ALERTS-END

function panelPage(token) {
  return PANEL_PAGE.replace('__ALERTS_FN__', () => alertsOf.toString()).replace('__PANEL_TOKEN__', JSON.stringify(token)).replace('__PANEL_KEEP__', String(PANEL_KEEP));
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
    counts: panel.counts,
    budget: panel.budget,
    health: panel.health,
    latest: panel.latest,
    contacts: panel.contacts,
    board: panel.board,
    boardAt: panel.boardAt,
    app: BASE.replace(/\/bot\/v1$/, ''),
    hasPin: screenLock.hasPin(),
    locked: screenLock.locked(),
    ...extra(),
    // What a line did, for the picture (the frozen screen gets these without the words).
    lines: panel.lines.filter((l) => l.n > after).map((l) => ({ ...l, said: /^Wrote out a voice note/.test(l.text.trim()), writes: /MAAI is writing/.test(l.text) })),
  };
}

const LOCK_FILE = path.join(HERE, '.panel-lock');
const screenLock = createScreenLock({
  read: () => {
    try {
      return fs.readFileSync(LOCK_FILE, 'utf8');
    } catch {
      return '';
    }
  },
  write: (text) => {
    try {
      writePrivate(LOCK_FILE, text);
    } catch (error) {
      log(`⚠ Could not save the screen lock (${why(error)}).`);
    }
  },
  hash: (pin, salt) => crypto.scryptSync(pin, salt, 32).toString('hex'),
  salt: () => crypto.randomBytes(16).toString('hex'),
  same: (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b)),
  now: () => Date.now(),
});

/** Starts the page. `actions` are called lazily: what they use is defined further down the file. */
function startPanel(actions) {
  if (/^(off|no|false|0)$/i.test(process.env.PANEL ?? '')) return;
  const port = Number(process.env.PANEL_PORT) || 4747;
  const token = crypto.randomBytes(18).toString('base64url');
  /** When the page last asked: a frozen screen that stops asking was closed, and is opened again. */
  let seenAt = Date.now();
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
      seenAt = Date.now();
      const after = Number(url.searchParams.get('after'));
      const all = panelState(Number.isFinite(after) ? after : -1, actions.extra);
      return send(200, 'application/json', JSON.stringify(screenLock.locked() ? frozenState(all) : all));
    }
    // The screen's own lock. The PIN comes in the body; an answer that is not empty says why not.
    // The page knows the battery and the bot does not: it says so here (also while frozen), for the alerts.
    if (req.method === 'POST' && url.pathname === '/api/power') {
      const level = Number(url.searchParams.get('level'));
      if (Number.isInteger(level) && level >= 0 && level <= 100) panel.power = { level, charging: url.searchParams.get('charging') === '1', at: Date.now() };
      return send(200, 'application/json', '{"ok":true}');
    }
    const pinned = { '/api/lock': (b) => screenLock.lock(b.pin), '/api/unlock': (b) => screenLock.unlock(b.pin), '/api/pin': (b) => screenLock.change(b.old, b.pin) }[req.method === 'POST' ? url.pathname : ''];
    if (pinned) {
      let text = '';
      req.on('data', (chunk) => {
        if (text.length <= 200) text += chunk;
      });
      req.on('end', () => {
        if (text.length > 200) return send(400, 'text/plain', 'Too long.');
        let body = {};
        try {
          body = JSON.parse(text || '{}') ?? {};
        } catch {}
        const was = screenLock.locked();
        const no = pinned(body);
        // More than two wrong PINs in a row: the user is told on WhatsApp.
        if (no && url.pathname !== '/api/lock' && pinAlertDue(screenLock.wrong())) actions.alert?.({ kind: 'pin', count: screenLock.wrong() });
        if (!no && was !== screenLock.locked()) log(was ? 'The panel was opened with its PIN.' : 'The panel is frozen: it opens with its PIN.');
        send(no ? 400 : 200, no ? 'text/plain; charset=utf-8' : 'application/json', no || '{"ok":true}');
      });
      return;
    }
    // Frozen: it shows, and does nothing else.
    if (screenLock.locked()) return send(423, 'text/plain; charset=utf-8', 'الشاشة مجمّدة.');
    if (req.method === 'POST' && url.pathname === '/api/settings') {
      let text = '';
      req.on('data', (chunk) => {
        if (text.length <= 400) text += chunk;
      });
      req.on('end', () => {
        let body = null;
        try {
          body = text.length <= 400 ? JSON.parse(text || 'null') : null;
        } catch {}
        const saved = body && typeof body === 'object' ? actions.settings?.(body) : null;
        send(saved ? 200 : 400, saved ? 'application/json' : 'text/plain; charset=utf-8', saved ? JSON.stringify(saved) : 'ما انحفظ: فيه قيمة غير مقبولة.');
      });
      return;
    }
    if (req.method === 'POST' && /^\/api\/ultron\/(start|stop|ask)$/.test(url.pathname)) {
      let text = '';
      req.setEncoding('utf8');
      req.on('data', (chunk) => {
        if (text.length <= 5000) text += chunk;
      });
      req.on('end', () => {
        let order = '';
        try {
          order = text.length <= 5000 ? (JSON.parse(text || '{}')?.text ?? '') : '';
        } catch {}
        // An answer that is not empty says why not. An order's own answer comes with the next state, in the list.
        void Promise.resolve(actions.ultron(url.pathname.slice('/api/ultron/'.length), order)).then(
          (no) => send(no ? 409 : 200, no ? 'text/plain; charset=utf-8' : 'application/json', no || '{"ok":true}'),
          (error) => send(500, 'text/plain; charset=utf-8', why(error)),
        );
      });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/restart') {
      if (!process.env.MAAI_LAUNCHER) return send(409, 'text/plain', 'Started without npm start: it cannot start itself again.');
      log('Restart asked from the panel.');
      send(200, 'application/json', '{"ok":true}');
      void actions.restart();
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/health') {
      void actions.health().then(
        (health) => send(200, 'application/json', JSON.stringify(health)),
        (error) => send(500, 'text/plain', why(error)),
      );
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/sync') {
      void Promise.resolve(actions.sync()).then(
        () => send(200, 'application/json', '{"ok":true}'),
        (error) => send(500, 'text/plain', why(error)),
      );
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/test-alert') {
      void Promise.resolve(actions.alert?.({ kind: 'test' })).then((ok) => send(ok ? 200 : 502, ok ? 'application/json' : 'text/plain; charset=utf-8', ok ? '{"ok":true}' : 'ما وصل لمعي. تأكد من الاتصال وجرّب مرة ثانية.'));
      return;
    }
    send(404, 'text/plain', 'Not found.');
  });
  server.on('error', (error) => log(`⚠ The panel could not start on port ${port} (${why(error)}). Set PANEL_PORT in .env to another number.`));
  server.listen(port, '127.0.0.1', () => {
    log(`Panel: http://127.0.0.1:${port}`);
    openPanelOnce(`http://127.0.0.1:${port}`);
    // A page in the background still asks at least once a minute, so 90 quiet seconds mean its window is gone.
    setInterval(() => {
      if (!screenLock.locked() || Date.now() - seenAt < 90_000 || /^(off|no|false|0)$/i.test(process.env.PANEL_OPEN ?? '')) return;
      seenAt = Date.now();
      log('The frozen panel was closed: opening it again.');
      void actions.alert?.({ kind: 'status', tone: 'warn', items: ['شاشة المراقبة المجمّدة انقفلت، وفتحتها من جديد'] });
      openPanel(`http://127.0.0.1:${port}`);
    }, 15_000).unref();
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
  openPanel(address);
}
const PANEL_PROFILE = path.join(HERE, '.panel-browser');
/**
 * Opens a page where the user sees it: a new window of the panel's own browser. The panel fills the screen, and Windows
 * keeps a window opened by a program in the background behind it; the panel's browser is already in front, so its own
 * new window comes on top. Without Chrome or Edge, the default browser.
 */
function openInFront(href) {
  const chrome = findBrowser();
  if (!chrome) return openWithDefault(href, true);
  return new Promise((resolve, reject) => {
    const child = spawn(chrome, [`--user-data-dir=${PANEL_PROFILE}`, '--no-first-run', '--no-default-browser-check', '--new-window', href], { detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}
/* WINDOWS-START (tests/windows-open.mjs runs this on a real Windows) */
/**
 * Waits for a window that was not there before, puts it in front, and says its title. Windows does not let a program
 * in the background take the front, but does let it lift a window above the others: top-most for a moment, then not.
 * It writes "ready" once it knows which windows were there, so what is started after that is seen as new.
 */
const LIFT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class MaaiWin {
  delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each f, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int t, uint f);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  public static string Title(IntPtr h) { var s = new StringBuilder(300); GetWindowText(h, s, 300); return s.ToString(); }
  public static List<IntPtr> All(string names) {
    var want = new HashSet<string>(names.ToLowerInvariant().Split(',')); var found = new List<IntPtr>();
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h) || Title(h).Length == 0) return true;
      uint p; GetWindowThreadProcessId(h, out p);
      try { if (want.Contains(System.Diagnostics.Process.GetProcessById((int)p).ProcessName.ToLowerInvariant())) found.Add(h); } catch {}
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static void Lift(IntPtr h) {
    if (IsIconic(h)) ShowWindow(h, 9);
    SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, 0x43); SetWindowPos(h, new IntPtr(-2), 0, 0, 0, 0, 0x43); SetForegroundWindow(h);
  }
}
'@
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$before = @([MaaiWin]::All($env:MAAI_NAMES))
[Console]::Out.WriteLine('ready'); [Console]::Out.Flush()
$hit = [IntPtr]::Zero
for ($i = 0; $i -lt 50 -and $hit -eq [IntPtr]::Zero; $i++) {
  Start-Sleep -Milliseconds 200
  $now = @([MaaiWin]::All($env:MAAI_NAMES))
  foreach ($h in $now) { if ($before -notcontains $h) { $hit = $h; break } }
  if ($hit -eq [IntPtr]::Zero -and $env:MAAI_REUSE -eq '1' -and $i -ge 12 -and $now.Count) { $hit = $now[0] }
}
if ($hit -eq [IntPtr]::Zero) { [Console]::Out.WriteLine('none') }
else { [MaaiWin]::Lift($hit); Start-Sleep -Milliseconds 600; [MaaiWin]::Lift($hit); [Console]::Out.WriteLine('shown ' + [MaaiWin]::Title($hit)) }
`;
/**
 * Starts something and says whether its window really showed: 'shown', 'none' (nothing came in ten seconds), or
 * 'unknown' (not Windows, or this computer does not let the check run). `reuse`: a program that may open in the
 * window it already has.
 */
async function startSeen(names, start, reuse = false) {
  if (process.platform !== 'win32') {
    await start();
    return 'unknown';
  }
  const system = process.env.SystemRoot ?? 'C:\\Windows';
  const eye = spawn(path.join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', LIFT], { windowsHide: true, stdio: ['ignore', 'pipe', process.env.CI ? 'inherit' : 'ignore'], env: { ...process.env, MAAI_NAMES: names, MAAI_REUSE: reuse ? '1' : '' } });
  let said = '';
  let over = false;
  eye.stdout.on('data', (d) => (said += d));
  const end = () => (over = true);
  eye.once('error', end);
  eye.once('close', end);
  const until = async (test, ms) => {
    for (const from = Date.now(); Date.now() - from < ms && !over && !test(); ) await new Promise((r) => setTimeout(r, 50));
    return test();
  };
  const ready = await until(() => /^ready/m.test(said), 12_000);
  await start();
  if (ready) await until(() => /^(shown|none)/m.test(said), 14_000);
  const out = /^(shown|none)/m.exec(said)?.[1] ?? 'unknown';
  if (!over) eye.kill();
  return out;
}
/**
 * Runs one of Windows' own small tools with fixed words, and says whether it reported success. No pipes: a program it
 * starts would hold them open, and the tool would seem to run until that program is closed.
 */
const runTool = (file, args) =>
  new Promise((resolve) => {
    const child = spawn(file, args, { windowsHide: true, stdio: 'ignore' });
    const late = setTimeout(() => child.kill(), 15_000);
    child.once('error', () => resolve(false));
    child.once('exit', (code) => {
      clearTimeout(late);
      resolve(code === 0);
    });
  });
/* WINDOWS-END */
/** A page in the panel's browser, seen and put in front; if nothing showed, once more in the computer's own browser. */
async function openPage(href) {
  const chrome = findBrowser();
  if (chrome) {
    const seen = await startSeen(path.basename(chrome).replace(/\.exe$/i, ''), () => openInFront(href));
    if (seen !== 'none') return seen;
  }
  return startSeen('chrome,msedge,firefox,brave,opera', () => openWithDefault(href, true), true);
}
/** The programs an order can open: what Windows calls each, and the names its window goes by. Nothing else is ever started. */
const APPS = {
  notepad: { ar: 'المفكرة', start: 'notepad', names: 'notepad', exe: ['notepad.exe'] },
  calculator: { ar: 'الحاسبة', start: 'calc', names: 'calculatorapp,applicationframehost,win32calc', exe: ['CalculatorApp.exe', 'win32calc.exe'] },
  paint: { ar: 'الرسام', start: 'mspaint', names: 'mspaint', exe: ['mspaint.exe'] },
  files: { ar: 'مستكشف الملفات', start: 'explorer', names: 'explorer' },
  settings: { ar: 'إعدادات ويندوز', start: 'ms-settings:', names: 'systemsettings,applicationframehost' },
  word: { ar: 'Word', start: 'winword', names: 'winword', exe: ['WINWORD.EXE'] },
  excel: { ar: 'Excel', start: 'excel', names: 'excel', exe: ['EXCEL.EXE'] },
  powerpoint: { ar: 'PowerPoint', start: 'powerpnt', names: 'powerpnt', exe: ['POWERPNT.EXE'] },
  outlook: { ar: 'Outlook', start: 'outlook', names: 'outlook,olk', exe: ['OUTLOOK.EXE', 'olk.exe'] },
  teams: { ar: 'Teams', start: 'ms-teams:', names: 'ms-teams,teams', exe: ['ms-teams.exe', 'Teams.exe'] },
};
const windowsOnly = () => {
  if (process.platform !== 'win32') throw new Error('هذا الأمر على ويندوز فقط.');
};
const KEYS = { play_pause: [179, 'ضغطت تشغيل/إيقاف مؤقت'], next: [176, 'التالي'], previous: [177, 'السابق'], volume_up: [175, 'رفعت الصوت'], volume_down: [174, 'خفضت الصوت'], mute: [173, 'ضغطت كتم الصوت'] };
/** The first video YouTube finds, so it plays at once; '' when its page cannot be read (the results are opened then). */
async function firstVideo(what) {
  try {
    const res = await fetch(`https://www.youtube.com/results?search_query=${encodeURIComponent(what)}`, { headers: { 'accept-language': 'ar,en' }, signal: AbortSignal.timeout(6000) });
    return /"videoRenderer":\{"videoId":"([\w-]{11})"/.exec(await res.text())?.[1] ?? '';
  } catch {
    return '';
  }
}
/** One step of an order. { text, sure }: what was done in words, and whether it was seen to happen. Throws when it was not. */
async function doStep(step) {
  const value = String(step?.value ?? '').slice(0, 2000);
  const opened = (seen, text) => {
    if (seen === 'none') throw new Error(`طلبت من ويندوز يفتحه وما ظهرت أي نافذة (${text})`);
    return { text: seen === 'shown' ? `${text} وظهرت قدام.` : `${text}، بس ما قدرت أتأكد إنها ظهرت.`, sure: seen === 'shown' };
  };
  const results = (q) => (q ? `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}` : 'https://www.youtube.com/');
  switch (step?.do) {
    case 'play': {
      const video = await firstVideo(value);
      return opened(await openPage(video ? `https://www.youtube.com/watch?v=${video}` : results(value)), video ? `شغّلت أول نتيجة في يوتيوب عن: ${value}` : `فتحت نتائج يوتيوب عن: ${value}`);
    }
    case 'youtube':
      return opened(await openPage(results(value)), value ? `فتحت نتائج يوتيوب عن: ${value}` : 'فتحت يوتيوب');
    case 'search':
      return opened(await openPage(`https://www.google.com/search?q=${encodeURIComponent(value)}`), `فتحت بحث قوقل عن: ${value}`);
    case 'site':
      return opened(await openPage(checkOpenUrl(value)), `فتحت ${new URL(value).host}`);
    case 'app': {
      windowsOnly();
      const app = Object.hasOwn(APPS, value) ? APPS[value] : null;
      if (!app) throw new Error('هذا البرنامج مو في القائمة.');
      return opened(await startSeen(app.names, () => runTool('cmd.exe', ['/d', '/c', 'start', '', app.start]), true), `فتحت ${app.ar}`);
    }
    case 'close': {
      windowsOnly();
      const app = Object.hasOwn(APPS, value) ? APPS[value] : null;
      if (!app?.exe) throw new Error('هذا البرنامج ما أقفله.');
      // Asked to close, never forced: a program with unsaved work asks about it first.
      const any = (await Promise.all(app.exe.map((exe) => runTool('taskkill.exe', ['/IM', exe])))).some(Boolean);
      if (!any) throw new Error(`${app.ar} مو مفتوح، أو ما قبل يقفل.`);
      return { text: `طلبت من ${app.ar} يقفل. لو فيه شغل ما انحفظ بيسأل عنه على الشاشة.`, sure: true };
    }
    case 'media': {
      windowsOnly();
      const key = Object.hasOwn(KEYS, value) ? KEYS[value] : null;
      if (!key) throw new Error('زر غير معروف.');
      const times = value.startsWith('volume_') ? 5 : 1;
      if (!(await runTool('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$k = New-Object -ComObject WScript.Shell; 1..${times} | ForEach-Object { $k.SendKeys([char]${key[0]}) }`]))) throw new Error('ويندوز ما قبل ضغطة الزر.');
      return { text: `${key[1]}.`, sure: true };
    }
    case 'file': {
      const file = await findTarget(value);
      if (isProgramPath(file)) throw new Error('هذا برنامج أو سكربت، وما أفتحه.');
      if (fs.statSync(file).isFile() && !OPENABLE.test(file)) throw new Error('أفتح المستندات والصور والمقاطع فقط.');
      await openWithDefault(file, false);
      return { text: `طلبت فتح ${path.basename(file)}، بس ما قدرت أتأكد إنه ظهر.`, sure: false };
    }
    case 'freeze': {
      const no = screenLock.hasPin() ? screenLock.lock() : 'ما فيه رقم سري للشاشة. اضغط «تجميد» من اللابتوب أول مرة واختره.';
      if (no) throw new Error(no);
      return { text: 'جمّدت الشاشة.', sure: true };
    }
    default:
      throw new Error('خطوة غير معروفة.');
  }
}
function openPanel(address) {
  const chrome = findBrowser();
  const profile = PANEL_PROFILE;
  try {
    // PANEL_KIOSK=on: the browser's own kiosk window (no way out of full screen but closing it).
    if (chrome) spawn(chrome, [`--app=${address}`, `--user-data-dir=${profile}`, /^(on|yes|true|1)$/i.test(process.env.PANEL_KIOSK ?? '') ? '--kiosk' : '--start-fullscreen', '--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required'], { detached: true, stdio: 'ignore' }).unref();
    else if (process.platform === 'darwin') spawn('open', [address], { detached: true, stdio: 'ignore' }).unref();
    else if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', address], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    else spawn('xdg-open', [address], { detached: true, stdio: 'ignore' }).unref();
  } catch (error) {
    log(`⚠ Could not open the panel (${why(error)}). Open ${address} in a browser.`);
  }
}

// ---------- Telling the user on WhatsApp (their alert number in MAAI) ----------

/**
 * The bot sends MAAI the facts and MAAI writes the message to the alert number (Settings → My teams), through this
 * same bot; when WhatsApp here is down MAAI tells the phones instead. ALERTS=off in .env stops all of it.
 */
/** The last alerts and where each went, for the panel: what was said, never the log line behind an error. */
function noteAlert(body, sent) {
  panel.alerts.unshift({ at: Date.now(), kind: body.kind, tone: body.tone ?? '', items: body.kind === 'status' ? (body.items ?? []).slice(0, 6) : [], count: body.count ?? 0, sent });
  panel.alerts.length = Math.min(panel.alerts.length, 20);
}
function tellOwner(body) {
  if (body.kind !== 'test' && /^(off|no|false|0)$/i.test(process.env.ALERTS ?? '')) return Promise.resolve(false);
  // A failure here is said plainly, never as an error: an error would ask for another alert.
  return askMaai('POST', '/alert', { ...body, wa: panel.wa === 'ready' }).then(
    (r) => {
      noteAlert(body, r.sent === 'whatsapp' || r.sent === 'push' ? r.sent : 'held');
      log(`Told you on ${r.sent === 'whatsapp' ? 'WhatsApp' : r.sent === 'push' ? 'your phone' : 'nothing (MAAI held it back)'}: ${body.kind}${body.tone ? ` ${body.tone}` : ''}.`);
      return r.sent === 'whatsapp' || r.sent === 'push';
    },
    (error) => {
      noteAlert(body, 'failed');
      log(`Could not pass an alert to MAAI (${why(error)}).`);
      return false;
    },
  );
}
/**
 * MAAI itself not answering cannot be told through MAAI. The bot keeps the alert number (asked of MAAI, held in
 * memory only) and, after five minutes without an answer (an update of MAAI takes one or two), says so on WhatsApp
 * by itself; and says when MAAI answers again.
 */
let ownerPhone = '';
let maaiDownTold = false;
const askOwner = () => askMaai('GET', '/owner').then((r) => { ownerPhone = /^\d{8,15}$/.test(String(r?.alertPhone ?? '')) ? String(r.alertPhone) : ''; }, () => {});
setTimeout(askOwner, 15_000).unref();
setInterval(askOwner, 3_600_000).unref();
async function sayDirect(text) {
  if (!ownerPhone || panel.wa !== 'ready' || /^(off|no|false|0)$/i.test(process.env.ALERTS ?? '')) return false;
  const target = chatOf[ownerPhone] || `${ownerPhone}@c.us`;
  try {
    rememberSent(target, text);
    await typeLikeAPerson(target, text);
    await withTimeout(wa.sendMessage(target, text), 60_000, 'sending an alert').finally(() => typing.stop(target));
    log('Told you on WhatsApp directly (MAAI is not answering, or is back).');
    return true;
  } catch (error) {
    log(`Could not send an alert on WhatsApp directly (${why(error)}).`);
    return false;
  }
}
const oneOf = (list) => list[Math.floor(Math.random() * list.length)];
async function watchMaai(now) {
  const quiet = now - Math.max(panel.maaiAt, panel.startedAt);
  if (!maaiDownTold && panel.maaiError && quiet > 5 * 60_000) {
    maaiDownTold = true; // said once, even when it could not be sent: the next word is "back"
    await sayDirect(`🔴 ${oneOf(['معي ما يرد', 'خادم معي واقف', 'الاتصال بمعي مقطوع'])} من ${Math.round(quiet / 60_000)} دقايق. ${oneOf(['الرسائل تنتظر عندي لين يرجع.', 'أحتفظ بالرسائل وأرسلها أول ما يرجع.'])}`);
  } else if (maaiDownTold && !panel.maaiError && now - panel.maaiAt < 60_000) {
    maaiDownTold = false;
    await sayDirect(`🟢 ${oneOf(['رجع معي يرد', 'معي رجع يشتغل', 'رجع الاتصال بمعي'])}.`);
  }
}
/** The first time this arrives on a computer, one test alert goes out by itself, so the user sees the way works. */
const TEST_MARK = path.join(HERE, '.alert-test');
let testTried = false;
/**
 * The battery, asked of Windows itself every two minutes, so it is known with the panel closed too (the open panel
 * also says it, more often). BatteryStatus 1, 4 and 5 are the ones that mean "running on the battery".
 */
function readPower() {
  if (process.platform !== 'win32') return;
  const ask = '$b = Get-CimInstance Win32_Battery | Select-Object -First 1; if ($b) { "$($b.EstimatedChargeRemaining),$($b.BatteryStatus)" }';
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ask], { timeout: 20_000, windowsHide: true }, (error, out) => {
    const m = /^(\d{1,3}),(\d{1,2})\s*$/.exec(String(out ?? '').trim());
    if (!error && m && Number(m[1]) <= 100) panel.power = { level: Number(m[1]), charging: !['1', '4', '5'].includes(m[2]), at: Date.now() };
  });
}
setTimeout(readPower, 20_000).unref();
setInterval(readPower, 2 * 60_000).unref();
const alertWatch = createAlertWatch();
/** QUIET_HOURS in .env: "23-7" unless set; "off" for none. */
const QUIET_HOURS = /^(off|no|false|0)$/i.test(process.env.QUIET_HOURS ?? '') ? '' : process.env.QUIET_HOURS || '23-7';
/**
 * What the panel lets the user change without opening .env: the quiet hours, the weather's place and the battery's
 * limits. Kept in .panel-settings beside the bot; a part that is not there comes from .env, then from the usual.
 */
const settingsFile = path.join(HERE, '.panel-settings');
const settings = { quiet: QUIET_HOURS || 'off', weather: 'off', warn: 50, bad: 15, ...checkSettings({ weather: process.env.WEATHER || '24.71,46.68,الرياض' }) };
try {
  Object.assign(settings, checkSettings(JSON.parse(fs.readFileSync(settingsFile, 'utf8'))));
} catch {}
/** Saves what the panel sent, when every part of it is right; null when any is not. */
function saveSettings(raw) {
  const asked = Object.keys(raw).filter((k) => k !== 'bad');
  const good = checkSettings(raw);
  if (!asked.length || asked.some((k) => !(k in good))) return null;
  const placeWas = settings.weather;
  Object.assign(settings, good);
  writePrivate(settingsFile, JSON.stringify(settings));
  log('The panel changed its settings.');
  if (settings.weather !== placeWas) {
    panel.weather = null;
    void readWeather();
  }
  return { ...settings };
}
const awayNote = createAwayNote({ bootAt: Date.now(), uptime: os.uptime() });
setInterval(() => awayNote.tick(Date.now()), 15_000).unref();
/** Errors in the log since the last message: gathered for a minute, then at most one message in a quarter of an hour. */
const errorsSeen = { n: panel.next, count: 0, last: '', firstAt: 0, sentAt: 0 };
setInterval(() => {
  try {
    const now = Date.now();
    const power = panel.power && now - panel.power.at < 10 * 60_000 ? panel.power : null;
    const state = { wa: panel.wa, maaiAt: panel.maaiAt, maaiError: panel.maaiError, startedAt: panel.startedAt, queue: queue.length, budget: panel.budget, device: deviceHealth(), board: panel.board, boardAt: panel.boardAt };
    if (!testTried && panel.wa === 'ready' && !fs.existsSync(TEST_MARK)) {
      testTried = true;
      void tellOwner({ kind: 'test' }).then((ok) => ok && writePrivate(TEST_MARK, VERSION));
    }
    void watchMaai(now);
    // At night only red is told; yellow and the log's errors wait for the morning. Wrong PINs and tests are never held.
    const quiet = quietAt(new Date(now).getHours(), settings.quiet);
    panel.quiet = quiet;
    const status = alertWatch(alertsOf(state, { now, down: false, online: true, battery: power, limits: settings }), now, quiet);
    if (status) void tellOwner(status);
    for (const l of panel.lines) {
      if (l.n < errorsSeen.n || l.level !== 'error') continue;
      errorsSeen.count++;
      errorsSeen.last = l.text.trim().slice(0, 200);
      errorsSeen.firstAt ||= now;
    }
    errorsSeen.n = panel.next;
    if (!quiet && errorsSeen.count && now - errorsSeen.firstAt >= 60_000 && now - errorsSeen.sentAt >= 15 * 60_000) {
      void tellOwner({ kind: 'errors', count: errorsSeen.count, last: errorsSeen.last });
      Object.assign(errorsSeen, { count: 0, last: '', firstAt: 0, sentAt: now });
    }
  } catch {}
}, 30_000).unref();

/** How loaded this computer is, in whole percents: processor since the last look, memory, and the bot's disk. */
let cpuWas = null;
function deviceHealth() {
  const out = { cpu: null, mem: null, disk: null };
  try {
    const now = os.cpus().reduce((a, c) => ({ idle: a.idle + c.times.idle, all: a.all + c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq }), { idle: 0, all: 0 });
    if (cpuWas && now.all - cpuWas.all > 500) out.cpu = Math.max(0, Math.min(100, Math.round(100 * (1 - (now.idle - cpuWas.idle) / (now.all - cpuWas.all)))));
    if (!cpuWas || now.all - cpuWas.all > 500) cpuWas = { ...now, cpu: out.cpu ?? cpuWas?.cpu ?? null };
    out.cpu ??= cpuWas.cpu;
    out.mem = Math.round(100 * (1 - os.freemem() / os.totalmem()));
    const disk = fs.statfsSync(HERE);
    if (disk.blocks > 0) out.disk = Math.round(100 * (1 - disk.bavail / disk.blocks));
  } catch {}
  return out;
}

// ULTRON-START (server/device-bot-ultron.test.ts runs this block on its own; keep it free of other names)
/**
 * Orders plain enough to need no model, as one step (see doStep). Used at the laptop, and when Claude cannot be asked: open or search
 * YouTube, search Google, open a site, and two harmless programs. In Arabic or English. Anything else is null, and is
 * Ultron's. What is searched for is only ever put in a search address, never run.
 */
const SITES = [
  [/^(?:ال)?(?:جيميل|gmail)$/, 'https://mail.google.com/'],
  [/^(?:خرائط|خرايط)(?: (?:قوقل|جوجل))?$|^google maps$/, 'https://maps.google.com/'],
  [/^(?:تويتر|منصه اكس|twitter)$/, 'https://x.com/'],
  [/^(?:منصه )?ناجز$|^najiz$/, 'https://najiz.sa/'],
  [/^(?:منصه )?ابشر$|^absher$/, 'https://www.absher.sa/'],
  [/^(?:نتفلكس|نتفليكس|netflix)$/, 'https://www.netflix.com/'],
];
const PROGRAMS = [
  [/^(?:ال)?مفكره$|^notepad$/, 'notepad'],
  [/^(?:الاله )?(?:ال)?حاسبه$|^(?:the )?calc(?:ulator)?$/, 'calculator'],
];
function directOrder(said) {
  const text = String(said ?? '').normalize('NFC').replace(/[\u064B-\u0652\u0640\u200E\u200F]/g, '').replace(/["'“”«»]/g, (q) => (q === "'" ? q : ' ')).replace(/\s+/g, ' ').trim()
    .replace(/^(?:لو سمحت|من فضلك|please)[،,]? /i, '').replace(/[،,]? ?(?:لو سمحت|من فضلك|please)$/i, '').replace(/[.!؟?،,\s]+$/, '');
  if (!text || text.length > 200) return null;
  // The same text with letters written alike, one for one, so a place in it is the same place in the user's own words.
  const flat = text.replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[A-Z]/g, (c) => c.toLowerCase());
  const YT = '(?:ال)?يوتيوب|ي?you ?tube(?:\\.com)?';
  const GG = '(?:قوقل|جوجل|غوغل|google(?:\\.com)?)';
  const OPEN = '(?:افتح|افتحي|فتح|open|launch|go to)(?: لي)?';
  const PLAY = '(?:شغل|شغلي|سمعني|play)(?: لي)?';
  const FIND = '(?:ابحث|ابحثي|دور|دوري|search|find|look up)(?: لي)?';
  /** The user's own words from a place on, without the joining words before what is wanted. */
  const rest = (from, to = text.length) => {
    const skip = new RegExp(`^ ?(?:(?:و|ثم |and |then )? ?(?:${PLAY}|${FIND}|start)(?= |$))? ?(?:(?:عن|for) )?`).exec(flat.slice(from, to));
    return text.slice(from + (skip ? skip[0].length : 0), to).trim();
  };
  const youtube = (q, play = false) => ({ do: play && q ? 'play' : 'youtube', value: q });
  const google = (q) => (q ? { do: 'search', value: q } : { do: 'site', value: 'https://www.google.com/' });
  const plays = new RegExp(`(?:^| |و)${PLAY} `).test(flat);

  let m = new RegExp(`^(?:${OPEN} )?(?:موقع )?(${YT})$`).exec(flat);
  if (m) return youtube('');
  m = new RegExp(`^${OPEN} (?:علي |في )?(?:${YT})(?= )`).exec(flat);
  if (m) return youtube(rest(m[0].length), plays);
  m = new RegExp(`^${OPEN} ${GG}$`).exec(flat);
  if (m) return google('');
  m = new RegExp(`^${OPEN} ${GG}(?= )(?! (?:maps|drive|chrome|docs))`).exec(flat);
  if (m) return google(rest(m[0].length));

  m = new RegExp(`^(?:${OPEN}|${PLAY}|start) (?:موقع |تطبيق |برنامج )?(.+)$`).exec(flat);
  if (m) {
    const site = SITES.find(([name]) => name.test(m[1]));
    if (site) return { do: 'site', value: site[1] };
    const program = PROGRAMS.find(([name]) => name.test(m[1]));
    if (program) return { do: 'app', value: program[1] };
  }
  // A web address, and not a file's name.
  m = new RegExp(`^${OPEN} (?:موقع )?((?:https?://)?(?:[a-z0-9-]+\\.)+[a-z]{2,24}(?:[/?#]\\S*)?)$`).exec(flat);
  if (m && !/^[^/]+\.(?:exe|msi|bat|cmd|com|ps1|vbs|js|sh|py|zip|rar|docx?|xlsx?|pptx?|pdf|txt|csv|jpe?g|png|gif|mp[34]|mov)$/.test(m[1].replace(/^https?:\/\//, '')) || (m && /^(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+\.com$/.test(m[1]))) {
    const typed = text.slice(text.length - m[1].length);
    return { do: 'site', value: /^https?:/i.test(typed) ? typed : `https://${typed}` };
  }
  // "play ..." is a song or a clip, unless it is a part of the computer or two orders in one.
  m = new RegExp(`^${PLAY} (.+?)(?: (?:في|علي|من|on|in) (?:${YT}))?$`).exec(flat);
  if (m && !/(?:^|\s)(?:ال)?(?:جهاز|كمبيوتر|لابتوب|واي فاي|وايفاي|بلوتوث|كاميرا|شاشه|بوت|وضع|برنامج|تطبيق|ملف|ultron|الترون|اولترون|pilot|mode|bluetooth|wifi|camera)(?:\s|$)/.test(m[1])) return youtube(text.slice(flat.indexOf(m[1]), flat.indexOf(m[1]) + m[1].length), true);

  m = new RegExp(`^${FIND} (?:في |ب|علي |on |in )?(${YT}|${GG})(?= )`).exec(flat);
  if (m) return new RegExp(`^(?:${YT})$`).test(m[1]) ? youtube(rest(m[0].length)) : google(rest(m[0].length));
  m = new RegExp(`^${FIND} (?:عن |for )?(.+?)(?: (?:في |علي |on |in )(${YT}|${GG}))?$`).exec(flat);
  // Without a place named, a search for the user's own things (a file, an email) is not the web's.
  if (m && (m[2] || !/(?:^|\s)(?:ال)?(?:ملف|ملفات|مجلد|ايميل|بريد|رساله|رسائل|file|files|folder|email|emails|inbox|my)(?:\s|$)/.test(m[1]))) {
    const at = flat.indexOf(m[1]);
    const q = text.slice(at, at + m[1].length);
    return m[2] && new RegExp(`^(?:${YT})$`).test(m[2]) ? youtube(q) : google(q);
  }
  return null;
}

/**
 * Ultron (OpenUltron) is another program on this computer, with its own folder and its own little server on
 * 127.0.0.1. The bot starts and stops it and passes it one written order at a time, from this panel or from the
 * signed-in app; nothing on the internet reaches Ultron itself.
 *
 * Two rules keep an order from doing more than it says:
 * - it is started without control of the mouse and keyboard, and is given no order while it has it;
 * - every order is a conversation of its own, so an action Ultron asks to confirm (sending, deleting, closing a
 *   program, shutting down) is never confirmed by the next order: it stays undone, and the answer says so.
 */
function createUltron(io) {
  const STARTING_MS = 4 * 60_000;
  const KEEP = 8;
  const s = { state: 'none', mouse: false, problem: '', log: [] };
  let port = 0;
  let startedAt = 0;
  let busy = false;
  function note(text, from) {
    const entry = { at: io.now(), from, text, ok: null, output: '' };
    s.log.unshift(entry);
    s.log.length = Math.min(s.log.length, KEEP);
    return entry;
  }
  /** Whether Ultron answers on this port, and whether it can use the mouse. Another program there is not Ultron. */
  async function look(p) {
    const tools = await io.get(p, '/v1/ultron/tools').catch(() => null);
    if (!Array.isArray(tools) || !tools.some((t) => t?.name === 'open_app')) return null;
    return { port: p, mouse: tools.some((t) => String(t?.name).startsWith('desktop_') && t.on !== false) };
  }
  async function check() {
    if (!io.installed()) {
      Object.assign(s, { state: 'none', mouse: false, problem: '' });
      port = 0;
      return;
    }
    // It takes the next free port when 8000 is another program's; the one it had is asked first.
    let found = port ? await look(port) : null;
    if (!found) found = (await Promise.all(Array.from({ length: 10 }, (_, i) => look(8000 + i)))).find(Boolean) ?? null;
    if (found) {
      port = found.port;
      startedAt = 0;
      Object.assign(s, { state: 'on', mouse: found.mouse, problem: '' });
      return;
    }
    port = 0;
    s.mouse = false;
    if (startedAt && io.now() - startedAt < STARTING_MS) s.state = 'starting';
    else {
      if (startedAt) s.problem = 'ما اشتغل خلال ٤ دقايق. جرّب تشغّله من «Start Ultron.cmd» وشوف وش يقول.';
      startedAt = 0;
      s.state = 'off';
    }
  }
  return {
    check,
    view: () => ({ ...s, busy, log: s.log.map((x) => ({ ...x })) }),
    /** Starts it. An answer that is not empty says why not. */
    async start() {
      await check();
      if (s.state === 'none') return 'Ultron مو مثبّت على هذا الجهاز.';
      if (s.state !== 'off') return 'Ultron شغّال أو يشتغل الحين.';
      s.problem = '';
      startedAt = io.now();
      s.state = 'starting';
      try {
        await io.start();
      } catch (error) {
        startedAt = 0;
        Object.assign(s, { state: 'off', problem: `ما قدرت أشغّله: ${io.why(error)}` });
        return s.problem;
      }
      return '';
    },
    async stop() {
      await io.stop();
      startedAt = 0;
      await check();
      return s.state === 'on' ? 'Ultron لسه شغّال: اقفله من المكان اللي شغّلته منه.' : '';
    },
    /** One order, and what came of it: { ok, output }. Never throws. */
    async ask(text, from, given = null) {
      const order = typeof text === 'string' ? text.trim() : '';
      if (!order || order.length > 1000) return { ok: false, output: 'اكتب أمر من ١ إلى ١٠٠٠ حرف.', refused: true };
      // Whoever is beside a frozen screen must not find a browser or a program opened over it.
      if (io.frozen()) return { ok: false, output: 'شاشة اللابتوب مجمّدة. افتحها برقمك السري عشان تنفّذ الأوامر.', refused: true };
      const plain = given ? null : directOrder(order);
      let steps = given ?? (plain ? [plain] : null);
      let entry = null;
      if (!steps && from === 'panel') {
        // Typed here: read by Claude through MAAI, as one written in the app is before it comes.
        entry = note(order, from);
        const read = await io.understand(order).catch(() => null);
        if (Array.isArray(read?.steps) && read.steps.length) steps = read.steps;
        else if (Array.isArray(read?.steps) && read.say) {
          Object.assign(entry, { ok: true, output: String(read.say).slice(0, 300) });
          return { ok: true, output: entry.output, answered: true };
        }
      }
      if (Array.isArray(steps) && steps.length === 1 && steps[0]?.do === 'ultron') steps = null;
      if (steps) {
        entry ??= note(order, from);
        const said = [];
        let sure = true;
        try {
          for (const step of steps.slice(0, 4)) {
            const out = await io.doStep(step);
            said.push(out.text);
            sure = sure && out.sure;
          }
          Object.assign(entry, { ok: true, output: said.join('\n') });
          return { ok: true, output: entry.output, ...(sure ? {} : { answered: true }) };
        } catch (error) {
          Object.assign(entry, { ok: false, output: [...said, `ما تم: ${io.why(error)}`].join('\n') });
          return { ok: false, output: entry.output };
        }
      }
      const drop = (out) => {
        if (entry) Object.assign(entry, { ok: out.ok, output: out.output });
        return out;
      };
      if (busy) return drop({ ok: false, output: 'Ultron ينفّذ أمر قبله. جرّب بعد ما يخلص.', refused: true });
      busy = true;
      try {
        // Looked at again just before: it may have been started by hand, with the mouse, since the last look.
        await check();
        if (s.state !== 'on') return drop({ ok: false, output: s.state === 'none' ? 'Ultron مو مثبّت على اللابتوب.' : s.state === 'starting' ? 'Ultron لسه يشتغل. جرّب بعد دقيقة.' : 'Ultron واقف. شغّله من «مكتب معي» ← الإدارة.', refused: true });
        if (s.mouse) return drop({ ok: false, output: 'التحكم بالماوس مفتوح في Ultron. وقّفه وشغّله من «مكتب معي» عشان تنرسل له الأوامر.', refused: true });
        entry ??= note(order, from);
        try {
          const answer = await io.reply(port, { conversation_id: `maai-${io.id()}`, messages: [{ role: 'user', content: order }] });
          const said = String(answer?.text ?? '').trim().slice(0, 3500);
          entry.ok = Boolean(said) && answer?.draft_pending !== true;
          entry.output = answer?.draft_pending === true ? `ما تنفّذ: هذا الفعل يحتاج موافقة، والموافقات من «معي» ما انبنت للحين.${said ? `\n${said}` : ''}` : said || 'Ultron ما رد بشي.';
        } catch (error) {
          entry.ok = false;
          entry.output = `ما وصل رد من Ultron: ${io.why(error)}`;
        }
        // What Ultron says it did is its word only: the app shows an answer, not "done".
        return { ok: entry.ok, output: entry.output, ...(entry.ok ? { answered: true } : {}) };
      } finally {
        busy = false;
      }
    },
  };
}
// ULTRON-END

/** Where Ultron is: ULTRON_DIR in .env, else a folder named OpenUltron on the desktop. */
const ultronDir = () => [process.env.ULTRON_DIR, path.join(os.homedir(), 'Desktop', 'OpenUltron'), path.join(os.homedir(), 'OneDrive', 'Desktop', 'OpenUltron')].find((d) => d && fs.existsSync(ultronPython(d))) ?? '';
/** Its own Python, there once it is installed (python.exe, or the one that opens no window). */
const ultronPython = (dir, windowless = false) => (process.platform === 'win32' ? path.join(dir, '.venv', 'Scripts', windowless ? 'pythonw.exe' : 'python.exe') : path.join(dir, '.venv', 'bin', 'python'));
/** What Ultron is started with: this computer's settings, without the bot's own (its key, the user's number) and without the mouse. */
const ultronEnv = () => ({ ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !envNames.has(name) && !/^(MAAI|XAI|GROK)_/.test(name))), ULTRON_DISABLE_DESKTOP_CONTROL: '1', ULTRON_DISABLE_BUGBOUNTY: '1' });
async function ultronFetch(port, where, options, ms) {
  const res = await fetch(`http://127.0.0.1:${port}${where}`, { ...options, redirect: 'error', signal: AbortSignal.timeout(ms) });
  if (res.ok) return res.json();
  const said = await res.json().catch(() => null);
  throw new Error(typeof said?.detail === 'string' ? said.detail.slice(0, 300) : `HTTP ${res.status}`);
}
const ultron = createUltron({
  now: () => Date.now(),
  id: () => crypto.randomUUID(),
  why: (error) => (error?.name === 'TimeoutError' ? 'طوّل أكثر من ٤ دقايق' : why(error)),
  installed: () => Boolean(ultronDir()),
  frozen: () => screenLock.locked(),
  doStep,
  understand: (text) => askMaai('POST', '/laptop', { text }),
  get: (port, where) => ultronFetch(port, where, {}, 3000),
  reply: (port, body) => ultronFetch(port, '/v1/ultron/reply', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, 4 * 60_000),
  start: () =>
    new Promise((resolve, reject) => {
      const dir = ultronDir();
      const child = spawn(ultronPython(dir, true), ['-m', 'ultron.ultron_desktop'], { cwd: dir, detached: true, stdio: 'ignore', windowsHide: true, env: ultronEnv() });
      child.once('error', reject);
      child.once('spawn', () => {
        child.unref();
        resolve();
      });
    }),
  // Ultron's own launcher knows which processes are its own, and stops those with what they started.
  stop: () =>
    new Promise((resolve, reject) => {
      const dir = ultronDir();
      if (!dir) return resolve();
      execFile(ultronPython(dir), ['-c', 'from ultron import launcher as l; l.stop(l.desktop_processes())'], { cwd: dir, windowsHide: true, timeout: 60_000, env: ultronEnv() }, (error) => (error ? reject(new Error('ما قدرت أوقفه. اقفله من أيقونته جنب الساعة.')) : resolve()));
    }),
});
/** A button or an order from the panel. An answer that is not empty says why it was not done. */
async function ultronAct(what, order) {
  if (what === 'ask') {
    // Refused at once is said at once; an order taken shows in the list while it is being done.
    const first = await Promise.race([ultronAsk(order, 'panel'), pause(4000)]);
    return first?.refused ? first.output : '';
  }
  const no = what === 'start' ? await ultron.start() : await ultron.stop();
  if (!no) log(what === 'start' ? 'Action ultron: starting it' : 'Action ultron: stopped');
  return no;
}
/** The log says that an order came and how it ended, never what was asked or answered. */
async function ultronAsk(order, from, steps = null) {
  busyCommands++;
  try {
    const out = await ultron.ask(order, from, steps);
    log(`Action ultron: an order from ${from === 'site' ? 'MAAI' : 'the panel'} ${out.ok ? (out.answered ? 'was answered' : 'was done') : 'was not done'}`);
    return out;
  } finally {
    busyCommands--;
  }
}
setTimeout(() => void ultron.check().catch(() => {}), 5000).unref();
setInterval(() => void ultron.check().catch(() => {}), 15_000).unref();

startPanel({
  extra: () => {
    try {
      return { queue: queue.length, grok: grokModel, voice: voiceReport.state, restartable: Boolean(process.env.MAAI_LAUNCHER), device: deviceHealth(), ultron: ultron.view(), weather: panel.weather, qr: panel.qr, alerts: panel.alerts, quiet: panel.quiet, limits: { warn: settings.warn, bad: settings.bad }, settings: { ...settings } };
    } catch {
      return { queue: 0, grok: '', voice: '', restartable: Boolean(process.env.MAAI_LAUNCHER), device: deviceHealth(), ultron: ultron.view(), weather: panel.weather, qr: panel.qr, alerts: panel.alerts, quiet: panel.quiet, limits: { warn: settings.warn, bad: settings.bad }, settings: { ...settings } };
    }
  },
  sync: () => sync(),
  health: () => checkHealth(),
  alert: (body) => tellOwner(body),
  settings: (raw) => saveSettings(raw),
  ultron: (what, order) => ultronAct(what, order),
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
  // Without a window the panel is the only screen, so the window stays when the panel is turned off.
  const on = (v) => /^(on|yes|true|1)$/i.test(v ?? '');
  const hidden = !on(process.env.SHOW_WINDOW) && !/^(off|no|false|0)$/i.test(process.env.PANEL_OPEN ?? '');
  const text = [
    '@echo off',
    'rem Starts the MAAI WhatsApp bot when you sign in to Windows. Made by the bot; set START_WITH_WINDOWS=off in its .env to stop it.',
    'chcp 65001 >nul',
    `cd /d "${cmd(HERE)}"`,
    `start "MAAI bot" /min "${cmd(process.execPath)}" "${cmd(path.join(HERE, 'bot.mjs'))}"${hidden ? ' --hidden' : ''}`,
    '',
  ].join('\r\n');
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) return;
  fs.writeFileSync(file, text);
  log(`✓ From now on the bot starts by itself when you sign in to Windows (${hidden ? 'with no window: the panel is its screen' : 'minimised window "MAAI bot"'}).`);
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
  const away = awayNote.why(Date.now());
  let res;
  try {
    res = await fetch(`${BASE}${route}`, {
      method,
      headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json', ...(away ? { 'x-bot-away': away } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      // Waiting for commands holds the request open up to 25 s.
      signal: AbortSignal.timeout(45_000),
    });
  } catch (error) {
    awayNote.failed(Date.now(), 0);
    throw error;
  }
  if (res.status >= 500) awayNote.failed(Date.now(), res.status);
  else awayNote.worked(Date.now());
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
  qrcode.generate(qr, { small: true }, (text) => {
    panel.qr = text;
    console.log(text);
  });
  console.log('Tip: put MY_PHONE=9665XXXXXXXX in .env and MAAI shows you a code to type instead of scanning.\n');
  if (!qrTold) void tellLink({ qr: true });
  qrTold = true;
});
wa.on('code', (code) => {
  panel.wa = 'link';
  panel.code = code;
  panel.qr = '';
  const shown = `${code.slice(0, 4)}-${code.slice(4)}`;
  console.log(`\nWhatsApp needs linking. On the phone: WhatsApp → Linked devices → Link a device → Link with phone number instead, and type:\n\n    ${shown}\n\n(also shown in MAAI; a new code comes every 3 minutes)\n`);
  void tellLink({ code });
});
wa.on('authenticated', () => {
  panel.wa = 'linked';
  panel.code = '';
  panel.qr = '';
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
        const npm = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--no-save', '--no-audit', '--no-fund', ...STT_PACKAGES], { cwd: HERE, stdio: ['ignore', 'ignore', 'pipe'], shell: process.platform === 'win32', windowsHide: true });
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
  await typeLikeAPerson(msg.from, notice, 'prompt').catch(() => {});
  await withTimeout(wa.sendMessage(msg.from, notice), 45_000, 'sending a notice').catch(() => {}).finally(() => typing.stop(msg.from));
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
  panel.contactsAt = Date.now();
  panel.contacts = Number(out.kept) || 0;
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
/**
 * The health check's verdict on each part of the bot, from what was just measured (see checkHealth): good, warn,
 * bad, or off (optional and not in use), with what it means and what to do, in Arabic for the panel.
 */
function healthReport(f) {
  const minutes = (at) => Math.round((f.now - at) / 60_000);
  const out = [];
  const add = (id, name, state, text, fix = '') => out.push({ id, name, state, text, fix });

  if (f.wa === 'link') add('wa', 'واتساب', 'bad', 'مو مربوط بجوالك', 'اربطه من الجوال: واتساب ← الأجهزة المرتبطة.');
  else if (f.wa === 'lost') add('wa', 'واتساب', 'bad', 'انفصل', 'يعيد المحاولة لحاله. إذا طوّل اضغط «إعادة تشغيل».');
  else if (f.wa !== 'ready') add('wa', 'واتساب', 'warn', 'لسه يفتح', 'انتظر دقيقة وافحص مرة ثانية.');
  else if (f.waState !== 'CONNECTED') add('wa', 'واتساب', 'bad', f.waState ? 'مفتوح لكنه غير متصل (' + f.waState + ')' : 'مفتوح لكنه ما يستجيب', 'تأكد من نت الجوال والجهاز، ثم اضغط «إعادة تشغيل».');
  else add('wa', 'واتساب', 'good', 'متصل ويستجيب');

  if (f.maaiError) add('maai', 'الاتصال بمعي', 'bad', 'ما يوصل: ' + f.maaiError, 'تأكد من النت. وقت نشر تحديث يتوقف معي دقيقة تقريبًا ويرجع.');
  else add('maai', 'الاتصال بمعي', f.maaiMs > 5000 ? 'warn' : 'good', 'يرد خلال ' + (f.maaiMs / 1000).toFixed(1) + ' ث', f.maaiMs > 5000 ? 'الاتصال بطيء، تأكد من النت.' : '');

  // A held request comes back every 25 seconds, so three quiet minutes mean replies are not being picked up.
  if (f.wa === 'ready') {
    if (f.commandsAt && f.now - f.commandsAt < 3 * 60_000) add('commands', 'استلام الردود', 'good', 'ينتظر أوامر معي');
    else add('commands', 'استلام الردود', f.now - f.startedAt < 3 * 60_000 ? 'warn' : 'bad', f.commandsAt ? 'ساكت من ' + minutes(f.commandsAt) + ' دقيقة' : 'ما بدأ للحين', 'الردود ما تنرسل لين يرجع. اضغط «إعادة تشغيل».');
  }

  if (f.queue > 0) add('queue', 'الطابور', 'warn', f.queue + ' رسالة ما وصلت معي للحين', 'اضغط «أرسل الحين».');
  else add('queue', 'الطابور', 'good', 'ما فيه رسائل عالقة');

  if (f.contactsAt) add('contacts', 'جهات الاتصال', 'good', f.contacts + ' اسم، آخر تحديث قبل ' + (minutes(f.contactsAt) < 60 ? minutes(f.contactsAt) + ' دقيقة' : Math.round(minutes(f.contactsAt) / 60) + ' ساعة'));
  else add('contacts', 'جهات الاتصال', 'warn', 'ما انرسلت من بعد التشغيل', 'إذا بقيت كذا بعد خمس دقائق، اضغط «إعادة تشغيل».');

  if (f.voice === 'off') add('voice', 'الرسائل الصوتية', 'off', 'موقفة' + (f.voiceDetail ? ': ' + f.voiceDetail : ''));
  else add('voice', 'الرسائل الصوتية', f.voice === 'ready' ? 'good' : 'warn', f.voice === 'ready' ? 'جاهزة للكتابة' : 'مو جاهزة' + (f.voiceDetail ? ': ' + f.voiceDetail : ''), f.voice === 'ready' ? '' : 'أول مرة تاخذ دقائق للتنزيل. غيرها، اضغط «إعادة تشغيل».');

  if (f.budgetPaused) add('budget', 'الردود الذكية', 'warn', 'وصلت حد الشهر، الردود الحين بالرسالة الثابتة', 'ارفع الحد من معي ← الإدارة ← الاستخدام.');

  if (f.latest && f.latest !== f.version) add('version', 'النسخة', 'warn', f.version + '، والأحدث ' + f.latest, 'يحدّث نفسه خلال ربع ساعة، أو اضغط «إعادة تشغيل».');
  else add('version', 'النسخة', 'good', f.version + (f.latest ? ' (الأحدث)' : ''));

  if (f.freeGb !== null) add('disk', 'مساحة الجهاز', f.freeGb < 0.5 ? 'bad' : f.freeGb < 2 ? 'warn' : 'good', f.freeGb.toFixed(1) + ' قيقا فاضية', f.freeGb < 2 ? 'فضّ مساحة، واتساب يوقف إذا امتلأ الجهاز.' : '');

  if (!f.grokKey) add('grok', 'Grok', 'off', 'غير مفعّل (اختياري)');
  else add('grok', 'Grok', f.grok ? 'good' : 'warn', f.grok || 'فيه مفتاح بس ما اشتغل', f.grok ? '' : 'شوف سطر Grok في السجل.');

  const state = out.some((x) => x.state === 'bad') ? 'bad' : out.some((x) => x.state === 'warn') ? 'warn' : 'good';
  return { at: f.now, state, items: out };
}
/**
 * Keeps "typing…" showing in some chats. WhatsApp drops it after about 25 seconds, so beat() says it again; it shows
 * only from someone online, so the bot goes online for it and offline right after (while it is online the user's phone
 * may stay quiet). Nothing here ever fails a send: what went wrong is kept, for the reply's result.
 */
function createTyping(io) {
  const MAX_MS = 5 * 60_000;
  const chats = new Map();
  async function show(target) {
    const chat = chats.get(target);
    if (!chat) return;
    try {
      await io.online(true);
      await io.composing(target);
      chat.shownAt ??= Date.now();
    } catch (error) {
      chat.error = io.why(error);
    }
    // Stopped while this was on its way: take it back.
    if (!chats.has(target)) await clear(target);
  }
  async function clear(target) {
    await Promise.resolve(io.paused(target)).catch(() => {});
    if (!chats.size) await Promise.resolve(io.online(false)).catch(() => {});
  }
  async function start(target) {
    if (chats.has(target)) return;
    chats.set(target, { since: Date.now(), held: true });
    await show(target);
  }
  async function stop(target) {
    const chat = chats.get(target);
    if (!chat) return '';
    chats.delete(target);
    await clear(target);
    return chat.shownAt ? `typing shown for ${Math.round((Date.now() - chat.shownAt) / 1000)} s` : `typing not shown: ${chat.error || 'no answer from WhatsApp'}`;
  }
  return {
    start,
    stop,
    /** True when it already shows here; it then stays until stop(), whatever set() says. */
    hold(target) {
      const chat = chats.get(target);
      if (chat) chat.held = true;
      return Boolean(chat?.shownAt);
    },
    /** Exactly these chats (and the ones a reply is being typed in). */
    async set(targets) {
      const wanted = new Set(targets);
      await Promise.all([
        ...[...chats].filter(([target, chat]) => !chat.held && !wanted.has(target)).map(([target]) => stop(target)),
        ...[...wanted].filter((target) => !chats.has(target)).map((target) => {
          chats.set(target, { since: Date.now(), held: false });
          return show(target);
        }),
      ]);
    },
    async beat() {
      await Promise.all([...chats].map(([target, chat]) => (Date.now() - chat.since > MAX_MS ? stop(target) : show(target))));
    },
  };
}
/**
 * How a message is typed, by who is waiting for it. Every message to a person shows "typing…" first, for about as
 * long as its text takes to type, and never with the same timing twice:
 * - normal: MAAI's own replies and reminders (a pause as if reading, then 4 to 7 characters a second, 2 to 14 s).
 * - prompt: a reply the user approved in the app and expects to go now (a short pause, faster typing, at most 7 s).
 * - quick: a sign-in code someone is waiting for (at most 3 s).
 */
const PACES = {
  normal: { wait: [1500, 6000], perChar: [140, 250], least: 2000, most: 14_000 },
  prompt: { wait: [400, 1200], perChar: [90, 160], least: 1500, most: 7000 },
  quick: { wait: [500, 1500], perChar: [140, 250], least: 2000, most: 3000 },
};
/** How long to wait before "typing…" shows, and how long it shows, for a text of this many characters. */
function typingPlan(pace, length, between) {
  const p = PACES[pace] ?? PACES.normal;
  return { wait: between(...p.wait), type: Math.min(p.most, Math.max(p.least, length * between(...p.perChar))) };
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
    // Not windowsHide: these pass "hidden" on to the window they open, which then never shows.
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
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

/** Random whole milliseconds between two bounds. */
const between = (low, high) => Math.round(low + Math.random() * (high - low));

/** "typing…" in the chats being answered (see createTyping): WhatsApp shows it only from someone who is online. */
const typing = createTyping({
  composing: (target) => withTimeout(wa.pupPage.evaluate((id) => window.WWebJS.sendChatstate('typing', id), target), 5000, 'showing "typing…"'),
  paused: (target) => withTimeout(wa.pupPage.evaluate((id) => window.WWebJS.sendChatstate('stop', id), target), 5000, 'stopping "typing…"'),
  online: (on) => withTimeout(on ? wa.sendPresenceAvailable() : wa.sendPresenceUnavailable(), 5000, 'going online'),
  why,
});
setInterval(() => void typing.beat(), 8000).unref();
/** MAAI says, with every answer, who it is answering now: they see "typing…" until their reply goes out. */
const typingTo = (phones) => {
  if (Array.isArray(phones)) void typing.set(phones.map((p) => chatOf[p]).filter(Boolean));
};

/** Before any message: a short pause, then "typing…" for about as long as its text takes to type (see typingPlan). */
async function typeLikeAPerson(target, text, pace = 'normal') {
  if (typing.hold(target)) return pause(between(1500, 4000));
  const plan = typingPlan(pace, String(text ?? '').length, between);
  await pause(plan.wait);
  await typing.start(target);
  await pause(plan.type);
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
        // Every message comes like one typed by hand: a short pause, then "typing…" for about as long as the text
        // takes to type (see PACES). A reply the user approved in the app goes the same way, only sooner.
        await typeLikeAPerson(target, c.text, c.tag === 'otp' ? 'quick' : c.automatic ? 'normal' : 'prompt');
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
        let typed = '';
        try {
          await withTimeout(media ? wa.sendMessage(target, media, { caption: c.text }) : wa.sendMessage(target, c.text), 60_000, 'sending a reply');
        } finally {
          typed = await typing.stop(target);
        }
        log(`Sent to ${c.toName ?? `+${c.phone}`}${media ? ' (with a picture)' : ''}${typed ? ` (${typed})` : ''}`);
        result = { ok: true, output: note || typed };
      } else if (c.kind === 'contact') {
        // The user saved this number in MAAI: saved in WhatsApp's contacts and, through it, in the phone's own.
        if (!isPhone(c.phone)) throw new Error('That is not a phone number (digits only, 7 to 15).');
        const [first, ...rest] = String(c.toName ?? '').trim().split(/\s+/);
        if (!first) throw new Error('No name was given.');
        await withTimeout(wa.saveOrEditAddressbookContact(c.phone, first, rest.join(' '), true), 60_000, 'saving a contact');
        log(`Saved ${c.toName} in your contacts`);
        result = { ok: true };
      } else if (c.kind === 'media') {
        // MAAI asks for a picture or a PDF by the message's id (only ones it is allowed to read: see server/media.ts).
        result = await sendMedia(String(c.text));
        log(result.output);
      } else if (c.kind === 'stt') {
        // What was said to the assistant in the app, to be written out here (see server/stt.ts).
        result = await hearApp(String(c.text));
        log(result.output);
      } else if (c.kind === 'ultron') {
        // An order can take minutes: it runs beside the rest, so no reply on WhatsApp waits for it.
        void ultronAsk(c.text, 'site', Array.isArray(c.steps) ? c.steps : null).then((out) => maai('POST', `/commands/${c.id}/result`, { ok: out.ok, output: out.output, ...(out.answered ? { answered: true } : {}) })).catch((e) => log(why(e)));
        continue;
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

let checkingHealth = null;
/** Really tries each part (asks WhatsApp and MAAI now) and keeps the verdict for the panel. One check at a time. */
function checkHealth() {
  checkingHealth ??= measureHealth().finally(() => (checkingHealth = null));
  return checkingHealth;
}
async function measureHealth() {
  const started = Date.now();
  const [waState, reached] = await Promise.all([
    panel.wa === 'ready' ? tryGet(() => wa.getState()) : undefined,
    maai('GET', '/status').then(() => ({ ms: Date.now() - started, error: '' }), (error) => ({ ms: 0, error: why(error) })),
  ]);
  let freeGb = null;
  try {
    const disk = fs.statfsSync(HERE);
    freeGb = (disk.bavail * disk.bsize) / 1024 ** 3;
  } catch {
    // An older Node, or a drive that does not say: this line is left out.
  }
  const before = panel.health?.state;
  panel.health = healthReport({
    now: Date.now(), startedAt: panel.startedAt, version: VERSION, latest: panel.latest,
    wa: panel.wa, waState: waState ?? '', maaiMs: reached.ms, maaiError: reached.error, commandsAt: panel.commandsAt,
    queue: queue.length, contactsAt: panel.contactsAt, contacts: panel.contacts,
    voice: voiceReport.state, voiceDetail: voiceReport.detail, budgetPaused: Boolean(panel.budget?.paused),
    freeGb, grokKey: Boolean(XAI_KEY), grok: grokModel,
  });
  // Said in the log once, when it turns bad (not every ten minutes while it lasts).
  if (panel.health.state === 'bad' && before !== 'bad') log(`⚠ Health check: ${panel.health.items.filter((x) => x.state === 'bad').map((x) => `${x.name}: ${x.text}`).join(' · ')}`);
  return panel.health;
}
// By itself too: a little after the start, then every ten minutes.
setTimeout(() => void checkHealth().catch(() => {}), 3 * 60_000).unref();
setInterval(() => void checkHealth().catch(() => {}), 10 * 60_000).unref();

// For the panel: the markets, MAAI's agents and its health, asked every 20 seconds (an older MAAI has no such page).
async function readBoard() {
  try {
    const board = await askMaai('GET', '/board');
    if (board && Array.isArray(board.markets)) Object.assign(panel, { board, boardAt: Date.now() });
  } catch {
    // The panel shows how old its picture is.
  }
}
/**
 * Today's weather for the wall, from open-meteo.com (free, no key; it is sent the coordinates and nothing else).
 * WEATHER=latitude,longitude,name in .env picks the place (Riyadh unless set); WEATHER=off leaves it out. The
 * panel's settings can pick another.
 */
async function readWeather() {
  const WEATHER = settings.weather.split(',').map((x) => x.trim());
  const [lat, lon] = [Number(WEATHER[0]), Number(WEATHER[1])];
  if (WEATHER.length < 2 || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return;
  try {
    const res = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=1`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return;
    const data = await res.json();
    const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null);
    panel.weather = { at: Date.now(), city: (WEATHER[2] || '').slice(0, 30), temp: n(data.current?.temperature_2m), code: n(data.current?.weather_code), wind: n(data.current?.wind_speed_10m), max: n(data.daily?.temperature_2m_max?.[0]), min: n(data.daily?.temperature_2m_min?.[0]) };
  } catch {}
}
setTimeout(() => void readWeather(), 6_000).unref();
setInterval(() => void readWeather(), 30 * 60_000).unref();
setTimeout(() => void readBoard(), 4_000).unref();
setInterval(() => void readBoard(), 20_000).unref();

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
const ultronWord = () => {
  const u = ultron.view();
  return u.state === 'on' && u.mouse ? 'mouse' : u.state;
};
async function listenForCommands() {
  for (;;) {
    try {
      const r = await maai('GET', `/commands?wait=25&device=${encodeURIComponent(DEVICE)}&ultron=${ultronWord()}`);
      panel.commandsAt = Date.now();
      keepBudget(r.budget);
      if (typeof r.latest === 'string') panel.latest = r.latest;
      newestIs(r.latest);
      if (!(r.commands ?? []).some((c) => c.kind === 'reply')) typingTo(r.typing);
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
      if (!(out.commands ?? []).some((c) => c.kind === 'reply')) typingTo(out.typing);
      keepBudget(out.budget);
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
  panel.qr = '';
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
    execFileSync(process.execPath, ['--check', next], { stdio: 'ignore', windowsHide: true });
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
