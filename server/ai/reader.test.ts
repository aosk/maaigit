import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, { MAAI_DATA_DIR: '/tmp/claude-0/reader-data', MAAI_DATA_FILE: '/tmp/claude-0/reader-data/store.json', ANTHROPIC_API_KEY: 'sk-ant-test', MAAI_DAILY_BUDGET_USD: '' });
});

import { state } from '../store';
import { dayKey, spentToday } from '../usage';
import { EXTRAS_OFF_MS, MODEL, READER_MODEL, REPLY_MODEL, ReadingPaused, create, resetReader } from './claude';

interface Sent {
  model: string;
  tools?: { type: string; name: string; max_uses?: number }[];
  fallbacks?: unknown;
  cache_control?: unknown;
  betas?: string | null;
}

/** Stands in for the API: answers each request in turn from `answers`, and keeps what was sent. */
function api(answers: ((sent: Sent) => { status: number; body: unknown })[]) {
  const sent: Sent[] = [];
  vi.stubGlobal('fetch', async (_url: unknown, init: { body: string; headers: Headers | Record<string, string> }) => {
    const body = JSON.parse(init.body) as Sent;
    const headers = new Headers(init.headers);
    const one = { ...body, betas: headers.get('anthropic-beta') };
    sent.push(one);
    const answer = (answers[sent.length - 1] ?? answers[answers.length - 1])(one);
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': 'application/json' } });
  });
  return sent;
}

const message = (model: string, stop = 'end_turn') => () => ({
  status: 200,
  body: { id: 'msg_1', type: 'message', role: 'assistant', model, content: stop === 'refusal' ? [] : [{ type: 'text', text: '{"items":[]}' }], stop_reason: stop, stop_sequence: null, usage: { input_tokens: 40_000, output_tokens: 1000, server_tool_use: { web_search_requests: 2 } } },
});
const badRequest = (text: string) => () => ({ status: 400, body: { type: 'error', error: { type: 'invalid_request_error', message: text } } });

const SEARCH = { type: 'web_search_20260209' as const, name: 'web_search' as const, max_uses: 2 };
const FETCH = { type: 'web_fetch_20260209' as const, name: 'web_fetch' as const, max_uses: 2 };
const reading = { purpose: 'trading-news' as const, system: 'Read the news.', messages: [{ role: 'user' as const, content: 'What is new?' }], tools: [FETCH, SEARCH], effort: 'low' as const, maxTokens: 3000, reader: true };

beforeEach(() => {
  resetReader();
  state.usageLog = [];
  state.usage = { inputTokens: 0, outputTokens: 0, requests: 0 };
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the reading agents on the cheaper model', () => {
  it('asks the reading model, with the prompt cache and without the fallback it does not take, and counts its price', async () => {
    const sent = api([message(READER_MODEL)]);
    const answer = await create(reading);
    expect(answer.model).toBe(READER_MODEL);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ model: 'claude-haiku-5-5', cache_control: { type: 'ephemeral' } });
    expect(sent[0].fallbacks).toBeUndefined();
    expect(sent[0].betas ?? '').not.toMatch(/fallback/);
    expect(sent[0].tools?.map((t) => t.type)).toEqual(['web_fetch_20260209', 'web_search_20260209']);
    // 40,000 tokens in, 1,000 out and two searches: about 2.5 cents, where the main model would be about 20
    expect(spentToday()).toBeCloseTo(0.004 + 0.0005 + 0.02, 4);
  });

  it('leaves everything that is not reading on the main model, fallback and all', async () => {
    const sent = api([message(MODEL)]);
    await create({ ...reading, purpose: 'trading-decision', reader: undefined, tools: undefined });
    expect(sent[0]).toMatchObject({ model: 'claude-opus-5-5', fallbacks: 'default' });
  });

  it('switches to the plain web tools when the reader turns the current ones down, and stays on them', async () => {
    const sent = api([badRequest('tools.0: web_fetch_20260209 is not supported on this model'), message(READER_MODEL), message(READER_MODEL)]);
    expect((await create(reading)).model).toBe(READER_MODEL);
    expect(sent.map((s) => s.model)).toEqual([READER_MODEL, READER_MODEL]);
    expect(sent[1].tools).toEqual([{ type: 'web_fetch_20250910', name: 'web_fetch', max_uses: 2 }, { type: 'web_search_20250305', name: 'web_search', max_uses: 2 }]);
    await create(reading);
    expect(sent).toHaveLength(3); // no second refusal to pay for
    expect(sent[2].tools?.map((t) => t.type)).toEqual(['web_fetch_20250910', 'web_search_20250305']);
  });

  it('hands the work to the main model when the reader cannot take it at all, and does not keep trying', async () => {
    const sent = api([badRequest('no'), badRequest('still no'), message(MODEL), message(MODEL)]);
    expect((await create(reading)).model).toBe(MODEL);
    expect(sent.map((s) => s.model)).toEqual([READER_MODEL, READER_MODEL, MODEL]);
    expect(sent[2]).toMatchObject({ fallbacks: 'default' });
    expect(sent[2].tools?.map((t) => t.type)).toEqual(['web_fetch_20260209', 'web_search_20260209']); // the main model keeps its own tools
    await create(reading);
    expect(sent.map((s) => s.model).slice(3)).toEqual([MODEL]); // straight to the main model for the next six hours
  });

  it('lets the main model answer the one request the reader declines', async () => {
    const sent = api([message(READER_MODEL, 'refusal'), message(MODEL), message(READER_MODEL)]);
    expect((await create(reading)).model).toBe(MODEL);
    await create(reading);
    expect(sent.map((s) => s.model)).toEqual([READER_MODEL, MODEL, READER_MODEL]); // only that one
  });

  it('does not hide a failure that the main model would have too', async () => {
    const sent = api([() => ({ status: 401, body: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } } })]);
    await expect(create(reading)).rejects.toThrow(/invalid x-api-key/);
    expect(sent).toHaveLength(1);
  });
});

