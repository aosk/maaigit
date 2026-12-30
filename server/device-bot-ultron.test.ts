import fs from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

// The bot is one file, so what it does with Ultron is run from the block between the ULTRON markers.
const source = fs.readFileSync(new URL('../device-bot/bot.mjs', import.meta.url), 'utf8');
const block = /\/\/ ULTRON-START[^\n]*\n([\s\S]*?)\/\/ ULTRON-END/.exec(source)?.[1] ?? '';
interface Out { ok: boolean; output: string; refused?: boolean }
interface Ultron {
  check(): Promise<void>;
  view(): { state: string; mouse: boolean; problem: string; busy: boolean; log: { text: string; from: string; ok: boolean | null; output: string }[] };
  start(): Promise<string>;
  stop(): Promise<string>;
  ask(text: unknown, from: string): Promise<Out>;
}
const createUltron = vm.runInNewContext(`${block}\ncreateUltron;`, { JSON, Object, Array, Promise, String, Boolean, Math }) as (io: Record<string, unknown>) => Ultron;

const TOOLS = [{ name: 'open_app', on: true }];
function make() {
  const pc = { installed: true, port: 0, tools: TOOLS as { name: string; on: boolean }[], now: 1_000_000, n: 0 };
  const reply = vi.fn(async (_port: number, _body: { conversation_id: string; messages: { content: string }[] }): Promise<unknown> => ({ text: 'تم', draft_pending: false }));
  const start = vi.fn(async () => {});
  const stop = vi.fn(async () => void (pc.port = 0));
  const ultron = createUltron({
    now: () => pc.now, id: () => `id${++pc.n}`, why: (e: Error) => e.message, installed: () => pc.installed, reply, start, stop,
    get: async (port: number) => {
      if (port !== pc.port) throw new Error('refused');
      return pc.tools;
    },
  });
  return { pc, ultron, reply, start, stop };
}

describe('device bot: Ultron', () => {
  it('knows it is missing, stopped, starting and running, on whatever port it took', async () => {
    const { pc, ultron, start } = make();
    pc.installed = false;
    await ultron.check();
    expect(ultron.view().state).toBe('none');
    expect(await ultron.start()).not.toBe('');
    expect(start).not.toHaveBeenCalled();
    pc.installed = true;
    expect(await ultron.start()).toBe('');
    expect(ultron.view().state).toBe('starting');
    expect(await ultron.start()).not.toBe(''); // never twice
    expect(start).toHaveBeenCalledTimes(1);
    pc.port = 8003;
    await ultron.check();
    expect(ultron.view()).toMatchObject({ state: 'on', mouse: false });
    expect(await ultron.stop()).toBe('');
    expect(ultron.view().state).toBe('off');
  });

  it('says so when it does not come up in four minutes', async () => {
    const { pc, ultron } = make();
    await ultron.start();
    pc.now += 5 * 60_000;
    await ultron.check();
    expect(ultron.view()).toMatchObject({ state: 'off', problem: expect.stringContaining('٤ دقايق') });
  });

  it('does not take another program on the port for Ultron', async () => {
    const { pc, ultron, reply } = make();
    pc.port = 8000;
    pc.tools = [{ name: 'something', on: true }];
    expect(await ultron.ask('افتح المفكرة', 'site')).toMatchObject({ ok: false, refused: true });
    expect(reply).not.toHaveBeenCalled();
  });

  it('gives it one order at a time, each in a conversation of its own', async () => {
    const { pc, ultron, reply } = make();
    pc.port = 8000;
    let finish = (_: unknown) => {};
    reply.mockImplementationOnce(() => new Promise((r) => (finish = r)));
    const first = ultron.ask(' افتح المفكرة ', 'panel');
    expect(await ultron.ask('ثاني', 'site')).toMatchObject({ ok: false, refused: true });
    await vi.waitFor(() => expect(reply).toHaveBeenCalled());
    expect(ultron.view()).toMatchObject({ busy: true, log: [{ text: 'افتح المفكرة', ok: null }] });
    finish({ text: 'فتحتها', draft_pending: false });
    expect(await first).toEqual({ ok: true, output: 'فتحتها' });
    await ultron.ask('yes', 'site');
    const ids = reply.mock.calls.map(([, body]) => body.conversation_id);
    expect(new Set(ids).size).toBe(2);
    expect(reply.mock.calls.every(([, body]) => body.messages.length === 1)).toBe(true);
    expect(ultron.view().busy).toBe(false);
  });

  it('says an action that needs a yes was not done', async () => {
    const { pc, ultron, reply } = make();
    pc.port = 8000;
    reply.mockResolvedValueOnce({ text: 'Say yes to shut down.', draft_pending: true });
    const out = await ultron.ask('shut down', 'site');
    expect(out.ok).toBe(false);
    expect(out.output).toMatch(/^ما تنفّذ/);
  });

  it('gives it nothing while it has the mouse, even when that changed since the last look', async () => {
    const { pc, ultron, reply } = make();
    pc.port = 8000;
    await ultron.check();
    pc.tools = [...TOOLS, { name: 'desktop_click', on: true }];
    expect(await ultron.ask('اضغط ارسال', 'site')).toMatchObject({ ok: false, refused: true });
    expect(reply).not.toHaveBeenCalled();
    expect(ultron.view().mouse).toBe(true);
  });

  it('refuses an empty or endless order, and passes a failure on in words', async () => {
    const { pc, ultron, reply } = make();
    pc.port = 8000;
    for (const bad of ['', '  ', 'x'.repeat(1001), 7, null]) expect(await ultron.ask(bad, 'site')).toMatchObject({ ok: false, refused: true });
    reply.mockRejectedValueOnce(new Error('no brain'));
    expect(await ultron.ask('hi', 'site')).toEqual({ ok: false, output: 'ما وصل رد من Ultron: no brain' });
  });

  it('is started without the mouse and without the bot’s own keys', () => {
    expect(source).toMatch(/!envNames\.has\(name\)/);
    expect(source).toContain("ULTRON_DISABLE_DESKTOP_CONTROL: '1'");
    expect(source.match(/env: ultronEnv\(\)/g)).toHaveLength(2);
  });
});
