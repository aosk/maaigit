import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../ai/claude.js', async (original) => ({ ...(await original<typeof import('../ai/claude')>()), client: {}, create: vi.fn() }));

import { create } from '../ai/claude';
import { state } from '../store';
import { healthReport } from '../health';
import { resetSignals, signal } from '../signals';
import { ask, askReady, probeOther } from './ask';
import { models, otherCost, provider } from './provider';

const KEY = 'xai-test-key';
const person = { id: 'p1' } as never;
const question = { messages: [{ role: 'user', content: 'محتوى المنصة\n\nالسؤال: ما ناجز؟' }] };
const calls: { url: string; auth: string; key?: string; body?: { model: string; messages: { role: string; content: string }[] } }[] = [];
let answer: (url: string) => { status: number; body: unknown };

beforeEach(() => {
  calls.length = 0;
  resetSignals();
  process.env.JUSTICE_AI_KEY = KEY;
  delete process.env.JUSTICE_AI_URL;
  state.usageLog = [];
  state.justice.ask = { perDay: 30, monthlyUsd: 10, otherDailyUsd: 10, used: {}, model: 'grok-x' };
  answer = () => ({ status: 200, body: { choices: [{ message: { content: ' من غيره ' } }], usage: { prompt_tokens: 50, completion_tokens: 5 } } });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: { headers: Record<string, string>; body?: string }) => {
    calls.push({ url, auth: init.headers.authorization, key: init.headers['api-key'], body: init.body ? JSON.parse(init.body) : undefined });
    const a = answer(url);
    return new Response(JSON.stringify(a.body), { status: a.status });
  }));
  vi.mocked(create).mockReset().mockResolvedValue({ content: [{ type: 'text', text: 'من كلود' }] } as never);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  delete process.env.JUSTICE_AI_KEY;
  delete process.env.JUSTICE_AI_URL;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('whose key it is', () => {
  it('knows the usual services, takes an https address for any other, and says what is wrong', () => {
    const of = (key: string, url = '') => {
      Object.assign(process.env, { JUSTICE_AI_KEY: key, JUSTICE_AI_URL: url });
      return provider();
    };
    expect(of('')).toBeNull();
    expect(of('xai-1')?.url).toBe('https://api.x.ai/v1');
    expect(of('sk-proj-1')?.name).toBe('OpenAI');
    expect(of('sk-or-1')?.name).toBe('OpenRouter');
    expect(of('sk-ant-1')?.problem).toMatch(/Claude key/);
    expect(of('abc')?.problem).toMatch(/JUSTICE_AI_URL/);
    expect(of('abc', 'https://ai.example.com/v1/')).toEqual({ name: 'ai.example.com', url: 'https://ai.example.com/v1', typed: true });
    expect(of('abc', 'http://ai.example.com')?.problem).toMatch(/https/);
  });
  it('takes an Azure address in any form it is shown in, and sends the key as Azure wants it', async () => {
    process.env.JUSTICE_AI_KEY = 'azure-test-key';
    for (const [given, url, suggested] of [
      ['https://res.openai.azure.com/', 'https://res.openai.azure.com/openai/v1', undefined],
      ['https://res.services.ai.azure.com/openai/v1/', 'https://res.services.ai.azure.com/openai/v1', undefined],
      ['https://res.cognitiveservices.azure.com/openai/deployments/my-chat/chat/completions?api-version=2025-01-01-preview', 'https://res.cognitiveservices.azure.com/openai/v1', 'my-chat'],
    ]) {
      process.env.JUSTICE_AI_URL = given;
      expect(provider()).toMatchObject({ name: 'Azure', url, typed: true });
      expect(provider()?.suggested).toBe(suggested);
    }
    expect(await ask(person, question)).toBe('من غيره');
    expect(calls[0].url).toBe('https://res.cognitiveservices.azure.com/openai/v1/chat/completions');
    expect(calls[0].auth).toBeUndefined();
    expect(calls[0].key).toBe('azure-test-key');
    process.env.JUSTICE_AI_URL = 'https://openai.azure.com.evil.example/v1';
    expect(provider()?.name).toBe('openai.azure.com.evil.example');
  });
  it('lists the models that can hold a conversation', async () => {
    answer = () => ({ status: 200, body: { data: [{ id: 'models/b-chat' }, { id: 'a-chat' }, { id: 'text-embedding-1' }, { id: 'x-image' }, {}] } });
    expect(await models()).toEqual(['a-chat', 'b-chat']);
  });
});

