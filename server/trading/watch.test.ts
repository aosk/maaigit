import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    MAAI_DATA_DIR: '/tmp/claude-0/trading-watch',
    MAAI_DATA_FILE: '/tmp/claude-0/trading-watch/store.json',
    MAAI_TRADING_FILE: '/tmp/claude-0/trading-watch/trading.json',
    MAAI_TRADING_QUOTES: 'sim',
  });
});

import { inDesk } from './desk';
import { gate, tradingView } from './engine';
import { refreshQuotes, resetQuotes } from './market';
import { resetTrading, trading } from './store';
import { UNIVERSE } from './tadawul';
import { measure, watchRound, watchView } from './watch';

/** Monday 2 November 2026, 11:00 New York: the US market is open. */
const MON = new Date('2026-11-02T16:00:00Z');
const us = <T>(run: () => T) => inDesk('us', run);

beforeEach(async () => {
  await us(async () => {
    resetTrading();
    resetQuotes();
    await refreshQuotes(MON);
  });
});

describe('what a desk only watches', () => {
  it('measures the day, the year so far and last year from the closes, in price only', () => {
    const bars = {
      days: ['2024-12-31', '2025-06-30', '2025-12-31', '2026-06-30', '2026-11-27', '2026-11-30'],
      closes: [100, 120, 140.7, 150, 160, 154.77],
      volumes: [0, 0, 0, 0, 0, 0],
    };
    expect(measure(bars, '2026-12-01')).toEqual({ price: 154.77, asOf: '2026-11-30', dayPct: -3.27, ytdPct: 10, lastYearPct: 40.7, lastYear: 2025 });
    // too little history says so by leaving the number out, not by guessing
    expect(measure({ days: ['2026-11-30'], closes: [50], volumes: [0] }, '2026-12-01')).toEqual({ price: 50, asOf: '2026-11-30', dayPct: undefined, ytdPct: undefined, lastYearPct: undefined, lastYear: 2025 });
    expect(measure({ days: [], closes: [], volumes: [] }, '2026-12-01')).toEqual({});
  });

  it('shows the two London funds on the US desk only, read once a trading day', async () => {
    await us(async () => {
      expect(watchView().map((w) => [w.symbol, w.exchange, w.price])).toEqual([['ISDE', 'London', undefined], ['ISWD', 'London', undefined]]);
      await watchRound(MON);
      const first = watchView();
      expect(first.every((w) => typeof w.price === 'number' && w.asOf && typeof w.ytdPct === 'number')).toBe(true);
      expect(tradingView(MON).watch).toEqual(first);
      const day = trading.watch!.lastDay;
      await watchRound(new Date(MON.getTime() + 3_600_000));
      expect(trading.watch!.lastDay).toBe(day);
    });
    expect(watchView()).toEqual([]); // the Saudi desk watches nothing
    expect(inDesk('crypto', () => watchView())).toEqual([]);
  });

  it('is never tradable: not in the agents\' list, and the risk gate refuses an order for it', async () => {
    await us(async () => {
      await watchRound(MON);
      expect(UNIVERSE.some((i) => i.symbol === 'ISDE' || i.symbol === 'ISWD')).toBe(false);
      expect(tradingView(MON).universe.some((i) => i.symbol === 'ISDE' || i.symbol === 'ISWD')).toBe(false);
      for (const side of ['buy', 'sell'] as const) {
        const out = gate({ id: `w-${side}`, symbol: 'ISDE', side, qty: 1, limitPrice: 20, confidence: 0.9, rationale: 't' }, MON);
        expect(out.verdict).toBe('veto');
        expect(out.reasons[0]).toMatch(/not in the list/);
      }
      expect(trading.orders).toHaveLength(0);
    });
  });
});
