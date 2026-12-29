import path from 'node:path';
import fs from 'node:fs';
import https from 'node:https';
import { randomBytes } from 'node:crypto';
import express from 'express';
import qrcode from 'qrcode-terminal';
import { config } from './config.js';
import { pinGuard, phoneSetup } from './phone.js';
import { startScheduler } from './notify.js';
import { startHealthWatch } from './health.js';
import { startPlatformWatch } from './platforms.js';
import { startTeamReminders } from './team-reminders.js';
import { registerTeamReplies } from './team-replies.js';
import { feedRoutes } from './feed.js';
import { startGoogleWrite } from './gwrite.js';
import { startBackgroundSync, syncAll } from './sync.js';
import { startLiveCalendar } from './livecal.js';
import { startNews } from './news/index.js';
import { warmNews } from './ai/news.js';
import { briefing } from './ai/briefing.js';
import { createApp, createInnerApp, createOnlineSite } from './site.js';
import { localHostOnly, sameOriginOnly } from './security.js';
import { writePrivate } from './secure-fs.js';
import { flushSave } from './store.js';
import { dataIsPersistent } from './storage.js';
import { devDeny, devOrigins } from './devserver.js';
import { answerLeftoverMessages } from './bot.js';
import { startTrading } from './trading/engine.js';
import { startRenderWatch } from './render-usage.js';
import { startBotAwayWatch } from './bot-alert.js';
import { startKeyWatch } from './keys.js';
import { startPlatformProbe } from './justice/ask.js';
import { startCourier } from './courier.js';
import { answering } from './ai/chat.js';
import { flushTrading } from './trading/store.js';

// Render stops the server on every deploy: an answer being written is given a moment to finish (Render waits
// 30 seconds before it kills the process), then what is still waiting to be saved is written.
const DRAIN_MS = 20_000;
let stopping = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    const stop = () => {
      flushSave();
      flushTrading();
      process.exit(0);
    };
    if (!answering.size) return stop();
    const deadline = Date.now() + DRAIN_MS;
    const wait = setInterval(() => {
      if (!answering.size || Date.now() >= deadline) {
        clearInterval(wait);
        stop();
      }
    }, 250);
  });
}

// A failed background job (a push, a sync) must not take the whole server down.
process.on('unhandledRejection', (reason) => console.error('Unhandled rejection:', reason));

const phoneMode = process.argv.includes('--phone') || process.env.MAAI_PHONE === '1';

const app = createInnerApp();

if (config.production) {
  const dist = path.resolve('dist');
  if (!fs.existsSync(path.join(dist, 'index.html'))) {
    console.error('\n  The app has not been built. Use "npm start", or run "npm run build" before "npm run serve".\n');
    process.exit(1);
  }
  // The page and the service worker are always re-checked, so a new version reaches the phone on the next open.
  const fresh = (res: express.Response) => res.setHeader('Cache-Control', 'no-cache');
  app.use(express.static(dist, { setHeaders: (res, file) => (/(index\.html|sw\.js)$/.test(file) ? fresh(res) : undefined) }));
  app.get('*', (_req, res) => {
    fresh(res);
    res.sendFile(path.join(dist, 'index.html'));
  });
} else {
  app.use(feedRoutes);
  // One process, one port: Vite serves the app with hot reload, Express serves /api.
  // Live reload is off in phone mode: the phone can't reach Vite's reload socket over HTTPS.
  const { createServer } = await import('vite');
  // No cross-origin answers, and never the data folder (store, push key, feed token) or dotfiles: Vite serves the
  // whole project root, and any page on another localhost port could otherwise read them.
  const vite = await createServer({ server: { middlewareMode: true, hmr: !phoneMode, cors: { origin: devOrigins(config.port) }, fs: { deny: devDeny(config.dataDir) } }, appType: 'spa' });
  app.use(vite.middlewares);
}