describe('«افهم العدل» on another model', () => {
  it('is answered by it, under the same rules, without asking Claude or counting its cost', async () => {
    expect(await ask(person, question)).toBe('من غيره');
    expect(create).not.toHaveBeenCalled();
    expect(calls[0]).toMatchObject({ url: 'https://api.x.ai/v1/chat/completions', auth: `Bearer ${KEY}`, body: { model: 'grok-x' } });
    expect(calls[0].body?.messages[0]).toMatchObject({ role: 'system', content: expect.stringContaining('أجب فقط من محتوى المنصة') });
    expect(calls[0].body?.messages[1].content).toContain('ما ناجز؟');
    expect(state.justice.ask.other).toMatchObject({ questions: 1, input: 50, output: 5 });
    expect(state.usageLog).toEqual([]);
  });
  it('goes to Claude when it fails, and never keeps the key in the reason', async () => {
    answer = () => ({ status: 401, body: { error: { message: `Bad key ${KEY}` } } });
    expect(await ask(person, question)).toBe('من كلود');
    expect(state.justice.ask.otherFailure?.why).toBe('xAI (Grok) 401: Bad key …');
  });
  it('still answers past Claude\'s monthly amount, but then Claude does not step in', async () => {
    state.justice.ask.monthlyUsd = 0;
    expect(await ask(person, question)).toBe('من غيره');
    answer = () => ({ status: 500, body: {} });
    await expect(ask(person, question)).rejects.toMatchObject({ status: 502 });
    expect(create).not.toHaveBeenCalled();
  });
  it('stops at its dollars for the day, when Claude answers, and starts again the next day', async () => {
    state.justice.ask.model = 'gpt-6-luna';
    answer = () => ({ status: 200, body: { choices: [{ message: { content: 'من غيره' } }], usage: { prompt_tokens: 1_000_000, completion_tokens: 1_000_000 } } });
    expect(await ask(person, question)).toBe('من غيره');
    expect(state.justice.ask.other?.dayUsd).toBeCloseTo(0.72); // (0.1 + 0.5) and a fifth
    state.justice.ask.otherDailyUsd = 0.7;
    expect(await ask(person, question)).toBe('من كلود');
    expect(calls.length).toBe(1);
    expect(healthReport().checks.find((c) => c.id === 'platform-ai')).toMatchObject({ status: 'warn', detail: expect.stringContaining('$0.72 of $0.7 today') });
    state.justice.ask.monthlyUsd = 0;
    await expect(ask(person, question)).rejects.toMatchObject({ status: 429, message: expect.stringContaining('الغد') });
    expect(await ask(person, question, new Date(Date.now() + 86_400_000))).toBe('من غيره');
  });
  it('counts a model it does not know at the dearest price', () => {
    expect(otherCost('mine', 1e6, 0)).toBeCloseTo(6);
    expect(otherCost('GPT-5.4-mini', 1e6, 0)).toBeCloseTo(0.9);
  });
  it('keeps to the daily count', async () => {
    state.justice.ask.perDay = 1;
    await ask(person, question);
    await expect(ask(person, question)).rejects.toMatchObject({ status: 429 });
  });
  it('asks again without the length limit when the service does not know it', async () => {
    let first = true;
    const good = answer;
    answer = (url) => {
      if (!first) return good(url);
      first = false;
      return { status: 400, body: { error: { message: 'Unknown parameter: max_completion_tokens' } } };
    };
    expect(await ask(person, question)).toBe('من غيره');
    expect(calls[1].body).not.toHaveProperty('max_completion_tokens');
  });
  it('is watched: its stop and its recovery show in the health check, with no visitor asking', async () => {
    const check = () => healthReport().checks.find((c) => c.id === 'platform-ai')!;
    await probeOther();
    expect(check()).toMatchObject({ status: 'ok', detail: expect.stringContaining('grok-x (xAI (Grok))') });
    await probeOther(); // asked just now: left alone
    expect(calls.length).toBe(1);
    const good = answer;
    answer = () => ({ status: 403, body: { error: { message: 'Public access is disabled' } } });
    await probeOther(Date.now() + 7 * 3_600_000);
    expect(check()).toMatchObject({ status: 'fail', detail: expect.stringContaining('Public access is disabled'), fix: expect.stringContaining('network rules') });
    expect(state.justice.ask.otherFailure?.why).toContain('403');
    answer = good;
    await new Promise((r) => setTimeout(r, 5));
    await probeOther();
    expect(signal('platform-ai').failures).toBe(1);
    expect(check().status).toBe('ok');
    expect(state.justice.ask.otherFailure).toBeUndefined();
    delete process.env.JUSTICE_AI_KEY;
    expect(check().status).toBe('fail');
    delete state.justice.ask.model;
    expect(check().status).toBe('off');
    calls.length = 0;
    await probeOther();
    expect(calls).toEqual([]);
  });
  it('is Claude again once the key is taken away', async () => {
    delete process.env.JUSTICE_AI_KEY;
    expect(await ask(person, question)).toBe('من كلود');
    expect(calls).toEqual([]);
    expect(askReady()).toBe(true);
  });
});
