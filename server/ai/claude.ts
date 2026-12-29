import Anthropic from '@anthropic-ai/sdk';
import { failed, ok } from '../signals.js';
import type { ChatEvent, UsagePurpose } from '../../shared/types.js';
import { audit } from '../store.js';
import { readingPaused, recordUsage } from '../usage.js';
import { grokAnswer, grokConfigured } from './grok.js';
import { noteRateLimits } from '../anthropic-limits.js';

/** The one place MAAI talks to the Claude API. */

export type MessageParam = Anthropic.Beta.Messages.BetaMessageParam;
export type Tool = Anthropic.Beta.Messages.BetaTool;
/** A tool Anthropic runs itself (web search, reading a page): declared like the others, with no code of ours behind it. */
export type ServerTool = Anthropic.Beta.Messages.BetaWebSearchTool20260209 | Anthropic.Beta.Messages.BetaWebFetchTool20260209;
export type ToolUse = Anthropic.Beta.Messages.BetaToolUseBlock;
export type ToolResult = Anthropic.Beta.Messages.BetaToolResultBlockParam;
type Message = Anthropic.Beta.Messages.BetaMessage;
export type OnEvent = (event: ChatEvent) => void;

export const MODEL = 'claude-opus-5-5';
/**
 * The cheaper model for the agents that only read the web and report what they found (trading news, calendar,
 * shareholders, fundamentals, the Shariah check): about a fortieth of the price per token. Everything that decides or
 * answers the user stays on MODEL. Chosen by the user on 2026-12-02 to keep the monthly cost down.
 */
export const READER_MODEL = 'claude-haiku-5-5';
/**
 * The middle model for WhatsApp: the automatic replies in the user's voice and the inbox digest. Half MODEL's price per
 * token and plenty for short replies. Chosen by the user on 2026-12-20. It is sent the prompt cache only (not the
 * server-side fallback), and when it cannot take a request MODEL answers that one instead.
 */
export const REPLY_MODEL = 'claude-sonnet-5-5';
type Cheaper = typeof READER_MODEL | typeof REPLY_MODEL;
/**
 * The cheaper models asked before MODEL, in order. A platform visitor's question carries the platform's whole text
 * (about 125,000 tokens), and the answer is found in it: READER_MODEL does that at about a quarter of REPLY_MODEL's
 * cost, which answers only when it cannot (2026-12-24).
 */
const cheaperFirst = (req: Request): Cheaper[] => (req.purpose === 'justice-ask' ? [READER_MODEL, REPLY_MODEL] : req.purpose === 'whatsapp' ? [REPLY_MODEL] : []);

/** Present only when an API key is set; otherwise MAAI runs in demo mode. */
// Every answer from Anthropic carries the key's current rate limits in its headers; keep the latest for the admin portal.
const watching: typeof fetch = async (input, init) => {
  const response = await fetch(input, init);
  noteRateLimits(response.headers);
  return response;
};
export const client = process.env.ANTHROPIC_API_KEY ? new Anthropic({ fetch: watching }) : null;

interface Request {
  /** What the request is for, so the admin portal can split token use by feature. */
  purpose: UsagePurpose;
  system: string;
  messages: MessageParam[];
  tools?: (Tool | ServerTool)[];
  effort: 'low' | 'medium';
  maxTokens: number;
  /** A JSON schema the reply must follow. */
  format?: Record<string, unknown>;
  /** A reading agent's request: answered by READER_MODEL (see above), by MODEL only when that cannot. */
  reader?: boolean;
  /** False: never handed to the stand-in (Grok) when Claude is not working. A real-money trading decision, say. */
  standIn?: boolean;
}

/** A reading agent asked past the day's ceiling: not an error to report, it simply waits for tomorrow. */
export class ReadingPaused extends Error {
  constructor() {
    super("Today's Claude ceiling is reached: reading waits for tomorrow.");
  }
}

/** Claude's own explanation from an API error, e.g. "Your credit balance is too low…". */
export function apiErrorMessage(error: unknown): string {
  const body = (error as { error?: { error?: { message?: unknown } } }).error;
  const message = body?.error?.message;
  return typeof message === 'string' ? message : error instanceof Error ? error.message : String(error);
}

export const textOf = (content: Anthropic.Beta.Messages.BetaContentBlock[]) =>
  content
    .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('\n')
    .trim();

/**
 * A request turned down for the account, not for what it asked: no credit left, a billing problem. The API answers
 * these with the same 400 as a badly formed request, but no other model or tool would fare better.
 */
