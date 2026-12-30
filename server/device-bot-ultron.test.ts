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
const { createUltron, directOrder } = vm.runInNewContext(`${block}\n({ createUltron, directOrder });`, { encodeURIComponent, RegExp, JSON, Object, Array, Promise, String, Boolean, Math }) as { createUltron: (io: Record<string, unknown>) => Ultron; directOrder: (text: unknown) => null | { url?: string; program?: string; say: string } };

const TOOLS = [{ name: 'open_app', on: true }];
function make() {
  const pc = { installed: true, port: 0, frozen: false, tools: TOOLS as { name: string; on: boolean }[], now: 1_000_000, n: 0 };
  const reply = vi.fn(async (_port: number, _body: { conversation_id: string; messages: { content: string }[] }): Promise<unknown> => ({ text: 'تم', draft_pending: false }));
  const start = vi.fn(async () => {});
  const stop = vi.fn(async () => void (pc.port = 0));
  const open = vi.fn(async (_: { url?: string; program?: string }) => {});
  const ultron = createUltron({
    open, frozen: () => pc.frozen,
    now: () => pc.now, id: () => `id${++pc.n}`, why: (e: Error) => e.message, installed: () => pc.installed, reply, start, stop,
    get: async (port: number) => {
      if (port !== pc.port) throw new Error('refused');
      return pc.tools;
    },
  });
  return { pc, ultron, reply, start, stop, open };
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
    const first = ultron.ask(' رتب سطح المكتب ', 'panel');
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
    if (!d?.url) return d;
    const u = new URL(d.url);
    return `${u.hostname}|${u.searchParams.get('search_query') ?? u.searchParams.get('q') ?? ''}`;
  };
  const yt = 'www.youtube.com|';
  const gg = 'www.google.com|';

  it('plays and searches, in Arabic and English, keeping the user’s own words', () => {
    expect(q('شغّل محمد عبده')).toBe(`${yt}محمد عبده`);
    expect(q('افتح يوتيوب وشغل أغنية محمد عبده')).toBe(`${yt}أغنية محمد عبده`);
    expect(q('افتح يYouTube وشغل أغنية محمد عبده')).toBe(`${yt}أغنية محمد عبده`);
    expect(q('Open YouTube Search music “Mohammed’s abdou”')).toBe(`${yt}music Mohammed’s abdou`);
    expect(q('play Hello on youtube')).toBe(`${yt}Hello`);
    expect(q('ابحث في يوتيوب عن طبخ كبسة')).toBe(`${yt}طبخ كبسة`);
    expect(q('ابحث عن طقس الرياض')).toBe(`${gg}طقس الرياض`);
    expect(q('ابحث عن الأهلي في قوقل')).toBe(`${gg}الأهلي`);
    expect(q('search google for محمد عبده')).toBe(`${gg}محمد عبده`);
    expect(q('Open google Search YouTube Start music')).toBe(`${gg}YouTube Start music`);
    expect(q('ابحث عن a&q=b #x')).toBe(`${gg}a&q=b #x`);
  });

  it('opens a site or one of two programs', () => {
    for (const t of ['افتح يوتيوب', 'لو سمحت افتح اليوتيوب', 'open youtube.com', 'Open YouTube please']) expect(q(t), t).toBe(yt);
    expect(q('افتح قوقل')).toBe(gg);
    expect(directOrder('افتح example.com')?.url).toBe('https://example.com');
    expect(directOrder('open https://Example.com/Path?A=1')?.url).toBe('https://Example.com/Path?A=1');
    expect(directOrder('افتح منصة ناجز')?.url).toBe('https://najiz.sa/');
    expect(directOrder('افتح المفكرة')?.program).toBe('notepad');
    expect(directOrder('شغل الحاسبة')?.program).toBe('calculator');
    expect(directOrder('open notepad')?.program).toBe('notepad');
  });

  it('leaves everything else to Ultron', () => {
    for (const t of ['', null, 'وش تقدر تسوي؟', 'لا تفتح يوتيوب', 'افتح report.pdf', 'open setup.exe', 'شغل الواي فاي', 'شغل الكاميرا', 'play pilot mode', 'ابحث عن ملف العقد', 'search my email', 'سكر المفكرة', 'what is youtube', 'افتح file:///c:/x', 'open javascript:alert(1)', 'افتح الباب', 'x'.repeat(300)]) expect(directOrder(t), String(t)).toBeNull();
  });

  it('does them with Ultron stopped or busy, and says done only when it opened', async () => {
    const { ultron, reply, open } = make();
    expect(await ultron.ask('شغل محمد عبده', 'site')).toEqual({ ok: true, output: 'فتحت نتائج يوتيوب عن: محمد عبده' });
    expect(open).toHaveBeenCalledTimes(1);
    open.mockRejectedValueOnce(new Error('no browser'));
    expect(await ultron.ask('افتح يوتيوب', 'site')).toEqual({ ok: false, output: 'ما انفتح: no browser' });
    expect(reply).not.toHaveBeenCalled();
    expect(ultron.view().log).toHaveLength(2);
  });

  it('never asks Windows to hide what it opens, and opens pages from the panel’s own browser', () => {
    const body = (name: string) => new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}\\n`).exec(source)?.[0] ?? '';
    for (const name of ['openInFront', 'openWithDefault', 'openProgram']) {
      expect(body(name), name).toContain('spawn(');
      expect(body(name), name).not.toContain('windowsHide: true');
    }
    expect(body('openInFront')).toContain('--user-data-dir=${PANEL_PROFILE}');
    expect(source).toContain('openInFront(checkOpenUrl(order.url))');
  });

  it('does nothing on a frozen screen', async () => {
    const { pc, ultron, reply, open } = make();
    pc.port = 8000;
    pc.frozen = true;
    for (const t of ['افتح يوتيوب', 'رتب سطح المكتب']) expect(await ultron.ask(t, 'site')).toMatchObject({ ok: false, refused: true });
    expect(open).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
  });
});
