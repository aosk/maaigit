import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    MAAI_DATA_DIR: '/tmp/claude-0/trading-review',
    MAAI_DATA_FILE: '/tmp/claude-0/trading-review/store.json',
    MAAI_TRADING_FILE: '/tmp/claude-0/trading-review/trading.json',
    MAAI_TRADING_QUOTES: 'sim',
  });
});

import type { TradeOrder } from '../../shared/trading';
import { weekStats } from './review';
import { emit, resetTrading, trading } from './store';

const order = (id: string, symbol: string, side: 'buy' | 'sell'): TradeOrder => ({
  id, decisionId: 'd', symbol, side, qty: 100, limitPrice: 10, status: 'filled', mode: 'live',
  createdAt: new Date().toISOString(), expiresAt: new Date().toISOString(), filledQty: 100,
});

beforeEach(() => resetTrading());

describe('weekStats counts a partially-filled order once', () => {
  it('a sell filled in three reports is one closed trade, not three', () => {
    trading.orders.push(order('o1', '2222', 'sell'));
    for (const p of [100, 100, 100]) emit('order.filled', 'executor', 'fill', { data: { orderId: 'o1', profit: p } });
    const s = weekStats();
    expect(s.filled).toBe(1); // one order filled, not three fill events
    expect(s.closed).toBe(1);
    expect(s.wins).toBe(1);
    expect(s.losses).toBe(0);
    expect(s.realized).toBe(300); // the incremental profits still total correctly
    expect(s.bestSymbol).toBe('2222');
    expect(s.worstSymbol).toBeUndefined();
  });

  it('still counts two different closed orders as two', () => {
    trading.orders.push(order('o1', '2222', 'sell'), order('o2', '1120', 'sell'));
    emit('order.filled', 'executor', 'fill', { data: { orderId: 'o1', profit: 50 } });
    emit('order.filled', 'executor', 'fill', { data: { orderId: 'o1', profit: 50 } });
    emit('order.filled', 'executor', 'fill', { data: { orderId: 'o2', profit: -40 } });
    const s = weekStats();
    expect(s.filled).toBe(2);
    expect(s.closed).toBe(2);
    expect(s.wins).toBe(1);
    expect(s.losses).toBe(1);
    expect(s.realized).toBe(60);
    expect(s.bestSymbol).toBe('2222');
    expect(s.worstSymbol).toBe('1120');
  });
});