const accountProblem = (error: unknown) => /credit balance|billing|purchase credits/i.test(apiErrorMessage(error));
/** An error of one of these kinds that is about the request, not the account. */
const refused = (error: unknown, ...kinds: (abstract new (...args: never[]) => Error)[]) => kinds.some((kind) => error instanceof kind) && !accountProblem(error);
/** The request itself was turned down (not the account): badly formed for this model, or for the tools it carries. */
const badlyFormed = (error: unknown) => refused(error, Anthropic.BadRequestError);
/** The model is unknown or the request does not suit it: another model may still answer. */
const turnedDown = (error: unknown) => refused(error, Anthropic.NotFoundError, Anthropic.BadRequestError);
/** Tells the health check that Claude failed, with the status it answered. */
const reportFailure = (error: unknown) => failed('claude', `${error instanceof Anthropic.APIError ? `${error.status ?? 'network'}: ` : ''}${apiErrorMessage(error)}`);

/** The web tools as the reader takes them: the current ones, or (when it turned those down) the plain earlier ones. */
let readerTools: 'current' | 'basic' = 'current';
/** The reader refused requests outright: MODEL answers in its place until this time. */
let readerBackAt = 0;
const BASIC_TOOL: Record<string, string> = { web_search_20260209: 'web_search_20250305', web_fetch_20260209: 'web_fetch_20250910' };

function toolsFor(req: Request, model: string) {
  if (model !== READER_MODEL || readerTools === 'current' || !req.tools) return req.tools;
  return req.tools.map((t) => ('type' in t && t.type && BASIC_TOOL[t.type] ? ({ ...t, type: BASIC_TOOL[t.type] } as unknown as ServerTool) : t));
}

function params(req: Request, model: string) {
  return {
    model,
    max_tokens: req.maxTokens,
    system: req.system,
    messages: req.messages,
    tools: toolsFor(req, model),
    output_config: { effort: req.effort, ...(req.format ? { format: { type: 'json_schema' as const, schema: req.format } } : {}) },
  };
}

const EXTRAS = {
  // If a safety check declines a request, the API retries it on a suitable model.
  betas: ['server-side-fallback-2026-07-01', 'thinking-binding-controls-2026-08-01'],
  fallbacks: 'default' as const,
  cache_control: { type: 'ephemeral' as const },
};

// If an account turns the optional extras down with a 400, MAAI carries on
// without them for a while rather than failing every request, then offers them
// again — so one malformed 400 does not strip the prompt cache and the
// server-side fallback from every later request for good.
export const EXTRAS_OFF_MS = 30 * 60_000;
let extrasOffUntil = 0;

/** One request whose outcome the health check hears about, either way. */
async function tracked(ask: () => Promise<Message>): Promise<Message> {
  const started = Date.now();
  try {
    const response = await ask();
    ok('claude', Date.now() - started);
    return response;
  } catch (error) {
    reportFailure(error);
    throw error;
  }
}

/** A request on MODEL, which alone takes the extras. */
async function onMain(req: Request, send: (extras: Partial<typeof EXTRAS>) => Promise<Message> = (extras) => api().create({ ...params(req, MODEL), ...extras })): Promise<Message> {
  const response = await tracked(async () => {
    const extrasOn = Date.now() >= extrasOffUntil;
    try {
      return await send(extrasOn ? EXTRAS : {});
    } catch (error) {
      const message = apiErrorMessage(error);
      if (!(error instanceof Anthropic.BadRequestError) || !extrasOn || !/fallback|beta|cache_control/i.test(message)) throw error;
      console.warn(`Claude refused an optional feature (${message}); continuing without it for ${EXTRAS_OFF_MS / 60_000} minutes.`);
      extrasOffUntil = Date.now() + EXTRAS_OFF_MS;
      return await send({});
    }
  });
  recordUsage(req.purpose, response.usage, new Date(), response.model);
  return response;
}

/** One try on a cheaper model, counted. Those take no server-side fallback, so only the prompt cache is asked for. */
async function onCheaper(req: Request, model: Cheaper): Promise<Message> {
  const response = await api().create({ ...params(req, model), cache_control: EXTRAS.cache_control });
  recordUsage(req.purpose, response.usage, new Date(), response.model);
  return response;
}

/** One try on READER_MODEL, counted: what every path that asks the reader sends. */
const onReader = (req: Request) => onCheaper(req, READER_MODEL);

/**
 * A reading agent's request on the cheaper model. If it turns the request down as badly formed, the plain web tools
 * are tried once; if it still does, or it declines to answer, null is returned and MODEL answers instead (and for the
 * next six hours, so a model that cannot do this work is not asked, and paid, twice every round).
 */
