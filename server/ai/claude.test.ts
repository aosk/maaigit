import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, { MAAI_DATA_DIR: '/tmp/claude-0/claude-data', MAAI_DATA_FILE: '/tmp/claude-0/claude-data/store.json', ANTHROPIC_API_KEY: 'sk-ant-test', XAI_API_KEY: 'xai-test', GROK_MODEL: '', MAAI_DAILY_BUDGET_USD: '' });
});

import { resetSignals, signal } from '../signals';
import { state } from '../store';
import { MODEL, READER_MODEL, REPLY_MODEL, classify, create, resetReader, shadowCreate, standInStatus, stream } from './claude';
import { resetGrok } from './grok';

/** Which model answers when another cannot: every path from a request to its answer, pinned. */

interface Sent {
  model: string;
  tools?: { type?: string }[];
  fallbacks?: unknown;
  cache_control?: unknown;
}
type Answer = () => Response;
const json = (status: number, body: unknown): Answer => () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Stands in for both APIs: Claude answers from `claude` in turn, Grok always answers. */
function apis(...claude: Answer[]) {
  const sent: Sent[] = [];
  const grok: unknown[] = [];
  vi.stubGlobal('fetch', async (url: unknown, init?: { body?: string }) => {
    const u = new URL(String(url));
    if (u.host === 'api.x.ai') {
      if (u.pathname.endsWith('/models')) return json(200, { data: [{ id: 'grok-4.7' }] })();
      grok.push(init?.body);
      return json(200, { model: 'grok-4.7', choices: [{ finish_reason: 'stop', message: { content: 'من Grok' } }], usage: { prompt_tokens: 8, completion_tokens: 2 } })();
    }
    sent.push(JSON.parse(init!.body!) as Sent);
    if (sent.length > claude.length) throw new Error(`unexpected request ${sent.length} to Claude`);
    return claude[sent.length - 1]();
  });
  return { sent, grok, models: () => sent.map((s) => s.model) };
}

const says = (model: string, text = 'ok', stop = 'end_turn') =>
  json(200, { id: 'msg_1', type: 'message', role: 'assistant', model, content: text ? [{ type: 'text', text }] : [], stop_reason: stop, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 10 } });
const fails = (status: number, type: string, message: string) => json(status, { type: 'error', error: { type, message } });
const badRequest = (message: string) => fails(400, 'invalid_request_error', message);
const unknownModel = fails(404, 'not_found_error', 'model not found');
const badKey = fails(401, 'authentication_error', 'invalid x-api-key');
const noCredit = badRequest('Your credit balance is too low to access the Anthropic API.');

const base = { system: 'Answer.', messages: [{ role: 'user' as const, content: 'Hi' }], effort: 'low' as const, maxTokens: 500 };
const question = { ...base, purpose: 'justice-ask' as const, standIn: false };
const whatsapp = { ...base, purpose: 'whatsapp' as const };
const chat = { ...base, purpose: 'chat' as const };
const requests = () => state.usageLog.reduce((n, r) => n + r.requests, 0);

beforeEach(() => {
  resetReader();
  resetGrok();
  resetSignals();
  state.usageLog = [];
  state.audit = [];
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a visitor's question, from the cheapest model up", () => {
  it('reaches the main model, with its extras, when both cheaper ones turn it down', async () => {
    const { sent, models } = apis(badRequest('no'), unknownModel, says(MODEL));
    expect((await create(question)).model).toBe(MODEL);
    expect(models()).toEqual([READER_MODEL, REPLY_MODEL, MODEL]);
    expect(sent.map((s) => s.fallbacks)).toEqual([undefined, undefined, 'default']);
    expect(sent.every((s) => s.cache_control)).toBe(true);
  });

  it('moves on when the cheapest gives no text, and pays for both answers', async () => {
    const { models } = apis(says(READER_MODEL, ''), says(REPLY_MODEL));
    expect((await create(question)).model).toBe(REPLY_MODEL);
    expect(models()).toEqual([READER_MODEL, REPLY_MODEL]);
    expect(requests()).toBe(2);
  });

  it('takes what the middle model says as final, even when it declines', async () => {
    const { models } = apis(says(READER_MODEL, '', 'refusal'), says(REPLY_MODEL, '', 'refusal'));
    expect((await create(question)).stop_reason).toBe('refusal');
    expect(models()).toEqual([READER_MODEL, REPLY_MODEL]);
  });

  it('stops at once on a fault every model would have', async () => {
    const { models } = apis(badKey);
    await expect(create(question)).rejects.toThrow(/invalid x-api-key/);
    expect(models()).toEqual([READER_MODEL]);
    expect(signal('claude')).toMatchObject({ failures: 1, error: expect.stringMatching(/^401: .*invalid x-api-key/) });
  });

  it('tries the cheapest again next time: one refusal does not set it aside', async () => {
    const { models } = apis(badRequest('no'), says(REPLY_MODEL), says(READER_MODEL));
    await create(question);
    await create(question);
    expect(models()).toEqual([READER_MODEL, REPLY_MODEL, READER_MODEL]);
  });
});

