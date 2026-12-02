import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    MAAI_DATA_DIR: '/tmp/claude-0/trading-style',
    MAAI_DATA_FILE: '/tmp/claude-0/trading-style/store.json',
    MAAI_TRADING_FILE: '/tmp/claude-0/trading-style/trading.json',
    MAAI_TRADING_QUOTES: 'sim',
    MAAI_PASSWORD: '',
  });
});

const create = vi.hoisted(() => vi.fn());
vi.mock('../ai/claude.js', async (original) => ({ ...(await original<typeof import('../ai/claude')>()), client: {}, create }));

import { decisionRound, lastDecisionRecord, technicalRound, type Decision } from './agents';
import { challengeBuys } from './challenge';
import { inDesk } from './desk';
import { tradingView } from './engine';
import { refreshQuotes, resetQuotes } from './market';
import { resetTrading, trading } from './store';
import { createInnerApp } from '../site';
import { listen } from '../security/helpers';
import { newsEveryNow, styleNow, stylePrompt, takePctNow } from './style';

/** Sunday 1 November 2026, 11:00 Riyadh: Tadawul open. */
const SUN = new Date('2026-11-01T08:00:00Z');
const reply = (value: unknown) => ({ model: 'test', content: [{ type: 'text', text: JSON.stringify(value) }] });

beforeEach(async () => {
  create.mockReset();
  resetTrading();
  for (const desk of ['us', 'crypto'] as const) inDesk(desk, () => resetTrading());
  resetQuotes();
  await refreshQuotes(SUN);
});

describe('the trading style', () => {
  it('is balanced unless the user chose another, also for a desk saved before styles existed', () => {
    expect(styleNow()).toBe('balanced');
    delete trading.style;
    expect(styleNow()).toBe('balanced');
    expect(tradingView(SUN)).toMatchObject({ style: 'balanced', takePct: 8 });
    for (const desk of ['us', 'crypto'] as const) expect(inDesk(desk, () => styleNow())).toBe('balanced');
  });

  it('sets where profit is taken and how often the news is read, per desk', () => {
    const at = (style: typeof trading.style) => ((trading.style = style), [takePctNow(), newsEveryNow() / 60_000]);
    expect(at('conservative')).toEqual([6, 60]);
    expect(at('balanced')).toEqual([8, 60]);
    expect(at('aggressive')).toEqual([10, 30]);
    expect(inDesk('crypto', () => ((trading.style = 'aggressive'), takePctNow()))).toBe(20);
  });

  it('tells the decision agent what the style changes, and nothing when it is conservative', async () => {
    const system = async () => {
      create.mockResolvedValue(reply({ summary: 's', decisions: [] }));
      await decisionRound(technicalRound(SUN), [], 200, SUN);
      return (create.mock.calls.at(-1)![0] as { system: string }).system;
    };
    trading.style = 'conservative';
    expect(stylePrompt()).toBe('');
    const plain = await system();
    expect(plain).toContain('most rounds should propose nothing');
    const version = lastDecisionRecord().promptVersion;

    trading.style = 'balanced';
    const balanced = await system();
    expect(balanced.startsWith(plain)).toBe(true); // the desk's rules are all still there
    expect(balanced).toMatch(/BALANCED trading style[\s\S]*at up to half the per-order limit[\s\S]*Take profit around \+8%/);
    expect(balanced).toContain('The stop-loss, the risk gate, the calendar rules and the user\'s instructions are unchanged.');
    expect(lastDecisionRecord().promptVersion).toBe(`${version}-bal`); // a decision can be tied to the style that made it

    trading.style = 'aggressive';
    expect(await system()).toMatch(/AGGRESSIVE trading style[\s\S]*at up to the full per-order limit[\s\S]*Take profit around \+10%/);
  });

  it('reads more stocks as a buy in the bolder styles, and never fewer as a sell', () => {
    const count = (style: typeof trading.style) => {
      trading.style = style;
      const reads = technicalRound(SUN);
      return { buy: reads.filter((r) => r.signal === 'buy').length, sell: reads.filter((r) => r.signal === 'sell').length, reads };
    };
    const c = count('conservative');
    const b = count('balanced');
    const a = count('aggressive');
    expect(b.buy).toBeGreaterThanOrEqual(c.buy);
    expect(a.buy).toBeGreaterThanOrEqual(b.buy);
    expect([b.sell, a.sell]).toEqual([c.sell, c.sell]);
    // exactly the readings at or above each style's score
    expect(c.buy).toBe(c.reads.filter((r) => r.score >= 0.5).length);
    expect(b.buy).toBe(b.reads.filter((r) => r.score >= 0.4).length);
    expect(a.buy).toBe(a.reads.filter((r) => r.score >= 0.3).length);
  });

  it('lets the second opinion refuse (conservative), only halve (balanced), or not be asked (aggressive)', async () => {
    const big: Decision = { id: 'b1', symbol: '2222', side: 'buy', qty: 300, limitPrice: 27, confidence: 0.8, rationale: 't' };
    const ask = async (style: typeof trading.style) => {
      trading.style = style;
      trading.decider = 'claude';
      create.mockClear();
      create.mockResolvedValue(reply({ rulings: [{ id: 'b1', ruling: 'reject', reason: 'السعر متمدد' }] }));
      return { out: await challengeBuys([big], { reads: [], news: [] }, SUN), asked: create.mock.calls.length };
    };
    expect(await ask('conservative')).toEqual({ out: [], asked: 1 });
    const balanced = await ask('balanced');
    expect(balanced.asked).toBe(1);
    expect(balanced.out).toMatchObject([{ id: 'b1', qty: 150 }]);
    expect(await ask('aggressive')).toEqual({ out: [big], asked: 0 });
  });

  it('is changed from the desk settings, per desk, and refuses a style that is not one', async () => {
    const site = await listen(createInnerApp());
    const put = (body: unknown, market = '') => fetch(`http://127.0.0.1:${site.port}/api/trading/style${market}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    try {
      const res = await put({ style: 'aggressive' });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ style: 'aggressive', takePct: 10 });
      expect(trading.events.at(-1)!.text).toBe('أسلوب التداول: جريء');
      expect((await put({ style: 'reckless' })).status).toBe(400);
      expect((await put({})).status).toBe(400);
      expect(styleNow()).toBe('aggressive');
      // the other desks keep their own
      expect(inDesk('us', () => styleNow())).toBe('balanced');
    } finally {
      await site.close();
    }
  });
});