async function readerAnswer(req: Request): Promise<Message | null> {
  if (Date.now() < readerBackAt) return null;
  try {
    let response: Message;
    try {
      response = await onReader(req);
    } catch (error) {
      if (!badlyFormed(error) || readerTools === 'basic' || !req.tools?.length) throw error;
      console.warn(`Claude reader: the current web tools were turned down (${apiErrorMessage(error)}); using the plain ones.`);
      readerTools = 'basic';
      response = await onReader(req);
    }
    if (response.stop_reason !== 'refusal') return response;
    console.warn(`Claude reader: declined a ${req.purpose} request; the main model answers this one.`);
    return null;
  } catch (error) {
    // Anything but a badly formed request (no credit, rate limit, network) would fail on the main model too.
    if (!badlyFormed(error)) {
      reportFailure(error);
      throw error;
    }
    console.warn(`Claude reader: cannot take ${req.purpose} requests (${apiErrorMessage(error)}); the main model answers for six hours.`);
    readerBackAt = Date.now() + 6 * 3_600_000;
    return null;
  }
}

function api() {
  if (!client) throw new Error('No API key');
  return client.beta.messages;
}

// ---------- The stand-in: Grok answers while Claude is not working ----------

/** Claude is taken as not working until this time: requests go straight to the stand-in, then Claude is tried again. */
let claudeBackAt = 0;
let claudeDownWhy = '';
let standInModel = '';

/**
 * Why Claude did not answer, and for how long to stop asking it. Any error hands the request to the stand-in (the
 * user's rule, 2026-12-09). When the fault is Claude's own (no credit, a refused key, a rate limit that outlasted
 * the retries, an outage, no connection), it is also left alone for a while. Any other error (a request it turned
 * down, say) is handed over this once, and Claude is asked again next time. Null only for MAAI's own daily ceiling,
 * which is not an error.
 */
function notWorking(error: unknown): { why: string; forMs: number } | null {
  if (error instanceof ReadingPaused) return null;
  if (accountProblem(error)) return { why: 'no credit', forMs: 30 * 60_000 };
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) return { why: 'the key was refused', forMs: 30 * 60_000 };
  if (error instanceof Anthropic.RateLimitError) return { why: 'rate limited', forMs: 5 * 60_000 };
  if (error instanceof Anthropic.InternalServerError) return { why: `Anthropic error ${error.status}`, forMs: 5 * 60_000 };
  if (error instanceof Anthropic.APIConnectionError) return { why: 'could not be reached', forMs: 5 * 60_000 };
  return { why: `error: ${apiErrorMessage(error).replace(/\s+/g, ' ').slice(0, 80)}`, forMs: 0 };
}

/**
 * Whether Grok may answer this request in Claude's place. Not the reading agents: their whole job is searching the
 * web with Anthropic's tools, which Grok does not have here, and a news list written from memory is worse than none.
 */
const standInAllowed = (req: Request) => grokConfigured() && req.standIn !== false && !req.reader;

async function standIn(req: Request, why: string, onEvent?: OnEvent): Promise<Message> {
  const response = await grokAnswer({ system: req.system, messages: req.messages, tools: req.tools, format: req.format });
  recordUsage(req.purpose, response.usage, new Date(), response.model);
  standInModel = response.model;
  console.log(`Claude is not working (${why}); Grok (${response.model}) answered ${req.purpose}.`);
  // The answer arrives whole: shown at once, where Claude's would have been written out as it came.
  const text = textOf(response.content);
  if (onEvent && text) onEvent({ type: 'text', text });
  return response;
}

/**
 * Claude's answer, or the stand-in's when Claude is not working and the request may go to it. While Claude is down,
 * requests skip it (no waiting for a failure each time) and it is tried again after a few minutes.
 */
async function answered(req: Request, ask: () => Promise<Message>, onEvent?: OnEvent, untouched: () => boolean = () => true): Promise<Message> {
  const allowed = standInAllowed(req);
  if (allowed && Date.now() < claudeBackAt) {
    try {
      return await standIn(req, claudeDownWhy, onEvent);
    } catch (error) {
      console.warn(`The stand-in failed too (${(error as Error).message}); trying Claude.`);
    }
  }
  try {
    const response = await ask();
    if (claudeBackAt) {
      console.log('Claude is working again.');
      audit('Claude is working again: it answers in place of Grok', 'MAAI', 'done');
      claudeBackAt = 0;
      claudeDownWhy = '';
    }
    return response;
  } catch (error) {
    const down = notWorking(error);
    // An answer Claude had already begun to write out is not started over by another model: the user would see both.
    if (!down || !allowed || !untouched()) throw error;
    if (down.forMs > 0) {
      if (!claudeBackAt || claudeDownWhy !== down.why) audit(`Claude is not working (${down.why}): Grok answers in its place until it is back`, 'MAAI', 'done');
      claudeBackAt = Date.now() + down.forMs;
      claudeDownWhy = down.why;
    }
    try {
      return await standIn(req, down.why, onEvent);
    } catch (second) {
      console.warn(`The stand-in failed too (${(second as Error).message}).`);
      throw error; // Claude's own error is the one worth reporting
    }
  }
}

