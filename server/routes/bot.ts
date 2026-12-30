import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { BotInputError, MAX_BATCH, botStatus, finishCommand, keyMatches, noteUltron, receiveContacts, receiveFromBot, receiveLink, seen, takeCommands, waitForCommands } from '../bot.js';
import { receiveFile } from '../media.js';
import { understand } from '../laptop.js';
import { audioFor, heard } from '../stt.js';
import { alertLink } from '../notify.js';
import { fixVoiceNotes } from '../voice-fix.js';
import { takeOrder, voiceFailed } from '../remote.js';
import { state } from '../store.js';
import { beingAnswered } from '../intake.js';
import { budgetStatus } from '../wa-budget.js';
import { board } from '../board.js';
import { noteAway, tellBotAlert } from '../bot-alert.js';
import { bearerGuard } from './bearer.js';
import { wrap } from './http.js';

/**
 * The device bot's own door, /bot/v1, outside /api: the bot has no browser session, so instead of the
 * password it sends its device key as "Authorization: Bearer maai_...". Wrong keys are counted per address
 * and soon refused, and a working key is still held to a request rate a bot needs and no more.
 */
export const deviceApi = Router();

const MAX_REQUESTS = 120;

const { guard: deviceKey, reset: resetBotLimits } = bearerGuard({
  hasKey: () => Boolean(state.bot.keyHash),
  matches: keyMatches,
  label: 'device key',
  maxRequests: MAX_REQUESTS,
  retryAfter: true,
});

/** Forgets the counters (tests only). */
export { resetBotLimits };

const deviceName = (value: unknown) => (typeof value === 'string' ? value.replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 60) : '');

deviceApi.use(deviceKey);
// After a silence the bot says, with its first requests, what kept it away (network, sleep, a restart).
deviceApi.use((req, _res, next) => {
  noteAway(req.get('x-bot-away'));
  next();
});

/** Delivers messages (hourly) and gets any waiting commands back in the same answer. */
deviceApi.post('/sync', async (req, res, next) => {
  try {
    seen(deviceName(req.body?.device));
    // Voice notes the bot wrote out are put right first (English words spelled in Arabic letters, mis-heard words),
    // so the Inbox, the replies and the orders all read the corrected text. A failure leaves them as they came.
    await fixVoiceNotes(req.body).catch((error: Error) => console.error('Voice notes left as they came:', error.message));
    const delivered = receiveFromBot(req.body, Date.now(), (order) => takeOrder(order));
    // The order number goes back to the bot (its voice notes are orders); so do the numbers known to write English,
    // which the bot uses to choose the language a voice note is written out in.
    res.json({ ...delivered, commands: takeCommands(), typing: beingAnswered(), orderPhone: state.bot.orderPhone ?? '', english: state.teamMembers.filter((m) => m.lang === 'en').map((m) => m.phone), latest: latest(), budget: budgetStatus() });
  } catch (error) {
    next(error);
  }
});

/**
 * A voice note from the user's order number, as raw audio (too big for the JSON door): written out and carried
 * out as an order. Anything not from exactly the order number is refused.
 */
deviceApi.post('/voice', express.raw({ type: ['audio/*', 'application/octet-stream'], limit: '4mb' }), (req, res) => {
  seen();
  const id = typeof req.query.id === 'string' ? req.query.id.slice(0, 128) : '';
  const phone = typeof req.query.phone === 'string' ? req.query.phone.replace(/\D/g, '') : '';
  const at = Date.parse(typeof req.query.at === 'string' ? req.query.at : '');
  if (!state.bot.orderPhone || phone !== state.bot.orderPhone) return res.status(403).json({ error: 'Voice orders come only from the order number.' });
  // The bot could not get the recording: logged here, and the user is told on WhatsApp (instead of silence).
  const failed = typeof req.query.failed === 'string' ? req.query.failed.replace(/[^\w-]/g, '').slice(0, 60) : '';
  if (failed) {
    console.log(`Device bot could not pass on a voice order (${failed})`);
    voiceFailed(failed);
    return res.json({ ok: true });
  }
  if (!id || !Buffer.isBuffer(req.body) || !req.body.length) throw new BotInputError('Send the recording with ?id=…&at=…&phone=…');
  takeOrder({ externalId: `bot:${id}`, text: '', at: Number.isFinite(at) ? Math.min(at, Date.now()) : Date.now(), audio: req.body });
  res.json({ ok: true });
});

/** A picture or PDF MAAI asked the bot for (see server/media.ts). Anything it did not ask for is refused. */
deviceApi.post('/media', express.raw({ type: '*/*', limit: '4mb' }), (req, res) => {
  seen();
  const id = typeof req.query.id === 'string' ? req.query.id.slice(0, 128) : '';
  if (!id || !Buffer.isBuffer(req.body) || !req.body.length) throw new BotInputError('Send the file with ?id=…');
  const outcome = receiveFile(id, req.body);
  if (outcome !== 'taken') return res.status(outcome === 'not asked for' ? 404 : 415).json({ error: `MAAI did not take this file: ${outcome}.` });
  res.json({ ok: true });
});

