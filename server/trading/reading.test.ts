import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    MAAI_DATA_DIR: '/tmp/claude-0/trading-reading',
    MAAI_DATA_FILE: '/tmp/claude-0/trading-reading/store.json',
    MAAI_TRADING_FILE: '/tmp/claude-0/trading-reading/trading.json',
    MAAI_TRADING_QUOTES: 'sim',
    MAAI_DAILY_BUDGET_USD: '',
  });
});

const create = vi.hoisted(() => vi.fn());
vi.mock('../ai/claude.js', async (original) => ({ ...(await original<typeof import('../ai/claude')>()), client: {}, create }));

import type { ServerTool } from '../ai/claude';
import { state } from '../store';
import { dayKey } from '../usage';
import { readingStarts, runReadingAgent } from './reading';
import { resetTrading, trading } from './store';

const SUN = new Date('2026-11-01T08:00:00Z');
const DAY = 86_400_000;
const SEARCH: ServerTool = { type: 'web_search_20260209', name: 'web_search', max_uses: 1 };
const SCHEMA = { type: 'object', properties: { n: { type: 'number' } }, required: ['n'], additionalProperties: false };
const searched = { type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: 'x' } };
const text = (value: string) => ({ type: 'text', text: value });
const reading = <R>(apply: (parsed: { n: number }) => R, over: { mustSearch?: boolean; failed?: (error: Error) => void } = {}) =>
  runReadingAgent({ purpose: 'trading-calendar', name: 'StockSmart test', system: 'the system prompt', ask: 'the question', tools: [SEARCH], maxTokens: 123, schema: SCHEMA, apply, ...over });

beforeEach(() => {
  create.mockReset();
  resetTrading();
  state.usageLog = [];
});
afterEach(() => vi.restoreAllMocks());

describe('one read', () => {
  it('asks the reader at low effort with the tools and schema given, and hands the parsed answer on', async () => {
    const response = { content: [searched, text('{"n":7}')] };
    create.mockResolvedValueOnce(response);
    const seen: unknown[] = [];
    const out = await runReadingAgent({ purpose: 'trading-calendar', name: 'StockSmart test', system: 'the system prompt', ask: 'the question', tools: [SEARCH], maxTokens: 123, schema: SCHEMA, apply: (parsed: { n: number }, r) => (seen.push(r), parsed.n * 2) });
    expect(out).toBe(14);
    expect(seen).toEqual([response]);
    expect(create.mock.calls).toEqual([[{ purpose: 'trading-calendar', reader: true, system: 'the system prompt', messages: [{ role: 'user', content: 'the question' }], tools: [SEARCH], effort: 'low', maxTokens: 123, format: SCHEMA }]]);
  });

  it('sends an agent that must search back once when it answered from memory, and no other agent', async () => {
    create.mockResolvedValue({ content: [text('{"n":1}')] });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await reading((p) => p.n);
    expect(create).toHaveBeenCalledTimes(1);
    await reading((p) => p.n, { mustSearch: true });
    expect(create).toHaveBeenCalledTimes(3);
  });

  it('logs a failed call, an answer that is not JSON and an error while applying, and throws none of them', async () => {
    const order: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((line: string) => void order.push(line));
    create.mockRejectedValueOnce(new Error('no credit'));
    expect(await reading(() => 1, { failed: (e) => void order.push(`failed: ${e.message}`) })).toBeUndefined();
    // What the agent does about a failure comes before the log line.
    expect(order).toEqual(['failed: no credit', 'StockSmart test: could not be read (no credit).']);

    create.mockResolvedValueOnce({ content: [text('not json')] });
    const apply = vi.fn();
    expect(await reading(apply)).toBeUndefined();
    expect(apply).not.toHaveBeenCalled();
    expect(order[2]).toMatch(/^StockSmart test: could not be read \(.*JSON.*\)\.$/);

    create.mockResolvedValueOnce({ content: [text('{"n":1}')] });
    expect(await reading(() => { throw new Error('bad answer'); })).toBeUndefined();
    expect(order[3]).toBe('StockSmart test: could not be read (bad answer).');
  });
});

describe('when a read starts', () => {
  const starts = (s: { lastDay?: string }, now: Date, force = false) => readingStarts('trading-calendar', s, 2, now, force);

  it('starts when never run, marks the trading day, and waits the days asked', () => {
    const s: { lastDay?: string } = {};
    expect(starts(s, SUN)).toBe(true);
    expect(s.lastDay).toBe('2026-11-01');
    expect(starts(s, new Date(SUN.getTime() + 3_600_000))).toBe(false);
    expect(starts(s, new Date(SUN.getTime() + DAY))).toBe(false);
    expect(starts(s, new Date(SUN.getTime() + 2 * DAY))).toBe(true);
    expect(s.lastDay).toBe('2026-11-03');
  });

  it('waits past the day’s ceiling, and leaves the day unmarked so it starts once there is room', () => {
    const s: { lastDay?: string } = {};
    state.usageLog = [{ day: dayKey(SUN), purpose: 'chat', input: 0, cached: 0, output: 0, requests: 1, cost: 5 }];
    expect(starts(s, SUN)).toBe(false);
    expect(s.lastDay).toBeUndefined();
    expect(starts(s, new Date(SUN.getTime() + DAY))).toBe(true);
  });

  it('starts when forced, whatever the day and the ceiling, but never with the news agents switched off', () => {
    const s = { lastDay: '2026-11-01' };
    state.usageLog = [{ day: dayKey(SUN), purpose: 'chat', input: 0, cached: 0, output: 0, requests: 1, cost: 5 }];
    expect(starts(s, SUN, true)).toBe(true);
    trading.agents.news = { enabled: false };
    expect(starts({}, SUN)).toBe(false);
    expect(starts({}, SUN, true)).toBe(false);
  });
});
