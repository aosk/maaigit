import { EventEmitter } from 'node:events';
import type { BotCommand, DeviceAction, LaptopStep } from '../shared/types.js';
import { RETENTION } from './retention.js';
import { agentEnabled, audit, id, save, state } from './store.js';
import { alertMessage } from './notify.js';
import { BotInputError, str } from './bot-input.js';
import { botConnected } from './bot-key.js';

/** The commands MAAI queues for the device bot: each is handed over once, and what the bot says came of it is kept. */

/** A command the bot has not picked up in this long is dropped: a reply a day late is worse than none. */
const COMMAND_TTL_MS = 24 * 3_600_000;
/** Saving a contact is as good days later: it waits for the computer to be on. */
const CONTACT_TTL_MS = 14 * 24 * 3_600_000;
/** A sign-in code not picked up in this long has expired anyway. */
const OTP_TTL_MS = 5 * 60_000;

/** An order for Ultron is meant for now: not picked up in this long, it is dropped rather than done later by surprise. */
const ULTRON_TTL_MS = 5 * 60_000;

/** Tells a bot that is waiting for commands that one is ready (see waitForCommands). */
const queuedSignal = new EventEmitter();
queuedSignal.setMaxListeners(20);

/**
 * Commands for the bot, waiting up to `ms` for one to be queued if there are none yet, so a reply MAAI writes
 * reaches the bot the moment it is ready instead of at the bot's next check. `onGone` registers a callback for
 * when the bot hangs up: then nothing is taken, so no command is marked sent without reaching it.
 */
export function waitForCommands(ms: number, onGone: (gone: () => void) => void): Promise<ReturnType<typeof takeCommands>> {
  const ready = takeCommands();
  if (ready.length || ms <= 0) return Promise.resolve(ready);
  return new Promise((resolve) => {
    let done = false;
    const finish = (take: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      queuedSignal.off('queued', onQueued);
      resolve(take ? takeCommands() : []);
    };
    const onQueued = () => finish(true);
    const timer = setTimeout(onQueued, ms);
    queuedSignal.on('queued', onQueued);
    onGone(() => finish(false));
  });
}

export const DEVICE_ACTIONS: readonly DeviceAction[] = ['open_url', 'open_path', 'send_file'];

/**
 * The link or file an action works on, cleaned, or a BotInputError saying what is wrong. Links are web pages
 * only (no file:, javascript: or app links, no passwords in them). A file is a name or a path: the bot itself
 * only opens or sends files inside the folders the user allowed on the device, and never runs a program.
 */
