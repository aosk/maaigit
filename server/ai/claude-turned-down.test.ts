import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, { MAAI_DATA_DIR: '/tmp/claude-0/claude-turned-down', MAAI_DATA_FILE: '/tmp/claude-0/claude-turned-down/store.json', ANTHROPIC_API_KEY: 'sk-ant-test', XAI_API_KEY: '', MAAI_DAILY_BUDGET_USD: '' });
});

import { resetSignals, signal } from '../signals';
import { state } from '../store';
import { MODEL, READER_MODEL, REPLY_MODEL, create, resetReader } from './claude';

/** Which refusals let another model try, and which end the request: the cases the other tests leave open. */

type Answer = { status: number; body: unknown };
interface Sent {
  model: string;
  tools?: { type: string }[];
}

/** Stands in for the API: answers each request in turn, and keeps what was sent. */
function api(...answers: Answer[]) {
  const sent: Sent[] = [];
  vi.stubGlobal('fetch', async (_url: unknown, init: { body: string }) => {
    sent.push(JSON.parse(init.body) as Sent);
    if (sent.length > answers.length) throw new Error(`unexpected request ${sent.length} to Claude`);
    const answer = answers[sent.length - 1];
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': 'application/json' } });
  });
  return sent;
}

const says = (model: string): Answer => ({ status: 200, body: { id: 'msg_1', type: 'message', role: 'assistant', model, content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 100, output_tokens: 10 } } });
const fails = (status: number, type: string, message: string): Answer => ({ status, body: { type: 'error', error: { type, message } } });
const unknownModel = fails(404, 'not_found_error', 'model not found');
const unpaidModel = fails(404, 'not_found_error', 'This model needs billing set up: purchase credits first.');

const base = { system: 'Answer.', messages: [{ role: 'user' as const, content: 'Hi' }], effort: 'low' as const, maxTokens: 500 };
const question = { ...base, purpose: 'justice-ask' as const, standIn: false };
const SEARCH = { type: 'web_search_20260209' as const, name: 'web_search' as const, max_uses: 2 };
const reading = { ...base, purpose: 'trading-news' as const, tools: [SEARCH], reader: true };

beforeEach(() => {
  resetReader();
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

describe("a visitor's question that a model does not know", () => {
  it('ends at once when the 404 is about the account, as no other model would fare better', async () => {
    const sent = api(unpaidModel);
    await expect(create(question)).rejects.toThrow(/purchase credits/);
    expect(sent.map((s) => s.model)).toEqual([READER_MODEL]);
    expect(signal('claude')).toMatchObject({ failures: 1, error: expect.stringMatching(/^404: .*purchase credits/) });
  });

  it('ends on the middle model the same way, after the cheapest passed it on', async () => {
    const sent = api(unknownModel, unpaidModel);
    await expect(create(question)).rejects.toThrow(/purchase credits/);
    expect(sent.map((s) => s.model)).toEqual([READER_MODEL, REPLY_MODEL]);
    expect(vi.mocked(console.warn).mock.calls.map((c) => c[0])).toEqual([`Claude ${READER_MODEL}: cannot take a justice-ask request (model not found); the next model answers it.`]);
  });
});

describe('a reading agent whose model is not known', () => {
  it('fails once and plainly: no plain tools, no main model, and the reader is asked again next time', async () => {
    const sent = api(unknownModel, says(READER_MODEL));
    await expect(create(reading)).rejects.toThrow(/model not found/);
    expect(sent.map((s) => s.model)).toEqual([READER_MODEL]);
    expect(signal('claude')).toMatchObject({ failures: 1, error: expect.stringMatching(/^404: .*model not found/) });
    expect(console.warn).not.toHaveBeenCalled();
    expect((await create(reading)).model).toBe(READER_MODEL);
    expect(sent.map((s) => s.tools?.map((t) => t.type))).toEqual([['web_search_20260209'], ['web_search_20260209']]);
  });

  it('is set aside only for a badly formed request: the plain tools once, then the main model', async () => {
    const sent = api(fails(400, 'invalid_request_error', 'tools: not supported'), fails(400, 'invalid_request_error', 'still no'), says(MODEL), says(MODEL));
    expect((await create(reading)).model).toBe(MODEL);
    expect((await create(reading)).model).toBe(MODEL);
    expect(sent.map((s) => s.model)).toEqual([READER_MODEL, READER_MODEL, MODEL, MODEL]);
    expect(sent.map((s) => s.tools?.map((t) => t.type))).toEqual([['web_search_20260209'], ['web_search_20250305'], ['web_search_20260209'], ['web_search_20260209']]);
    expect(vi.mocked(console.warn).mock.calls.map((c) => c[0])).toEqual([
      'Claude reader: the current web tools were turned down (tools: not supported); using the plain ones.',
      'Claude reader: cannot take trading-news requests (still no); the main model answers for six hours.',
    ]);
  });
});
