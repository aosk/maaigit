import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, { MAAI_DATA_DIR: '/tmp/claude-0/board-data', MAAI_DATA_FILE: '/tmp/claude-0/board-data/store.json', MONITOR_API_KEY: '', ASANA_TOKEN: '', GMAIL_USER: '', GOOGLE_CALENDAR_ICS_URL: '' });
});

import { board, type Board } from './board';
import { createKey } from './bot';
import { resetMonitor } from './monitor';
import { resetBotLimits } from './routes/bot';
import { listen, raw } from './security/helpers';
import { createInnerApp, createOnlineSite } from './site';
import { state } from './store';
import { inDesk } from './trading/desk';
import { emit, resetTrading, trading } from './trading/store';

let site: Awaited<ReturnType<typeof listen>>;
let key = '';
beforeAll(async () => {
  site = await listen(createOnlineSite(createInnerApp(), { password: 'correct-horse-battery', secret: 'test-secret' }));
});
afterAll(() => site.close());
beforeEach(() => {
  state.bot = { commands: [] };
  state.proposals = [];
  key = createKey();
  resetBotLimits();
  resetMonitor();
  resetTrading();
  process.env.MONITOR_API_KEY = '';
});
const ask = (method: string, auth?: string) => raw(site.port, method, '/bot/v1/board', { headers: auth ? { authorization: `Bearer ${auth}` } : {} });

describe("the board for the bot's screen", () => {
  it('answers only the device key, and only to be read', async () => {
    expect((await ask('GET')).status).toBe(401);
    expect((await ask('GET', `maai_${'x'.repeat(43)}`)).status).toBe(401);
    expect((await ask('POST', key)).status).toBe(404);
    const res = await ask('GET', key);
    expect(res.status).toBe(200);
    const b = JSON.parse(res.body) as Board;
    expect(b.markets.map((m) => m.id)).toEqual(['sa', 'us', 'crypto']);
    expect(b.health.checks.find((c) => c.id === 'server')?.name).toBe('الخادم');
    expect(b.site).toEqual({ configured: false, ok: false, groups: [] });
  });

  it("shows each desk's agents where the app's picture shows them, without mixing desks", async () => {
    inDesk('crypto', () => {
      emit('agent.observation', 'news', 'خبر');
      emit('executor.heartbeat', 'executor', 'نبض');
      emit('user.question', 'user', 'سؤال خاص');
      emit('order.filled', 'executor', 'تم التنفيذ');
    });
    const { markets } = await board();
    expect(markets.find((m) => m.id === 'crypto')!.agents.events.map((e) => [e.stop, e.text])).toEqual([['news', 'خبر'], ['end', 'تم التنفيذ']]);
    expect(markets.find((m) => m.id === 'sa')!.agents.events).toEqual([]);
    expect(markets.find((m) => m.id === 'sa')!.agents.main.map((a) => a.id)).toEqual(['technical', 'news', 'decision', 'risk', 'executor']);
  });

  it('never carries what the user owns, or what a waiting card says', async () => {
    trading.books.paper.cash = 98_765.43;
    trading.books.paper.positions = [{ symbol: '2222', qty: 4321, avgCost: 27.77 }];
    state.proposals = [{ id: 'p1', status: 'pending', title: 'موعد سري' } as never];
    const b = await board();
    const text = JSON.stringify(b);
    expect(b.admin.waiting).toBe(1);
    expect(b.admin.keys).toEqual({ total: expect.any(Number), soon: expect.any(Number), urgent: expect.any(Number) });
    expect(b.admin.audit).toEqual({ today: expect.any(Number), refused: expect.any(Number) });
    // The day: the next prayer's name and time, and a count of what is left (the card's title must not be in it).
    expect(b.day.next).toEqual({ name: expect.stringMatching(/^(fajr|dhuhr|asr|maghrib|isha)$/), at: expect.stringMatching(/^\d{4}-/) });
    expect(b.day.events).toEqual({ left: expect.any(Number), nextAt: b.day.events.left ? expect.any(String) : null });
    for (const secret of ['98765.43', '4321', '27.77', 'موعد سري', 'positions', 'cash']) expect(text).not.toContain(secret);
  });

  it("shows the other site's numbers but leaves its lists of rows in the app", async () => {
    process.env.MONITOR_API_KEY = 'k';
    const reply = { visits: 12, visitors: [{ name: 'زائر معين' }], errors: { rate: 0.5 } };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(reply))));
    try {
      const b = await board();
      expect(b.site.ok).toBe(true);
      expect(b.site.groups.flatMap((g) => g.tiles.map((t) => [t.name, t.value]))).toEqual([['visits', '12'], ['rate', '0.5']]);
      expect(JSON.stringify(b)).not.toContain('زائر معين');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps the other site to a screenful', async () => {
    process.env.MONITOR_API_KEY = 'k';
    const group = (p: string) => Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`${p}${i}`, i]));
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ a: group('a'), b: group('b'), c: group('c') }))));
    try {
      expect((await board()).site.groups.map((g) => g.tiles.length)).toEqual([15, 9]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