describe('a WhatsApp reply', () => {
  it('goes to Grok, not to the main model, when Claude itself is not working', async () => {
    for (const down of [badKey, noCredit]) {
      resetReader();
      const { models, grok } = apis(down);
      expect((await create(whatsapp)).model).toBe('grok-4.7');
      expect(models()).toEqual([REPLY_MODEL]);
      expect(grok).toHaveLength(1);
      expect(standInStatus().active).toBe(true);
    }
  });

  it('goes to Grok when the main model turns it down too', async () => {
    const { models } = apis(unknownModel, badRequest('no'));
    expect((await create(whatsapp)).model).toBe('grok-4.7');
    expect(models()).toEqual([REPLY_MODEL, MODEL]);
    expect(standInStatus().active).toBe(false); // this one request only
  });
});

describe('a cheaper model that turns the prompt cache down', () => {
  it.each([
    ['whatsapp', whatsapp, REPLY_MODEL, MODEL],
    ['justice-ask', question, READER_MODEL, REPLY_MODEL],
  ])('%s: is not sent the same request again, and the main model keeps its extras', async (_name, req, first, next) => {
    const { sent, models } = apis(badRequest('cache_control: not supported on this model'), says(next), says(MODEL));
    expect((await create(req)).model).toBe(next);
    await create(chat);
    expect(models()).toEqual([first, next, MODEL]);
    expect(sent[2]).toMatchObject({ fallbacks: 'default', cache_control: { type: 'ephemeral' } });
  });
});

describe('the requests with no way on', () => {
  it.each([
    ['classify', classify],
    ['shadowCreate', shadowCreate],
  ])('%s: one try on the cheapest model, counted, and any failure is the caller\'s', async (_name, ask) => {
    const good = apis(says(READER_MODEL));
    expect((await ask({ ...base, purpose: 'trading-shadow' })).model).toBe(READER_MODEL);
    expect(good.sent[0]).toMatchObject({ cache_control: { type: 'ephemeral' } });
    expect(good.sent[0].fallbacks).toBeUndefined();
    expect(requests()).toBe(1);
    const bad = apis(badRequest('no'));
    await expect(ask({ ...base, purpose: 'trading-shadow' })).rejects.toThrow(/no/);
    expect(bad.models()).toEqual([READER_MODEL]);
    expect(bad.grok).toHaveLength(0);
    expect(signal('claude').failures).toBe(0); // a side test failing is not Claude failing
  });
});

describe('a reply written out as it comes', () => {
  const sse = (...events: { type: string }[]): Answer => () => new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  const start = { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: MODEL, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } };
  const block = { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } };
  const words = { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'أهلاً' } };
  const broke = { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } };
  const end = [{ type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }, { type: 'message_stop' }];

  it('comes from the main model with its extras', async () => {
    const { sent } = apis(sse(start, block, words, ...end));
    const events: unknown[] = [];
    expect((await stream(chat, (e) => events.push(e))).stop_reason).toBe('end_turn');
    expect(events).toEqual([{ type: 'text', text: 'أهلاً' }]);
    expect(sent[0]).toMatchObject({ model: MODEL, fallbacks: 'default', cache_control: { type: 'ephemeral' }, thinking: { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } } });
    expect(requests()).toBe(1);
  });

  it('is not started over by Grok once words have been shown, but is when none have', async () => {
    const midway = apis(sse(start, block, words, broke));
    await expect(stream(chat, () => {})).rejects.toThrow(/Overloaded/);
    expect(midway.grok).toHaveLength(0);
    apis(sse(start, broke));
    expect((await stream(chat, () => {})).model).toBe('grok-4.7');
  });
});