describe('when the account has no credit', () => {
  it('fails once and plainly: the reader is not set aside, and the main model is not asked to fail too', async () => {
    const noCredit = badRequest('Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.');
    const sent = api([noCredit, noCredit, message(READER_MODEL)]);
    await expect(create(reading)).rejects.toThrow(/credit balance is too low/);
    expect(sent.map((s) => s.model)).toEqual([READER_MODEL]); // one request, not three
    await expect(create(reading)).rejects.toThrow(/credit balance/);
    // credit is added: the very next round is the reader's again, with its own tools
    expect((await create(reading)).model).toBe(READER_MODEL);
    expect(sent.map((s) => s.model)).toEqual([READER_MODEL, READER_MODEL, READER_MODEL]);
    expect(sent[2].tools?.map((t) => t.type)).toEqual(['web_fetch_20260209', 'web_search_20260209']);
  });
});

describe("past the day's ceiling", () => {
  it('a reading agent is not sent at all, while a decision and the assistant still are', async () => {
    state.usageLog = [{ day: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date()), purpose: 'chat', input: 0, cached: 0, output: 0, requests: 1, cost: 2.5 }];
    const sent = api([message(MODEL)]);
    await expect(create(reading)).rejects.toBeInstanceOf(ReadingPaused);
    expect(sent).toHaveLength(0);
    await create({ ...reading, purpose: 'trading-decision', reader: undefined, tools: undefined });
    await create({ ...reading, purpose: 'chat', reader: undefined, tools: undefined });
    expect(sent).toHaveLength(2);
  });
});

describe('WhatsApp on the middle model', () => {
  const whatsapp = { purpose: 'whatsapp' as const, system: 'Reply.', messages: [{ role: 'user' as const, content: 'Hi' }], effort: 'low' as const, maxTokens: 500 };

  it('asks the reply model with the prompt cache only, and counts it at half the main price', async () => {
    const sent = api([message(REPLY_MODEL)]);
    const answer = await create(whatsapp);
    expect(answer.model).toBe(REPLY_MODEL);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ model: REPLY_MODEL, cache_control: { type: 'ephemeral' } });
    expect(sent[0].fallbacks).toBeUndefined();
    // 40,000 in at $2 and 1,000 out at $10 per million, plus two searches at a cent each.
    expect(spentToday()).toBeCloseTo(0.08 + 0.01 + 0.02, 5);
  });

  it('lets the main model answer when the reply model turns the request down', async () => {
    const sent = api([badRequest('model: claude-sonnet-5-5 is not available'), message(MODEL)]);
    const answer = await create(whatsapp);
    expect(answer.model).toBe(MODEL);
    expect(sent.map((s) => s.model)).toEqual([REPLY_MODEL, MODEL]);
  });

  it('keeps everything else on the main model', async () => {
    const sent = api([message(MODEL)]);
    await create({ ...whatsapp, purpose: 'chat' as const });
    expect(sent[0].model).toBe(MODEL);
  });
});