export function deviceTarget(action: DeviceAction, value: unknown): string {
  const target = str(value, 2000).replace(/\p{Cc}/gu, '');
  if (!target) throw new BotInputError(action === 'open_url' ? 'Give the link to open.' : 'Give the file or folder name.');
  if (action === 'open_url') {
    let url: URL;
    try {
      // "example.com/page" is a web page; "file:", "javascript:" and app links keep their scheme, and are refused below.
      url = new URL(/^[a-z][\w+.-]*:(?:\/\/|(?!\d))/i.test(target) ? target : `https://${target}`);
    } catch {
      throw new BotInputError('That is not a web link.');
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new BotInputError('Only web links (https://…) can be opened.');
    if (url.username || url.password) throw new BotInputError('Links with a password in them are not opened.');
    return url.href;
  }
  if (target.length > 300) throw new BotInputError('Keep the file name or path under 300 characters.');
  return target;
}

/** A picture path for a reply: a plain string, no "..", at most 400 characters, a picture extension. The bot checks the rest. */
const validAttachment = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 400 && !/\p{Cc}/u.test(value) && !value.includes('..') && /\.(jpe?g|png|webp)$/i.test(value);

/**
 * The real text of a sign-in code message, by command id: kept in memory only, never in the saved data, and forgotten
 * once the bot has it. The command itself only ever says "رمز دخول".
 */
const secretTexts = new Map<string, string>();
/** Called when the bot says a sign-in code did not go out (see server/justice/send.ts). */
let otpFailed: ((why: string) => void) | undefined;
export function watchOtpFailures(fn: (why: string) => void): void {
  otpFailed = fn;
}
/** Whether the bot is there now: it asks for work at least every half minute while it runs. */
export const botOnline = (now = Date.now()): boolean => botConnected() && now - Date.parse(state.bot.lastSeen ?? '') < 2 * 60_000;

export function queueCommand(command: Pick<BotCommand, 'kind' | 'text' | 'phone' | 'toName' | 'automatic' | 'action' | 'attachment' | 'tag' | 'steps' | 'needsYes'>, now = Date.now(), secretText?: string): BotCommand {
  if (!botConnected()) throw new BotInputError('The device bot is not connected. Make a device key first: Control → WhatsApp & replies → the bot key.');
  if (command.attachment !== undefined && !validAttachment(command.attachment)) throw new BotInputError('The attachment must be a plain picture path (jpg, jpeg, png or webp, no "..").');
  const queued: BotCommand = { id: id(), ...command, status: 'queued', createdAt: new Date(now).toISOString() };
  if (secretText !== undefined) secretTexts.set(queued.id, secretText);
  state.bot.commands.push(queued);
  queuedSignal.emit('queued');
  const finished = state.bot.commands.filter((c) => c.status !== 'queued');
  // Only so many finished commands stay in the history (waiting ones are always kept).
  if (finished.length > RETENTION.botCommands) {
    const drop = new Set(finished.slice(0, finished.length - RETENTION.botCommands));
    state.bot.commands = state.bot.commands.filter((c) => !drop.has(c));
  }
  save();
  return queued;
}

/** What the bot gets: each waiting command, once. A command handed over is never handed over again, so nothing is sent twice. */
type HandedOver = Pick<BotCommand, 'id' | 'kind' | 'phone' | 'toName' | 'text' | 'action' | 'attachment' | 'automatic' | 'tag' | 'steps'>;
export function takeCommands(now = Date.now()): HandedOver[] {
  const out: HandedOver[] = [];
  for (const c of state.bot.commands) {
    if (c.status !== 'queued') continue;
    const secret = secretTexts.get(c.id);
    secretTexts.delete(c.id);
    // A code whose text was lost in a restart, or that came too late, is not sent.
    if (now - Date.parse(c.createdAt) > (c.tag === 'otp' ? OTP_TTL_MS : c.kind === 'ultron' ? ULTRON_TTL_MS : c.kind === 'contact' ? CONTACT_TTL_MS : COMMAND_TTL_MS) || (c.tag === 'otp' && secret === undefined)) {
      c.status = 'expired';
      continue;
    }
    if (c.needsYes) continue;
    // A switch turned off after a command was queued still stops it (sign-in codes are not the messaging agent's).
    if ((c.kind === 'reply' && c.tag !== 'otp' && !agentEnabled('messaging')) || ((c.kind === 'task' || c.kind === 'ultron') && !agentEnabled('device'))) {
      c.status = 'expired';
      continue;
    }
    c.status = 'sent';
    c.sentAt = new Date(now).toISOString();
    out.push({ id: c.id, kind: c.kind, phone: c.phone, toName: c.toName, text: secret ?? c.text, ...(c.action ? { action: c.action } : {}), ...(c.attachment ? { attachment: c.attachment } : {}), ...(c.automatic ? { automatic: true } : {}), ...(c.tag ? { tag: c.tag } : {}), ...(c.steps ? { steps: c.steps } : {}) });
  }
  if (out.length) save();
  return out;
}

export function finishCommand(commandId: string, body: unknown, now = Date.now()): BotCommand | null {
  const c = state.bot.commands.find((x) => x.id === commandId);
  if (!c) return null;
  if (c.status !== 'sent') throw new BotInputError(`This command is ${c.status}, not waiting for a result.`);
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.ok !== 'boolean') throw new BotInputError('Send {"ok": true or false, "output": "..."}.');
  c.status = b.ok ? 'done' : 'failed';
  c.finishedAt = new Date(now).toISOString();
  c.result = str(b.output, 4000) || undefined;
  if (c.kind === 'ultron' && b.ok && b.answered === true) c.answered = true;
  // The bot's words about a sign-in code are kept without any code in them.
  if (c.tag === 'otp') c.result = c.result?.replace(/\d{4,}/g, '…');
  // Why something failed goes to the server log too (the bot's own error words: no message text is in them; what Ultron answered is left out).
  if (!b.ok) console.log(`Device bot could not do ${c.kind}${c.action ? ` ${c.action}` : ''}${c.automatic ? ' (automatic)' : ''}: ${c.kind === 'ultron' ? 'its answer is in the app' : (c.result ?? 'no reason given').slice(0, 200)}`);
  // Whether the person saw "typing…" (or why not): only the bot can tell, and this is where it can be read from afar.
  if (b.ok && c.automatic && c.result?.startsWith('typing')) console.log(`Device bot reply sent; ${c.result.slice(0, 200)}`);
  if (!b.ok && c.tag === 'otp') otpFailed?.(c.result ?? 'no reason given');
  if (!c.automatic) audit(`Device bot ${b.ok ? 'did' : 'could not do'}: ${c.kind === 'reply' ? `the WhatsApp reply to ${c.toName ?? c.phone}` : c.text.slice(0, 80)}`, 'Device bot', b.ok ? 'done' : 'error');
  // Kept in MAAI either way; the user is told when the phone itself did not get it, so they can save it there.
  if (!b.ok && c.kind === 'contact') {
    void alertMessage(`contact:${c.id}`, (lang) => ({
      title: lang === 'ar' ? 'ما انحفظ الرقم في جوالك' : 'Not saved on your phone',
      body: lang === 'ar' ? `${c.toName}: محفوظ في معي فقط. احفظه في جوالك بنفسك.` : `${c.toName} is saved in MAAI only. Save it on your phone yourself.`,
    })).catch((error: Error) => console.error('Could not send the contact alert:', error.message));
  }
  save();
  return c;
}

