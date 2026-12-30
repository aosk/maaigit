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
  ask(text: unknown, from: string, steps?: unknown): Promise<Out>;
}
const { createUltron, directOrder } = vm.runInNewContext(`${block}\n({ createUltron, directOrder });`, { encodeURIComponent, RegExp, JSON, Object, Array, Promise, String, Boolean, Math }) as { createUltron: (io: Record<string, unknown>) => Ultron; directOrder: (text: unknown) => null | { do: string; value: string } };

const TOOLS = [{ name: 'open_app', on: true }];
function make() {
  const pc = { installed: true, port: 0, frozen: false, tools: TOOLS as { name: string; on: boolean }[], now: 1_000_000, n: 0 };
  const reply = vi.fn(async (_port: number, _body: { conversation_id: string; messages: { content: string }[] }): Promise<unknown> => ({ text: 'تم', draft_pending: false }));
  const start = vi.fn(async () => {});
  const stop = vi.fn(async () => void (pc.port = 0));
  const doStep = vi.fn(async (step: { do: string; value: string }) => ({ text: `${step.do}: ${step.value}`, sure: step.do !== 'file' }));
  const understand = vi.fn(async (_: string): Promise<unknown> => null);
  const ultron = createUltron({
    doStep, understand, frozen: () => pc.frozen,
    now: () => pc.now, id: () => `id${++pc.n}`, why: (e: Error) => e.message, installed: () => pc.installed, reply, start, stop,
    get: async (port: number) => {
      if (port !== pc.port) throw new Error('refused');
      return pc.tools;
    },
  });
  return { pc, ultron, reply, start, stop, doStep, understand };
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
    expect(await ultron.ask('رتب سطح المكتب', 'site')).toMatchObject({ ok: false, refused: true });
    expect(reply).not.toHaveBeenCalled();
  });

  it('gives it one order at a time, each in a conversation of its own', async () => {
    const { pc, ultron, reply } = make();
    pc.port = 8000;
    let finish = (_: unknown) => {};
    reply.mockImplementationOnce(() => new Promise((r) => (finish = r)));
    const first = ultron.ask(' رتب سطح المكتب ', 'site');
    expect(await ultron.ask('ثاني', 'site')).toMatchObject({ ok: false, refused: true });
    await vi.waitFor(() => expect(reply).toHaveBeenCalled());
    expect(ultron.view()).toMatchObject({ busy: true, log: [{ text: 'رتب سطح المكتب', ok: null }] });
    finish({ text: 'فتحتها', draft_pending: false });
    expect(await first).toEqual({ ok: true, output: 'فتحتها', answered: true });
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

describe('device bot: orders it does by itself', () => {
  const q = (text: string) => {
    const d = directOrder(text);
    return d && `${d.do}|${d.value}`;
  };

  it('plays and searches, in Arabic and English, keeping the user’s own words', () => {
    expect(q('شغّل محمد عبده')).toBe('play|محمد عبده');
    expect(q('افتح يوتيوب وشغل أغنية محمد عبده')).toBe('play|أغنية محمد عبده');
    expect(q('افتح يYouTube وشغل أغنية محمد عبده')).toBe('play|أغنية محمد عبده');
    expect(q('Open YouTube Search music “Mohammed’s abdou”')).toBe('youtube|music Mohammed’s abdou');
    expect(q('play Hello on youtube')).toBe('play|Hello');
    expect(q('ابحث في يوتيوب عن طبخ كبسة')).toBe('youtube|طبخ كبسة');
    expect(q('ابحث عن طقس الرياض')).toBe('search|طقس الرياض');
    expect(q('ابحث عن الأهلي في قوقل')).toBe('search|الأهلي');
    expect(q('search google for محمد عبده')).toBe('search|محمد عبده');
    expect(q('Open google Search YouTube Start music')).toBe('search|YouTube Start music');
    expect(q('ابحث عن a&q=b #x')).toBe('search|a&q=b #x');
  });

  it('opens a site or one of two programs', () => {
    for (const t of ['افتح يوتيوب', 'لو سمحت افتح اليوتيوب', 'open youtube.com', 'Open YouTube please']) expect(q(t), t).toBe('youtube|');
    expect(q('افتح قوقل')).toBe('site|https://www.google.com/');
    expect(q('افتح example.com')).toBe('site|https://example.com');
    expect(q('open https://Example.com/Path?A=1')).toBe('site|https://Example.com/Path?A=1');
    expect(q('افتح منصة ناجز')).toBe('site|https://najiz.sa/');
    expect(q('افتح المفكرة')).toBe('app|notepad');
    expect(q('شغل الحاسبة')).toBe('app|calculator');
  });

  it('leaves everything else to Ultron', () => {
    for (const t of ['', null, 'وش تقدر تسوي؟', 'لا تفتح يوتيوب', 'افتح report.pdf', 'open setup.exe', 'شغل الواي فاي', 'شغل الكاميرا', 'play pilot mode', 'ابحث عن ملف العقد', 'search my email', 'سكر المفكرة', 'what is youtube', 'افتح file:///c:/x', 'open javascript:alert(1)', 'افتح الباب', 'x'.repeat(300)]) expect(directOrder(t), String(t)).toBeNull();
  });

  it('does the steps MAAI sent, stops at the first that fails, and says done only when seen', async () => {
    const { ultron, reply, doStep, understand } = make();
    expect(await ultron.ask('ودي أسمع شي', 'site', [{ do: 'play', value: 'محمد عبده' }, { do: 'media', value: 'volume_up' }])).toEqual({ ok: true, output: 'play: محمد عبده\nmedia: volume_up' });
    expect(await ultron.ask('افتح العقد', 'site', [{ do: 'file', value: 'العقد' }])).toEqual({ ok: true, output: 'file: العقد', answered: true });
    doStep.mockRejectedValueOnce(new Error('ما ظهرت'));
    expect(await ultron.ask('x', 'site', [{ do: 'play', value: 'a' }, { do: 'play', value: 'b' }])).toEqual({ ok: false, output: 'ما تم: ما ظهرت' });
    expect(doStep).toHaveBeenCalledTimes(4);
    expect(understand).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
  });

  it('asks MAAI what an order typed at the laptop means, unless its own rules know it', async () => {
    const { ultron, doStep, understand } = make();
    await ultron.ask('شغل محمد عبده', 'panel');
    expect(understand).not.toHaveBeenCalled();
    understand.mockResolvedValueOnce({ steps: [{ do: 'play', value: 'فيروز' }], say: '' });
    expect(await ultron.ask('ودي بشي رايق', 'panel')).toEqual({ ok: true, output: 'play: فيروز' });
    understand.mockResolvedValueOnce({ steps: [], say: 'أي ملف؟' });
    expect(await ultron.ask('افتح الملف', 'panel')).toEqual({ ok: true, output: 'أي ملف؟', answered: true });
    expect(doStep).toHaveBeenCalledTimes(2);
    understand.mockRejectedValueOnce(new Error('offline'));
    expect(await ultron.ask('رتب سطح المكتب', 'panel')).toMatchObject({ ok: false, refused: true });
    expect(ultron.view().log[0].ok).toBe(false);
  });

  it('gives Ultron the words when the user named it', async () => {
    const { pc, ultron, reply, doStep } = make();
    pc.port = 8000;
    await ultron.ask('خل الترون يقول الوقت', 'site', [{ do: 'ultron', value: 'الوقت' }]);
    expect(reply).toHaveBeenCalledTimes(1);
    expect(doStep).not.toHaveBeenCalled();
  });

  it('starts only programs from its own list, with fixed words', () => {
    const body = /async function doStep\(step\) \{[\s\S]*?\n\}\n/.exec(source)?.[0] ?? '';
    expect(body.match(/runTool\(|spawn\(/g)).toHaveLength(3);
    expect(body).toContain("runTool('cmd.exe', ['/d', '/c', 'start', '', app.start])");
    expect(body).not.toMatch(/runTool\([^)]*value/);
    expect(source).toMatch(/openInFront[\s\S]{0,700}--user-data-dir=\$\{PANEL_PROFILE\}/);
  });

  it('does nothing on a frozen screen', async () => {
    const { pc, ultron, reply, doStep } = make();
    pc.port = 8000;
    pc.frozen = true;
    for (const t of ['افتح يوتيوب', 'رتب سطح المكتب']) expect(await ultron.ask(t, 'site')).toMatchObject({ ok: false, refused: true });
    expect(doStep).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
  });
});
