import { describe, expect, it } from 'vitest';
import type { TradeEvent } from '../../../shared/trading';
import { CX, CY, MAIN, RI, at, riyadhDay, stopOf } from './orbit';

const event = (actor: TradeEvent['actor'], type: TradeEvent['type']): TradeEvent => ({ id: 1, ts: '2026-01-01T10:00:00Z', type, actor, text: '' });

describe('stopOf', () => {
  it('shows each agent on the route at its own stop', () => {
    expect(stopOf(event('technical', 'agent.observation'))).toBe('technical');
    expect(stopOf(event('risk', 'risk.verdict'))).toBe('risk');
    expect(stopOf(event('executor', 'order.sent'))).toBe('executor');
  });

  it('ends the trip on a filled order and ignores heartbeats and everyone off the route', () => {
    expect(stopOf(event('executor', 'order.filled'))).toBe('end');
    expect(stopOf(event('executor', 'executor.heartbeat'))).toBeUndefined();
    expect(stopOf(event('system', 'system.halted'))).toBeUndefined();
  });
});

describe('the ring', () => {
  it('places points around the centre', () => {
    expect(at(0, RI)).toEqual({ x: CX + RI, y: CY });
    expect(MAIN.map((n) => n.id)).toEqual(['technical', 'news', 'decision', 'risk', 'executor']);
  });
});

describe('riyadhDay', () => {
  it('counts the day in Riyadh, three hours ahead of UTC', () => {
    expect(riyadhDay(new Date('2026-01-01T20:59:00Z'))).toBe('2026-01-01');
    expect(riyadhDay(new Date('2026-01-01T21:00:00Z'))).toBe('2026-01-02');
  });
});
