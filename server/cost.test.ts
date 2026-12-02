import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, { MAAI_DATA_DIR: '/tmp/claude-0/cost-data', MAAI_DATA_FILE: '/tmp/claude-0/cost-data/store.json', MAAI_DAILY_BUDGET_USD: '' });
});

import { state } from './store';
import { dueAfter } from './trading/pace';
import { DAILY_BUDGET_USD, costOf, readingPaused, recordUsage, spendLine, spentToday } from './usage';

const NOON = new Date('2026-12-03T09:00:00Z');
const NEXT_DAY = new Date('2026-12-04T09:00:00Z');
const M = 1_000_000;

beforeEach(() => {
  state.usageLog = [];
  state.usage = { inputTokens: 0, outputTokens: 0, requests: 0 };
  state.audit = [];
  delete state.spendLoggedFor;
});

describe('what a Claude request costs', () => {
  it('prices the main model: input, cache writes a quarter dearer, cache reads a tenth, output', () => {
    expect(costOf('claude-opus-5-5', { input_tokens: M, output_tokens: 0 })).toBeCloseTo(4);
    expect(costOf('claude-opus-5-5', { input_tokens: 0, output_tokens: M })).toBeCloseTo(20);
    expect(costOf('claude-opus-5-5', { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: M })).toBeCloseTo(5);
    expect(costOf('claude-opus-5-5', { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: M })).toBeCloseTo(0.4);
  });

  it('prices the reading model at a fortieth, five times that on a very long prompt', () => {
    expect(costOf('claude-haiku-5-5', { input_tokens: 50_000, output_tokens: 2000 })).toBeCloseTo(0.005 + 0.001);
    expect(costOf('claude-haiku-5-5', { input_tokens: 150_000, output_tokens: 0 })).toBeCloseTo(0.075);
    // the same day's reading on the two models: the reader is forty times cheaper
    const day = { input_tokens: 0, output_tokens: 20_000, cache_creation_input_tokens: 400_000 };
    expect(costOf('claude-opus-5-5', day) / costOf('claude-haiku-5-5', { ...day, cache_creation_input_tokens: 90_000 })).toBeGreaterThan(30);
  });

  it('adds a cent for each web search, and counts an unknown model at the dear rate', () => {
    expect(costOf('claude-haiku-5-5', { input_tokens: 0, output_tokens: 0, server_tool_use: { web_search_requests: 3 } })).toBeCloseTo(0.03);
    expect(costOf('some-new-model', { input_tokens: M, output_tokens: 0 })).toBeCloseTo(4);
    expect(costOf('claude-opus-5-5', { input_tokens: Number.NaN, output_tokens: -5 })).toBe(0);
  });
});

describe("the day's ceiling", () => {
  it('is two dollars unless set otherwise, and holds back only the reading agents once it is reached', () => {
    expect(DAILY_BUDGET_USD).toBe(2);
    recordUsage('trading-decision', { input_tokens: 300_000, output_tokens: 10_000 }, NOON); // 1.40
    expect(spentToday(NOON)).toBeCloseTo(1.4);
    expect(readingPaused('trading-news', NOON)).toBe(false);
    recordUsage('chat', { input_tokens: 200_000, output_tokens: 0 }, NOON); // 0.80 more: 2.20
    for (const reading of ['trading-news', 'trading-calendar', 'trading-holders', 'trading-fundamentals', 'trading-shariah', 'news'] as const) expect(readingPaused(reading, NOON)).toBe(true);
    // what the user asks for, and the decisions, are never held back
    for (const direct of ['chat', 'trading-decision', 'trading-challenge', 'trading-ask', 'whatsapp', 'team-replies', 'email-draft', 'briefing'] as const) expect(readingPaused(direct, NOON)).toBe(false);
    // a new day starts from nothing
    expect(readingPaused('trading-news', NEXT_DAY)).toBe(false);
  });

  it('says so once as it is crossed, in the activity log', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    recordUsage('chat', { input_tokens: 400_000, output_tokens: 0 }, NOON); // 1.60
    expect(state.audit).toHaveLength(0);
    recordUsage('chat', { input_tokens: 200_000, output_tokens: 0 }, NOON); // 2.40: crossed
    recordUsage('chat', { input_tokens: 200_000, output_tokens: 0 }, NOON); // still over: not said again
    expect(state.audit.filter((a) => /daily ceiling/.test(a.event))).toHaveLength(1);
    expect(log.mock.calls.filter((c) => /ceiling of 2.00 USD is reached/.test(String(c[0])))).toHaveLength(1);
    log.mockRestore();
  });

  it('writes one line for a finished day when the next begins, the dearest agent first, with no content', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    recordUsage('trading-news', { input_tokens: 0, output_tokens: 1000, cache_creation_input_tokens: 90_000, server_tool_use: { web_search_requests: 2 } }, NOON, 'claude-haiku-5-5');
    recordUsage('trading-decision', { input_tokens: 8000, output_tokens: 500 }, NOON);
    expect(log).not.toHaveBeenCalled();
    recordUsage('chat', { input_tokens: 10, output_tokens: 10 }, NEXT_DAY);
    const line = String(log.mock.calls[0][0]);
    expect(line).toMatch(/^Claude spend 2026-12-03: 0\.07 USD in all, 2 web search\(es\): trading-decision\/sa 0\.04 USD \(1 req\), trading-news\/sa 0\.03 USD \(1 req\)$/);
    recordUsage('chat', { input_tokens: 10, output_tokens: 10 }, NEXT_DAY);
    expect(log).toHaveBeenCalledTimes(1);
    expect(spendLine('2020-01-01')).toBe('0.00 USD in all, 0 web search(es): nothing');
    log.mockRestore();
  });
});

describe('how often the slow reading runs', () => {
  it('waits the days asked, and runs when it never has', () => {
    expect(dueAfter(undefined, '2026-12-03', 7)).toBe(true);
    expect(dueAfter('2026-12-03', '2026-12-03', 2)).toBe(false);
    expect(dueAfter('2026-12-03', '2026-12-04', 2)).toBe(false);
    expect(dueAfter('2026-12-03', '2026-12-05', 2)).toBe(true);
    expect(dueAfter('2026-12-03', '2026-12-09', 7)).toBe(false);
    expect(dueAfter('2026-12-03', '2026-12-10', 7)).toBe(true);
    // a stored day that is nonsense, or in the future, never blocks the reading for ever
    expect(dueAfter('not a day', '2026-12-03', 7)).toBe(true);
    expect(dueAfter('2027-01-01', '2026-12-03', 7)).toBe(true);
  });
});
