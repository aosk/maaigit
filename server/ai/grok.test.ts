import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, { MAAI_DATA_DIR: '/tmp/claude-0/grok-data', MAAI_DATA_FILE: '/tmp/claude-0/grok-data/store.json', ANTHROPIC_API_KEY: 'sk-ant-test', XAI_API_KEY: 'xai-test', GROK_MODEL: '', MAAI_DAILY_BUDGET_USD: '' });
});

import { state } from '../store';
import { create, resetReader, standInStatus, stream } from './claude';
import { grokAnswer, jsonIn, resetGrok, toChat, toFunctions } from './grok';

type Call = { host: string; path: string; body: Record<string, unknown> | null };

/** Stands in for both APIs: `claude` and `grok` answer each request to their host in turn. */
function apis(claude: (() => { status: number; body: unknown })[], grok: ((body: Record<string, unknown>) => { status: number; body: unknown })[] = []) {
  const calls: Call[] = [];
  let c = 0;
  let g = 0;
  vi.stubGlobal('fetch', async (url: unknown, init?: { body?: string }) => {
    const u = new URL(String(url));
    const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    calls.push({ host: u.host, path: u.pathname, body });
    const json = (a: { status: number; body: unknown }) => new Response(JSON.stringify(a.body), { status: a.status, headers: { 'content-type': 'application/json' } });
    if (u.host === 'api.x.ai') {
      if (u.pathname.endsWith('/models')) return json({ status: 200, body: { data: [{ id: 'grok-3-mini' }, { id: 'grok-4.7' }, { id: 'grok-4.7-fast' }, { id: 'grok-code-9' }, { id: 'grok-imagine-5' }] } });
      return json((grok[g++] ?? grok[grok.length - 1])(body ?? {}));
    }
    return json((claude[c++] ?? claude[claude.length - 1])());
  });
  return calls;
}

const claudeSays = (text: string) => () => ({ status: 200, body: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 100, output_tokens: 10 } } });
const claudeFails = (status: number, type: string, message: string) => () => ({ status, body: { type: 'error', error: { type, message } } });
const noCredit = claudeFails(400, 'invalid_request_error', 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.');
const grokSays = (message: Record<string, unknown>, finish = 'stop') => () => ({ status: 200, body: { model: 'grok-4.7', choices: [{ finish_reason: finish, message }], usage: { prompt_tokens: 80, completion_tokens: 12 } } });

const ask = { purpose: 'chat' as const, system: 'You are MAAI.', messages: [{ role: 'user' as const, content: 'ذكرني بكرة' }], effort: 'low' as const, maxTokens: 1000 };
const grokCalls = (calls: Call[]) => calls.filter((x) => x.host === 'api.x.ai' && x.path.endsWith('/chat/completions'));
const claudeCalls = (calls: Call[]) => calls.filter((x) => x.host === 'api.anthropic.com');

beforeEach(() => {
  resetReader();
  resetGrok();
  process.env.XAI_API_KEY = 'xai-test';
  state.usageLog = [];
  state.audit = [];
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("a conversation in Grok's format", () => {
  it('carries the words, the tool calls and their results, and leaves out what is only Claude\'s', () => {
    const chat = toChat('Be brief.', [
      { role: 'user', content: 'وش عندي اليوم؟' },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'private', signature: 's' }, { type: 'text', text: 'أشوف.' }, { type: 'tool_use', id: 'toolu_1', name: 'today', input: { day: 'today' } }] as never },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: '3 meetings' }] }, { type: 'text', text: 'وبكرة؟' }] as never },
    ]);
    expect(chat).toEqual([
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: 'وش عندي اليوم؟' },
      { role: 'assistant', content: 'أشوف.', tool_calls: [{ id: 'toolu_1', type: 'function', function: { name: 'today', arguments: '{"day":"today"}' } }] },
      { role: 'tool', tool_call_id: 'toolu_1', content: '3 meetings' },
      { role: 'user', content: 'وبكرة؟' },
    ]);
    expect(JSON.stringify(chat)).not.toContain('private');
  });

  it('passes a picture on, and says plainly that a PDF could not be', () => {
    const [, user] = toChat('s', [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }, { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'JVBERi0=' } }, { type: 'text', text: 'وش هذا؟' }] as never }]);
    expect(user.content).toEqual([{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }, { type: 'text', text: expect.stringMatching(/PDF was attached.*cannot read it/) }, { type: 'text', text: 'وش هذا؟' }]);
    expect(JSON.stringify(user)).not.toContain('JVBERi0');
  });

  it("offers MAAI's own tools as functions and drops Anthropic's web tools", () => {
    const { functions, dropped } = toFunctions([{ name: 'add_reminder', description: 'Adds one', input_schema: { type: 'object', properties: {} } }, { type: 'web_search_20260209', name: 'web_search', max_uses: 5 }]);
    expect(functions).toEqual([{ type: 'function', function: { name: 'add_reminder', description: 'Adds one', parameters: { type: 'object', properties: {} } } }]);
    expect(dropped).toEqual(['web_search']);
  });

  it('finds the JSON in an answer wrapped in words or a code fence, and refuses what is not JSON', () => {
    expect(jsonIn(' {"a":1} ')).toBe('{"a":1}');
    expect(jsonIn('Here you go:\n```json\n{"a":[1,2]}\n```')).toBe('{"a":[1,2]}');
    expect(() => jsonIn('I cannot do that.')).toThrow(/format asked for/);
  });
});

