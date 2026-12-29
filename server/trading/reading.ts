import type { UsagePurpose } from '../../shared/types.js';
import { client, create, textOf, type ServerTool } from '../ai/claude.js';
import { readingPaused } from '../usage.js';
import { dueAfter } from './pace.js';
import { trading } from './store.js';
import { tradingDay } from './tadawul.js';
import { createSearching } from './webtools.js';

/**
 * What the reading agents share (shareholders, fundamentals, the calendar, the Shariah check): when a read starts,
 * and one read itself. Which desk an agent runs on, what it asks and what it does with the answer stay in the agent.
 * The news agent is not built on this: its turn comes by the clock, and a failed read is told to the user, not to the
 * server log.
 */

type Reply = Awaited<ReturnType<typeof create>>;

/**
 * Whether an agent that reads every few days starts now: Claude is set up, the news agents are on, `every` days have
 * passed since the trading day it last started, and the day's Claude ceiling is not reached (`force` skips those last
 * two). When it starts, today is marked first, so a failed read waits for its next turn instead of being tried again
 * every round.
 */
export function readingStarts(purpose: UsagePurpose, state: { lastDay?: string }, every: number, now: Date, force = false): boolean {
  const day = tradingDay(now);
  if (!client || trading.agents.news?.enabled === false || (!force && (!dueAfter(state.lastDay, day, every) || readingPaused(purpose, now)))) return false;
  state.lastDay = day;
  return true;
}

/** One read: what the agent asks, and what it does with the answer. */
interface Reading<T, R> {
  /** Names the read in the usage accounts; it is also what the day's ceiling holds back. */
  purpose: UsagePurpose;
  /** How the server log names the agent when the read fails ("StockSmart holders"). */
  name: string;
  system: string;
  /** The one user message. */
  ask: string;
  tools: ServerTool[];
  maxTokens: number;
  /** The JSON schema the answer must follow. */
  schema: Record<string, unknown>;
  /** An agent that answers without using its tools is sent back once (see createSearching). */
  mustSearch?: boolean;
  /** Checks and keeps the answer. Whatever it throws counts as a failed read. */
  apply: (parsed: T, response: Reply) => R;
  /** What else a failed read does, before it is logged. */
  failed?: (error: Error) => void;
}

/**
 * One read by a reading agent: asks the reader model, at low effort and with the tools given, for an answer in
 * `schema`, and hands the parsed answer to `apply`. A call that fails, an answer that is not JSON and an error in
 * `apply` all end the same way: logged, nothing thrown, and what the agent had before stays.
 */
export async function runReadingAgent<T, R>(agent: Reading<T, R>): Promise<R | undefined> {
  try {
    const response = await (agent.mustSearch ? createSearching : create)({
      purpose: agent.purpose,
      reader: true,
      system: agent.system,
      messages: [{ role: 'user', content: agent.ask }],
      tools: agent.tools,
      effort: 'low',
      maxTokens: agent.maxTokens,
      format: agent.schema,
    });
    return agent.apply(JSON.parse(textOf(response.content)) as T, response);
  } catch (error) {
    agent.failed?.(error as Error);
    console.error(`${agent.name}: could not be read (${(error as Error).message}).`);
    return undefined;
  }
}

/** Text from an answer or a web page, made safe to keep and show: one line, no control characters or tag marks, cut short. */
export const tidy = (s: unknown, max = 100): string => (typeof s === 'string' ? s : '').replace(/[\p{Cc}<>`]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
