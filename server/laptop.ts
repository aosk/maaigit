import { LAPTOP_DOES, type BotCommand, type LaptopStep } from '../shared/bot.js';
import { classify, client, textOf } from './ai/claude.js';
import { cleanText, neutralize } from './ai/untrusted.js';
import { BotInputError, deviceTarget, laptopReady, queueLaptop } from './bot.js';
import { ZONE } from './zone.js';
import { state } from './store.js';

/**
 * Orders to the user's laptop, in any words. Claude reads the order and picks steps from a fixed list; code checks each
 * one, and the bot on the laptop checks and does them. Claude is given the user's order and their earlier orders, and
 * nothing else: no email, no message and no page ever reaches it, so nothing written by someone else can move the laptop.
 */

/** The programs an order can open or close, by the names the bot knows. */
const LAPTOP_APPS = ['notepad', 'calculator', 'paint', 'files', 'settings', 'word', 'excel', 'powerpoint', 'outlook', 'teams'] as const;
const NEVER_CLOSED = ['files', 'settings'];
const MEDIA_KEYS = ['play_pause', 'next', 'previous', 'volume_up', 'volume_down', 'mute'] as const;
const MAX_STEPS = 4;
const moment = (at: number) => new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
/** Earlier orders shown to Claude, for "the same as yesterday". */
const REMEMBERED = 8;
const REMEMBER_MS = 7 * 24 * 3_600_000;

const SCHEMA = {
  type: 'object',
  properties: {
    steps: {
      type: 'array',
      items: { type: 'object', properties: { do: { type: 'string', enum: [...LAPTOP_DOES] }, value: { type: 'string' } }, required: ['do', 'value'], additionalProperties: false },
    },
    say: { type: 'string', description: 'Only when steps is empty: one short sentence to the user. Otherwise empty.' },
  },
  required: ['steps', 'say'],
  additionalProperties: false,
};

const LAPTOP_SYSTEM = `You turn one order from the owner of a Windows laptop into steps the laptop can do. The order is in Saudi Arabic, English, or both mixed, often with typos or voice-typing mistakes: read it for what they mean.

Steps, in the order they should happen (1 to ${MAX_STEPS}), each {do, value}:
- play: they want to hear or watch something now. value: what to play, in the script it is best known by (a singer or song in their own language). "شغل محمد عبده", "ودي أسمع شي هادي", "play some jazz".
- youtube: they want YouTube open or its results, not something playing. value: the search, or "" for YouTube itself.
- search: look something up on the web. value: the search words, without "search for".
- site: open a website. value: its https address. Only an address they wrote or a well-known site whose address you are sure of (najiz.sa, absher.sa, mail.google.com, x.com...). Not sure: use search.
- app: open a program. value: one of ${LAPTOP_APPS.join(', ')}.
- close: close a program. value: one of the same names except ${NEVER_CLOSED.join(', ')}. The owner is asked to confirm it.
- media: a key for what is playing. value: one of ${MEDIA_KEYS.join(', ')}. "وقف الأغنية" and "كمّل" are play_pause. For "much louder" repeat it.
- file: open one of their own documents, pictures or videos. value: the file's or folder's name as they said it.
- freeze: lock the monitoring screen («جمّد الشاشة»). value: "".
- ultron: only when they name Ultron (الترون) themselves. value: what they want from it.

Rules:
- Do exactly what was asked, nothing extra. Opening YouTube and then playing a singer is one step: play.
- "نفس اللي أمس", "مرة ثانية", "the same again" refer to the earlier orders you are given; use their steps. Earlier orders are finished: never repeat one that was not asked for.
- An order you cannot do with these steps (typing or clicking inside a program, sending a message or an email, deleting, buying, shutting down, a question that is not about the laptop): steps [], and say in one short sentence that you cannot do that from here yet. Never pretend, and never do a part that would mislead.
- An order that could mean two different things: steps [], and say asks one short question. If one meaning is clearly likelier, do it without asking.
- say is in the language of the order (Saudi dialect for Arabic), and "" when there are steps.
Answer with the JSON only.`;

/** The steps Claude gave, each checked against what the laptop can do; null when any of them is not one. */
export function checkSteps(raw: unknown): LaptopStep[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_STEPS) return null;
  const steps: LaptopStep[] = [];
  for (const item of raw as { do?: unknown; value?: unknown }[]) {
    const does = LAPTOP_DOES.find((d) => d === item?.do);
    if (!does || typeof item.value !== 'string') return null;
    let value = cleanText(item.value, does === 'site' ? 2000 : 200);
    if ((does === 'play' || does === 'search' || does === 'file' || does === 'ultron') && !value) return null;
    if (does === 'app' && !LAPTOP_APPS.some((a) => a === value)) return null;
    if (does === 'close' && (!LAPTOP_APPS.some((a) => a === value) || NEVER_CLOSED.includes(value))) return null;
    if (does === 'media' && !MEDIA_KEYS.some((k) => k === value)) return null;
    if (does === 'freeze') value = '';
    if (does === 'site') {
      try {
        value = deviceTarget('open_url', value);
      } catch {
        return null;
      }
    }
    steps.push({ do: does, value });
  }
  return steps;
}

/** The user's earlier orders and what they became, oldest first. */
function earlier(now: number): string {
  const orders = state.bot.commands.filter((c) => c.kind === 'ultron' && c.steps?.length && c.status === 'done' && now - Date.parse(c.createdAt) < REMEMBER_MS).slice(-REMEMBERED);
  return orders.map((c) => `- ${moment(Date.parse(c.createdAt))}: ${neutralize(cleanText(c.text, 200))} => ${JSON.stringify(c.steps)}`).join('\n');
}

/** What an order means, or null when Claude cannot say (no key, a failure, an answer that does not check out). */
export async function understand(order: string, now = Date.now()): Promise<{ steps: LaptopStep[]; say: string } | null> {
  if (!client) return null;
  try {
    const before = earlier(now);
    const response = await classify({
      purpose: 'laptop',
      system: LAPTOP_SYSTEM,
      effort: 'low',
      maxTokens: 500,
      format: SCHEMA,
      messages: [{ role: 'user', content: `Now: ${moment(now)}\n${before ? `Earlier orders:\n${before}\n` : ''}<order>\n${neutralize(cleanText(order, 1000))}\n</order>` }],
    });
    const parsed = JSON.parse(textOf(response.content)) as { steps?: unknown; say?: unknown };
    const steps = checkSteps(parsed.steps);
    const say = cleanText(parsed.say, 300);
    return steps && (steps.length || say) ? { steps, say } : null;
  } catch (error) {
    console.error('Laptop order not understood by Claude:', (error as Error).message);
    return null;
  }
}

let reading = false;
/** One order from the signed-in app, read and handed to the laptop. Throws, in words, when it cannot be taken. */
export async function orderLaptop(text: unknown): Promise<BotCommand> {
  const order = laptopReady(text);
  if (reading) throw new BotInputError('The laptop is still on the last order.');
  reading = true;
  try {
    const understood = await understand(order);
    // Looked at again: the bot may have gone, or been paused, while Claude was reading.
    laptopReady(order);
    return queueLaptop(order, understood);
  } finally {
    reading = false;
  }
}

/** Waits a while for what came of an order, for the chat to tell. */
export async function laptopOutcome(command: BotCommand, ms = 25_000): Promise<BotCommand> {
  for (const until = Date.now() + ms; Date.now() < until && !command.needsYes && (command.status === 'queued' || command.status === 'sent'); ) await new Promise((r) => setTimeout(r, 300));
  return command;
}
