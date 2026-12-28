import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    MAAI_DATA_DIR: '/tmp/claude-0/trading-executor',
    MAAI_DATA_FILE: '/tmp/claude-0/trading-executor/store.json',
    MAAI_TRADING_FILE: '/tmp/claude-0/trading-executor/trading.json',
    MAAI_TRADING_QUOTES: 'sim',
  });
});

import type { TradeOrder } from '../../shared/trading';
import { reconcile } from './executor';
import { resetTrading, trading } from './store';

const NOW = new Date('2026-11-02T10:00:00Z');

// An acked live buy still in flight: it can spend up to qty × limit of the cash.
const inFlightBuy = (qty: number, limitPrice: number): TradeOrder => ({
  id: 'o1', decisionId: 'd', symbol: '2222', side: 'buy', qty, limitPrice, status: 'sent', mode: 'live',
  createdAt: NOW.toISOString(), expiresAt: new Date(NOW.getTime() + 3_600_000).toISOString(), filledQty: 0,
  ackedAt: NOW.toISOString(),
});

beforeEach(() => {
  resetTrading();
  trading.books.live.cash = 100_000; // capital 100,000 → cash tolerance 5,000
  trading.books.live.positions = [];
});

describe('reconcile checks the broker cash even while an order is in flight', () => {
  it('halts on a cash move far beyond what the pending order could explain', () => {
    trading.orders.push(inFlightBuy(10, 50)); // notional 500
    // Cash dropped by 50,000 — only 500 of it an in-flight order could explain.
    const { drift } = reconcile({ cash: 50_000, positions: [] }, NOW);
    expect(drift).toBe(true);
    expect(trading.halted).toBe(true);
    expect(trading.events.find((e) => e.type === 'position.drift')).toBeTruthy();
  });

  it('accepts a cash move the in-flight order fully explains', () => {
    trading.orders.push(inFlightBuy(10, 50)); // notional 500
    const { drift } = reconcile({ cash: 99_500, positions: [] }, NOW); // spent exactly 500 on the pending buy
    expect(drift).toBe(false);
    expect(trading.halted).toBe(false);
  });
});