/** For the admin page and Settings: whether a stand-in is set up, and whether it is answering now (and why). */
export function standInStatus(now = Date.now()): { configured: boolean; active: boolean; why?: string; model?: string } {
  const active = grokConfigured() && now < claudeBackAt;
  return { configured: grokConfigured(), active, ...(active ? { why: claudeDownWhy, model: standInModel } : {}) };
}

/** One request, answered in full. */
export async function create(req: Request): Promise<Message> {
  if (readingPaused(req.purpose)) throw new ReadingPaused();
  if (req.reader) {
    const started = Date.now();
    const answer = await readerAnswer(req);
    if (answer) {
      ok('claude', Date.now() - started);
      return answer;
    }
  }
  return answered(req, () => climb(req, cheaperFirst(req)));
}

/**
 * The answer of the first of `models` that gives one, and MODEL's when none does. A model that turns the request down
 * is passed over for this request only; any other failure (no credit, a refused key) would meet every model, so it
 * ends the climb. READER_MODEL is passed over too when it declines or gives no text. Apart from the reading agents:
 * neither the day's ceiling nor their six-hour pause applies here.
 */
async function climb(req: Request, models: Cheaper[]): Promise<Message> {
  for (const model of models) {
    try {
      const response = await tracked(() => onCheaper(req, model));
      if (model !== READER_MODEL || (response.stop_reason !== 'refusal' && textOf(response.content))) return response;
      console.warn(`Claude ${model}: no answer to a ${req.purpose} request; the next model answers it.`);
    } catch (error) {
      if (!turnedDown(error)) throw error;
      console.warn(`Claude ${model}: cannot take a ${req.purpose} request (${apiErrorMessage(error)}); the next model answers it.`);
    }
  }
  return onMain(req);
}

/**
 * The same request on READER_MODEL alone, for a side-by-side test: no stand-in, no fallback to MODEL, no retry with
 * other tools. Past the day's ceiling it waits for tomorrow like the reading agents. Its answer is compared, never used.
 */
export async function shadowCreate(req: Request): Promise<Message> {
  if (readingPaused(req.purpose)) throw new ReadingPaused();
  return onReader(req);
}

/**
 * A quick classification on the cheap model (READER_MODEL): no stand-in, no fall-back to the main model, so it never
 * turns into a main-model request behind the caller's back. Any failure throws, for the caller to treat as "no answer".
 * Used by the chat's tool router (see route.ts). Carries no tools of its own.
 */
export function classify(req: Request): Promise<Message> {
  return onReader(req);
}

/** For the tests: the reader starts over (current web tools, not set aside). */
export function resetReader(): void {
  readerTools = 'current';
  readerBackAt = 0;
  claudeBackAt = 0;
  claudeDownWhy = '';
  standInModel = '';
  extrasOffUntil = 0;
}

/** One request, streamed: thinking summaries, tool starts and reply text reach `onEvent` as they happen. */
export function stream(req: Request, onEvent: OnEvent): Promise<Message> {
  let wrote = false;
  const seen: OnEvent = (event) => {
    if (event.type === 'text') wrote = true;
    onEvent(event);
  };
  return answered(req, () => streamed(req, seen), onEvent, () => !wrote);
}

function streamed(req: Request, onEvent: OnEvent): Promise<Message> {
  return onMain(req, async (extras) => {
    const s = api().stream({
      ...params(req, MODEL),
      ...extras,
      // A readable summary of the reasoning, shown to the user as "what MAAI is thinking".
      // Reasoning kept in the history is bound to the tools and messages it was made with. When something has changed
      // since (the tools of the next round, an edited message), the block is dropped instead of failing the request.
      thinking: { type: 'adaptive', display: 'summarized', ...(extras.betas ? { block_binding: { prefix_mismatch_behavior: 'drop_block' as const } } : {}) },
    });
    for await (const event of s) {
      if (event.type === 'content_block_start' && (event.content_block.type === 'tool_use' || event.content_block.type === 'server_tool_use')) {
        onEvent({ type: 'step', tool: event.content_block.name });
      } else if (event.type === 'content_block_start' && event.content_block.type === 'web_search_tool_result') {
        // Anthropic ran the search itself: its results arriving closes the step.
        onEvent({ type: 'step', tool: 'web_search:done' });
      } else if (event.type === 'content_block_delta') {
        if (event.delta.type === 'thinking_delta') onEvent({ type: 'thinking', text: event.delta.thinking });
        else if (event.delta.type === 'text_delta') onEvent({ type: 'text', text: event.delta.text });
      }
    }
    return s.finalMessage();
  });
}