/** This many sends failing one after another, inside this long, pause the automatic messages for a while. */
const FAILS_IN_A_ROW = 3;
const FAIL_WINDOW_MS = 30 * 60_000;
const PAUSE_MS = 2 * 3_600_000;

/**
 * When WhatsApp stops taking messages from the bot (three sends in a row fail within half an hour), pushing more at
 * it is the wrong thing to do: reminders and automatic replies wait for two hours, or until a send goes through.
 * A number that is simply not on WhatsApp does not count. Returns when the pause ends, or null when there is none.
 */
export function sendingPausedUntil(now = Date.now()): number | null {
  const last = state.bot.commands
    .filter((c) => c.kind === 'reply' && c.finishedAt && (c.status === 'done' || c.status === 'failed') && !/not on WhatsApp/i.test(c.result ?? ''))
    .sort((a, b) => (a.finishedAt ?? '').localeCompare(b.finishedAt ?? ''))
    .slice(-FAILS_IN_A_ROW);
  if (last.length < FAILS_IN_A_ROW || last.some((c) => c.status !== 'failed')) return null;
  const first = Date.parse(last[0].finishedAt!);
  const latest = Date.parse(last[last.length - 1].finishedAt!);
  if (latest - first > FAIL_WINDOW_MS) return null;
  return now < latest + PAUSE_MS ? latest + PAUSE_MS : null;
}

/** Why an order to the laptop cannot be taken now, or throws nothing. Checked before Claude is asked, and again after. */
export function laptopReady(text: unknown, now = Date.now()): string {
  const order = typeof text === 'string' ? text.trim() : '';
  if (!order || order.length > 1000) throw new BotInputError('Write the order in 1 to 1000 characters.');
  if (!agentEnabled('device')) throw new BotInputError('The device agent is paused.');
  if (!botOnline(now)) throw new BotInputError('The laptop bot is not connected right now.');
  if (state.bot.commands.some((c) => c.kind === 'ultron' && !c.needsYes && (c.status === 'queued' || c.status === 'sent') && now - Date.parse(c.createdAt) < ULTRON_TTL_MS)) throw new BotInputError('The laptop is still on the last order.');
  return order;
}

/**
 * An order for the laptop, in the user's own words, with the steps MAAI understood. Called by server/laptop.ts and by
 * nothing else. An answer alone (a question, or that it cannot be done) is kept beside the orders, with nothing sent.
 */
export function queueLaptop(order: string, understood: { steps: LaptopStep[]; say: string } | null, now = Date.now()): BotCommand {
  if (!understood) return queueCommand({ kind: 'ultron', text: order }, now);
  // A new order takes the place of one still waiting for a yes.
  for (const c of state.bot.commands) if (c.needsYes && c.status === 'queued') c.status = 'expired';
  if (understood.steps.length) return queueCommand({ kind: 'ultron', text: order, steps: understood.steps, ...(understood.steps.some((x) => x.do === 'close') ? { needsYes: true } : {}) }, now);
  const at = new Date(now).toISOString();
  const answer: BotCommand = { id: id(), kind: 'ultron', text: order, status: 'done', answered: true, createdAt: at, finishedAt: at, result: understood.say };
  state.bot.commands.push(answer);
  save();
  return answer;
}

/** The user's yes (or no) to an order that closes something. */
export function answerLaptop(commandId: unknown, yes: boolean, now = Date.now()): void {
  const c = state.bot.commands.find((x) => x.id === commandId && x.needsYes && x.status === 'queued');
  if (!c || now - Date.parse(c.createdAt) > ULTRON_TTL_MS) throw new BotInputError('That order is no longer waiting. Write it again.');
  if (yes) {
    delete c.needsYes;
    c.createdAt = new Date(now).toISOString();
    queuedSignal.emit('queued');
  } else c.status = 'expired';
  save();
}

/** The device bot's recent task results, newest first, for the assistant. */
export function recentResults(now = Date.now(), within = 24 * 3_600_000): BotCommand[] {
  return state.bot.commands
    .filter((c) => c.kind === 'task' && c.finishedAt && now - Date.parse(c.finishedAt) < within)
    .sort((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? ''))
    .slice(0, 5);
}