// The briefing notification is written from freshly read calendars, Asana and mail.
startHealthWatch();
startPlatformWatch();
// The user's teams: reminders to them, and their answers read.
registerTeamReplies();
startTeamReminders();
// Messages that were waiting to be answered when the server last stopped (a deploy, a restart) are answered now, once.
setTimeout(() => {
  const n = answerLeftoverMessages();
  if (n) console.log(`Answering ${n} WhatsApp message(s) that were still waiting before the restart.`);
}, 20_000).unref();
startScheduler(async (lang) => {
  await syncAll();
  return (await briefing(lang)).text;
});
startGoogleWrite();
startBackgroundSync();
startLiveCalendar();
startNews(warmNews);
startTrading();
startRenderWatch();
startKeyWatch();
startBotAwayWatch();
startPlatformProbe();
// Delivery couriers are answered with fixed texts (after the team follow-ups, which take their own members first).
startCourier();

const ai = process.env.ANTHROPIC_API_KEY ? 'Claude connected' : 'demo mode (no ANTHROPIC_API_KEY in .env)';

if (config.production) {
  // Online: reachable by anyone, so everything behind the password.
  if (config.password.length < 8) {
    console.error('\n  MAAI_PASSWORD must be set to at least 8 characters before MAAI can run online.');
    console.error('  On Render: your service → Environment → Add Environment Variable → MAAI_PASSWORD.\n');
    process.exit(1);
  }
  if (!dataIsPersistent(config.dataDir)) {
    console.error(`\n  WARNING: MAAI's data folder (${config.dataDir}) is not on a persistent disk. Everything it saves (reminders, chats, Face ID, sign-in sessions) will be erased at the next update.\n  On Render: your service → Disks → Add Disk (mount path /var/data), then set MAAI_DATA_DIR=/var/data.\n`);
  }
  const secretFile = path.join(config.dataDir, 'session-secret');
  if (!fs.existsSync(secretFile)) {
    writePrivate(secretFile, randomBytes(32).toString('hex'));
  }
  const site = createOnlineSite(app, { password: config.password, secret: fs.readFileSync(secretFile, 'utf8').trim() });
  site.listen(config.port, '0.0.0.0', () => console.log(`MAAI is online on port ${config.port} [${ai}]`));
} else {
  // The computer itself: no sign-in, and only reachable from this computer, by its own name, and (for anything that
  // changes something) only from MAAI's own page, never from another website open in the browser.
  const local = express();
  local.use(localHostOnly(config.port));
  local.use('/api', sameOriginOnly);
  local.use(app);
  local.listen(config.port, '127.0.0.1', () => {
    console.log(`\n  MAAI is running: http://localhost:${config.port}   [${ai}]`);
    console.log(`  Control centre:  http://localhost:${config.port}/#/settings\n`);
  });
}

if (phoneMode && !config.production) {
  const { pin, key, cert, ips } = await phoneSetup();
  const phone = createApp();
  phone.use(express.json({ limit: '1mb' }));
  // The public certificate, so the phone can trust it; it holds no secret.
  phone.get('/maai-cert.crt', (_req, res) => {
    res.attachment('MAAI.crt').setHeader('Content-Type', 'application/x-x509-ca-cert');
    res.send(Buffer.from(cert));
  });
  phone.use('/api', pinGuard());
  phone.use(app);
  https.createServer({ key, cert }, phone).listen(config.phonePort, '0.0.0.0', () => {
    if (ips.length === 0) {
      console.log('  Phone access: no Wi-Fi or network connection found on this computer.\n');
      return;
    }
    const url = `https://${ips[0]}:${config.phonePort}`;
    console.log('  ── Open MAAI on your phone ──────────────────────────────');
    console.log('  1. Connect the phone to the same Wi-Fi as this computer.');
    console.log('  2. Scan this code with the phone camera, or type the address:\n');
    qrcode.generate(url, { small: true }, (code) => console.log(code.replace(/^/gm, '     ')));
    console.log(`     ${url}`);
    for (const other of ips.slice(1)) console.log(`     (or https://${other}:${config.phonePort})`);
    console.log('\n  3. The phone warns the connection is not private: that is expected');
    console.log('     for a home server. Tap "Show Details" then "visit this website".');
    console.log(`  4. Enter this PIN:  ${pin}\n`);
  });
}
