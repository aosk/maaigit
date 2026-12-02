import Anthropic from '@anthropic-ai/sdk';
import { failed, ok } from '../signals.js';
import type { ChatEvent, UsagePurpose } from '../../shared/types.js';
import { readingPaused, recordUsage } from '../usage.js';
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

/** The web tools as the reader takes them: the current ones, or (when it turned those down) the plain earlier ones. */
let readerTools: 'current' | 'basic' = 'current';
/** The reader refused requests outright: MODEL answers in its place until this time. */
let readerBackAt = 0;
const BASIC_TOOL: Record<string, string> = { web_search_20260209: 'web_search_20250305', web_fetch_20260209: 'web_fetch_20250910' };

function toolsFor(req: Request, reader: boolean) {
  if (!reader || readerTools === 'current' || !req.tools) return req.tools;
  return req.tools.map((t) => ('type' in t && t.type && BASIC_TOOL[t.type] ? ({ ...t, type: BASIC_TOOL[t.type] } as unknown as ServerTool) : t));
}

function params(req: Request, reader = false) {
  return {
    model: reader ? READER_MODEL : MODEL,
    max_tokens: req.maxTokens,
    system: req.system,
    messages: req.messages,
    tools: toolsFor(req, reader),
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
// without them rather than failing every request.
let useExtras = true;

async function withExtras(purpose: UsagePurpose, send: (extras: Partial<typeof EXTRAS>) => Promise<Message>): Promise<Message> {
  const started = Date.now();
  let response: Message;
  try {
    try {
      response = await send(useExtras ? EXTRAS : {});
    } catch (error) {
      const message = apiErrorMessage(error);
      if (!(error instanceof Anthropic.BadRequestError) || !useExtras || !/fallback|beta|cache_control/i.test(message)) throw error;
      console.warn(`Claude refused an optional feature (${message}); continuing without it.`);
      useExtras = false;
      response = await send({});
    }
  } catch (error) {
    failed('claude', `${error instanceof Anthropic.APIError ? `${error.status ?? 'network'}: ` : ''}${apiErrorMessage(error)}`);
    throw error;
  }
  ok('claude', Date.now() - started);
  recordUsage(purpose, response.usage, new Date(), response.model);
  return response;
}

/**
 * A reading agent's request on the cheaper model. That model takes no server-side fallback, so only the prompt cache
 * is asked for. If it turns the request down as badly formed, the plain web tools are tried once; if it still does,
 * or it declines to answer, null is returned and MODEL answers instead (and for the next six hours, so a model that
 * cannot do this work is not asked, and paid, twice every round).
 */
async function readerAnswer(req: Request): Promise<Message | null> {
  if (Date.now() < readerBackAt) return null;
  const ask = async () => {
    const response = await api().create({ ...params(req, true), cache_control: EXTRAS.cache_control });
    recordUsage(req.purpose, response.usage, new Date(), response.model);
    return response;
  };
  try {
    let response: Message;
    try {
      response = await ask();
    } catch (error) {
      if (!(error instanceof Anthropic.BadRequestError) || accountProblem(error) || readerTools === 'basic' || !req.tools?.length) throw error;
      console.warn(`Claude reader: the current web tools were turned down (${apiErrorMessage(error)}); using the plain ones.`);
      readerTools = 'basic';
      response = await ask();
    }
    if (response.stop_reason !== 'refusal') return response;
    console.warn(`Claude reader: declined a ${req.purpose} request; the main model answers this one.`);
    return null;
  } catch (error) {
    // Anything but a badly formed request (no credit, rate limit, network) would fail on the main model too.
    if (!(error instanceof Anthropic.BadRequestError) || accountProblem(error)) {
      failed('claude', `${error instanceof Anthropic.APIError ? `${error.status ?? 'network'}: ` : ''}${apiErrorMessage(error)}`);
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
  return withExtras(req.purpose, (extras) => api().create({ ...params(req), ...extras }));
}

/** For the tests: the reader starts over (current web tools, not set aside). */
export function resetReader(): void {
  readerTools = 'current';
  readerBackAt = 0;
}

/** One request, streamed: thinking summaries, tool starts and reply text reach `onEvent` as they happen. */
export function stream(req: Request, onEvent: OnEvent): Promise<Message> {
  return withExtras(req.purpose, async (extras) => {
    const s = api().stream({
      ...params(req),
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