describe('the optional extras (server-side fallback + prompt cache)', () => {
  const chat = { purpose: 'chat' as const, system: 'Reply.', messages: [{ role: 'user' as const, content: 'Hi' }], effort: 'low' as const, maxTokens: 500, standIn: false as const };

  it('drops the extras for a while when a 400 refuses them, then offers them again — one bad 400 never disables them for good', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const start = new Date('2026-12-28T09:00:00Z').getTime();
      vi.setSystemTime(start);
      const sent = api([
        badRequest('cache_control: this field is not supported'), // the extras attempt is refused
        message(MODEL), // the stripped retry answers
        message(MODEL), // a later call, still within the cool-off
        message(MODEL), // a call after the cool-off
      ]);

      // First call: refused with the extras, retried without them, and it answers.
      expect((await create(chat)).model).toBe(MODEL);
      expect(sent).toHaveLength(2);
      expect(sent[0]).toMatchObject({ fallbacks: 'default', cache_control: { type: 'ephemeral' } });
      expect(sent[1].fallbacks).toBeUndefined();
      expect(sent[1].cache_control).toBeUndefined();
      expect(sent[1].betas ?? '').not.toMatch(/fallback/);

      // Still within the cool-off: straight through without the extras, no second 400 to pay for.
      await create(chat);
      expect(sent).toHaveLength(3);
      expect(sent[2].fallbacks).toBeUndefined();
      expect(sent[2].cache_control).toBeUndefined();

      // After the cool-off: the extras are offered again. The bug was that they never came back.
      vi.setSystemTime(start + EXTRAS_OFF_MS + 60_000);
      await create(chat);
      expect(sent).toHaveLength(4);
      expect(sent[3]).toMatchObject({ fallbacks: 'default', cache_control: { type: 'ephemeral' } });
    } finally {
      vi.useRealTimers();
    }
  });

  it('resetReader() brings the extras back at once', async () => {
    const sent = api([badRequest('beta server-side-fallback-2026-07-01 is not enabled'), message(MODEL), message(MODEL)]);
    await create(chat);
    expect(sent[1].fallbacks).toBeUndefined(); // dropped after the 400
    resetReader();
    await create(chat);
    expect(sent[2]).toMatchObject({ fallbacks: 'default' }); // offered again straight away
  });
});

describe('a platform visitor\'s question', () => {
  const question = { purpose: 'justice-ask' as const, system: 'Answer.', messages: [{ role: 'user' as const, content: 'What is it?' }], effort: 'low' as const, maxTokens: 2000, standIn: false };

  it('is answered by the cheapest model, even past the day\'s ceiling', async () => {
    state.usageLog = [{ day: dayKey(new Date()), purpose: 'chat', input: 0, cached: 0, output: 0, requests: 1, cost: 50 }];
    const sent = api([message(READER_MODEL)]);
    expect((await create(question)).model).toBe(READER_MODEL);
    expect(sent).toHaveLength(1);
    expect(sent[0].fallbacks).toBeUndefined();
  });

  it('goes to the middle model when that one turns it down or declines', async () => {
    const refused = api([badRequest('prompt is too long'), message(REPLY_MODEL)]);
    expect((await create(question)).model).toBe(REPLY_MODEL);
    expect(refused.map((s) => s.model)).toEqual([READER_MODEL, REPLY_MODEL]);
    const declined = api([message(READER_MODEL, 'refusal'), message(REPLY_MODEL)]);
    expect((await create(question)).model).toBe(REPLY_MODEL);
    expect(declined).toHaveLength(2);
  });

  it('is not paid for twice when the account has no credit', async () => {
    const sent = api([badRequest('Your credit balance is too low')]);
    await expect(create(question)).rejects.toThrow();
    expect(sent).toHaveLength(1);
  });
});