/** The app recording MAAI told the bot about (see server/stt.ts): the sound, once, and the language to write it in. */
deviceApi.get('/stt', (req, res) => {
  seen();
  const got = audioFor(typeof req.query.id === 'string' ? req.query.id.slice(0, 64) : '');
  if (!got) return res.status(404).json({ error: 'MAAI is not waiting for this recording.' });
  res.set('x-maai-lang', got.lang).type('audio/wav').send(got.audio);
});

/** The words of that recording, or why there are none. */
deviceApi.post('/stt', (req, res) => {
  seen();
  const body = (req.body ?? {}) as { id?: unknown; text?: unknown; why?: unknown };
  const taken = heard(typeof body.id === 'string' ? body.id.slice(0, 64) : '', typeof body.text === 'string' ? body.text : '', typeof body.why === 'string' ? body.why.slice(0, 20) : undefined);
  res.status(taken ? 200 : 404).json({ ok: taken });
});

/** The phone's contacts (names and numbers), so the assistant can find someone by name. Replaces the last list. */
deviceApi.post('/contacts', (req, res) => {
  seen();
  res.json({ kept: receiveContacts(req.body) });
});

/** WhatsApp on the device needs linking (the code to show the user), or is linked again. */
deviceApi.post('/link', (req, res) => {
  seen();
  receiveLink(req.body, alertLink);
  res.json({ ok: true });
});

/** Waiting commands. Each command is handed over once. */
// With ?wait=25 the answer is held open (up to 25 s) until a command is ready: replies go out the moment MAAI writes them.
deviceApi.get('/commands', async (req, res) => {
  seen(deviceName(req.query.device));
  noteUltron(req.query.ultron);
  const wait = Math.min(Math.max(Number(req.query.wait) || 0, 0), 25) * 1000;
  // The response (not the request) closing early means the bot hung up.
  const commands = await waitForCommands(wait, (gone) => res.on('close', gone));
  if (!res.headersSent && !res.writableEnded) res.json({ commands, typing: beingAnswered(), latest: latest(), budget: budgetStatus() });
});

/** An order typed at the laptop itself, read by Claude: its steps go back to the bot, which does them there. */
deviceApi.post('/laptop', wrap(async (req, res) => {
  seen();
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!text || text.length > 1000) throw new BotInputError('Send {"text": "the order"}.');
  res.json((await understand(text)) ?? { steps: null, say: '' });
}));

/** What happened with one command: {"ok": true|false, "output": "..."}. */
deviceApi.post('/commands/:id/result', (req, res) => {
  seen();
  const done = finishCommand(req.params.id, req.body);
  if (!done) return res.status(404).json({ error: 'No such command' });
  res.json({ id: done.id, status: done.status });
});

/** The newest bot, as deployed with MAAI, so the bot can update itself (it checks it before using it). */
const SCRIPT = fileURLToPath(new URL('../../device-bot/bot.mjs', import.meta.url));
/** Its version, read once: told to the bot with every answer, so it updates at once instead of at its 15-minute check. */
let newest: string | undefined;
const latest = (): string => {
  try {
    newest ??= /const VERSION = '([^']+)'/.exec(fs.readFileSync(SCRIPT, 'utf8'))?.[1] ?? '';
  } catch {
    newest = '';
  }
  return newest;
};
deviceApi.get('/script', (_req, res) => {
  seen();
  let code: string;
  try {
    code = fs.readFileSync(SCRIPT, 'utf8');
  } catch {
    return res.status(404).json({ error: 'No bot file on the server.' });
  }
  const version = /const VERSION = '([^']+)'/.exec(code)?.[1] ?? '';
  res.json({ version, code });
});

deviceApi.get('/status', (_req, res) => {
  seen();
  const { lastSync, waiting } = botStatus();
  res.json({ ok: true, lastSync, waiting, maxBatch: MAX_BATCH });
});

/** The bot's panel has something to tell the user (its screen changed colour, errors, wrong PINs): to the alert number. */
deviceApi.post('/alert', wrap(async (req, res) => {
  seen();
  const sent = await tellBotAlert(req.body);
  if (sent === 'refused') throw new BotInputError('Send { kind: "pin" | "errors" | "status", … }.');
  res.json({ sent });
}));

/** The alert number, for the one thing the bot must say without MAAI: that MAAI itself stopped answering. */
deviceApi.get('/owner', wrap((_req, res) => {
  seen();
  res.json({ alertPhone: state.teamSettings.alertPhone ?? '' });
}));

/** For the bot's own screen: the markets, the other site and MAAI's health (see board.ts for what is left out). */
deviceApi.get(
  '/board',
  wrap(async (_req, res) => {
    seen();
    res.json(await board());
  }),
);

deviceApi.use((_req, res) => res.status(404).json({ error: 'Not found' }));

deviceApi.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (error instanceof BotInputError) return res.status(400).json({ error: error.message });
  console.error(error);
  res.status(500).json({ error: 'Something went wrong.' });
});