describe('asking Grok', () => {
  it('uses the newest full chat model the key offers, and gives the answer back as text and tool calls', async () => {
    const calls = apis([], [grokSays({ content: 'تم', tool_calls: [{ id: 'call-1!', function: { name: 'add_reminder', arguments: '{"text":"اتصل"}' } }] })]);
    const answer = await grokAnswer({ system: 's', messages: [{ role: 'user', content: 'x' }], tools: [{ name: 'add_reminder', input_schema: { type: 'object' } }, { type: 'web_search_20260209', name: 'web_search' }] });
    expect(grokCalls(calls)[0].body).toMatchObject({ model: 'grok-4.7' });
    expect(String((grokCalls(calls)[0].body!.messages as { content: string }[])[0].content)).toMatch(/no web search/);
    expect(answer).toMatchObject({ model: 'grok-4.7', stop_reason: 'tool_use', usage: { input_tokens: 80, output_tokens: 12 } });
    expect(answer.content).toEqual([{ type: 'text', text: 'تم', citations: null }, { type: 'tool_use', id: 'call-1_', name: 'add_reminder', input: { text: 'اتصل' } }]);
  });

  it('asks for the schema as a strict format, and in words when that is refused', async () => {
    const schema = { type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'], additionalProperties: false };
    const calls = apis([], [() => ({ status: 400, body: { error: { message: 'response_format not supported' } } }), grokSays({ content: 'Sure: {"summary":"ok"}' })]);
    const answer = await grokAnswer({ system: 's', messages: [{ role: 'user', content: 'x' }], format: schema });
    const [first, second] = grokCalls(calls);
    expect(first.body!.response_format).toMatchObject({ type: 'json_schema', json_schema: { strict: true, schema } });
    expect(second.body!.response_format).toBeUndefined();
    expect(String((second.body!.messages as { content: string }[])[0].content)).toContain('"additionalProperties":false');
    expect(answer.content).toEqual([{ type: 'text', text: '{"summary":"ok"}', citations: null }]);
  });

  it('fails plainly on an error, an empty answer or no key', async () => {
    apis([], [() => ({ status: 401, body: { error: 'Incorrect API key' } })]);
    await expect(grokAnswer({ system: 's', messages: [{ role: 'user', content: 'x' }] })).rejects.toThrow(/Grok 401: Incorrect API key/);
    apis([], [grokSays({ content: '' })]);
    await expect(grokAnswer({ system: 's', messages: [{ role: 'user', content: 'x' }] })).rejects.toThrow(/nothing/);
    process.env.XAI_API_KEY = '';
    await expect(grokAnswer({ system: 's', messages: [{ role: 'user', content: 'x' }] })).rejects.toThrow(/No Grok key/);
  });
});

describe('Grok stands in when Claude is not working', () => {
  it('answers when Claude has no credit, then skips Claude for a while instead of failing first each time', async () => {
    const calls = apis([noCredit], [grokSays({ content: 'من Grok' })]);
    const first = await create(ask);
    expect(first).toMatchObject({ model: 'grok-4.7', content: [{ type: 'text', text: 'من Grok' }] });
    expect(claudeCalls(calls)).toHaveLength(1);
    expect(standInStatus()).toEqual({ configured: true, active: true, why: 'no credit', model: 'grok-4.7' });
    expect(state.audit[0].event).toMatch(/Claude is not working \(no credit\): Grok answers in its place/);
    await create(ask);
    await create(ask);
    expect(claudeCalls(calls)).toHaveLength(1); // not asked again while it is down
    expect(grokCalls(calls)).toHaveLength(3);
    expect(state.audit.filter((a) => /not working/.test(a.event))).toHaveLength(1); // said once
    // what it cost is counted under the same feature
    expect(state.usageLog[0]).toMatchObject({ purpose: 'chat', requests: 3 });
  });

  it('goes back to Claude once it works again, and says so', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const calls = apis([noCredit, claudeSays('من Claude')], [grokSays({ content: 'من Grok' })]);
    await create(ask);
    vi.setSystemTime(Date.now() + 31 * 60_000); // credit was added meanwhile
    expect((await create(ask)).model).toBe('claude-opus-5-5');
    expect(standInStatus()).toEqual({ configured: true, active: false });
    expect(state.audit[0].event).toMatch(/Claude is working again/);
    expect(claudeCalls(calls)).toHaveLength(2);
  });

  it('takes over for an outage, a rate limit and a refused key, and for any other error just that once', async () => {
    for (const fail of [claudeFails(401, 'authentication_error', 'invalid x-api-key'), claudeFails(529, 'overloaded_error', 'Overloaded'), claudeFails(429, 'rate_limit_error', 'slow down')]) {
      resetReader();
      apis([fail], [grokSays({ content: 'من Grok' })]);
      expect((await create(ask)).model).toBe('grok-4.7');
    }
    resetReader();
    // a request Claude turned down for its own reasons: Grok answers this one, and Claude is asked again next time
    const calls = apis([claudeFails(400, 'invalid_request_error', 'messages: roles must alternate'), claudeSays('من Claude')], [grokSays({ content: 'من Grok' })]);
    expect((await create(ask)).model).toBe('grok-4.7');
    expect(standInStatus()).toEqual({ configured: true, active: false }); // Claude is not marked as down for it
    expect((await create(ask)).model).toBe('claude-opus-5-5');
    expect(claudeCalls(calls)).toHaveLength(2);
    expect(grokCalls(calls)).toHaveLength(1);
  }, 30_000);

  it('never hands over the web-reading agents or a request marked as Claude-only', async () => {
    const calls = apis([noCredit], [grokSays({ content: 'x' })]);
    await expect(create({ ...ask, purpose: 'trading-news', reader: true, tools: [{ type: 'web_search_20260209', name: 'web_search', max_uses: 2 }] })).rejects.toThrow(/credit balance/);
    await expect(create({ ...ask, purpose: 'trading-decision', standIn: false })).rejects.toThrow(/credit balance/);
    expect(grokCalls(calls)).toHaveLength(0);
  });

  it('reports Claude\'s own error when the stand-in fails too, and does nothing without a Grok key', async () => {
    apis([noCredit], [() => ({ status: 500, body: { error: 'down' } })]);
    await expect(create(ask)).rejects.toThrow(/credit balance is too low/);
    resetReader();
    process.env.XAI_API_KEY = '';
    const calls = apis([noCredit], [grokSays({ content: 'x' })]);
    await expect(create(ask)).rejects.toThrow(/credit balance/);
    expect(calls.filter((x) => x.host === 'api.x.ai')).toHaveLength(0);
    expect(standInStatus()).toEqual({ configured: false, active: false });
  });

  it('gives the assistant its whole answer at once when the reply was to be written out as it came', async () => {
    apis([noCredit], [grokSays({ content: 'تم، سجّلت التذكير.' })]);
    const events: { type: string; text?: string }[] = [];
    const answer = await stream(ask, (e) => events.push(e));
    expect(answer.model).toBe('grok-4.7');
    expect(events).toEqual([{ type: 'text', text: 'تم، سجّلت التذكير.' }]);
  });
});
