import { describe, expect, it } from 'vitest';
import { clock12, money, signed, tone } from './text';

describe('money and signed', () => {
  it('always shows two decimals, with a sign for gains and losses', () => {
    expect(money(1234.5)).toBe('1,234.50');
    expect(signed(12)).toBe('+12.00');
    expect(signed(-12.345)).toBe('−12.35');
    expect(signed(0)).toBe('0.00');
  });
});

describe('tone', () => {
  it('is up, down or nothing', () => {
    expect([tone(1), tone(-1), tone(0)]).toEqual(['up', 'down', '']);
  });
});

describe('clock12', () => {
  it('reads a 24-hour time as a 12-hour one in each language', () => {
    expect(clock12('17:30', 'en')).toBe('5:30 PM');
    expect(clock12('17:30', 'ar')).toBe('5:30 م');
    expect(clock12('00:00', 'ar')).toBe('12:00 ص');
    expect(clock12('09:05', 'en')).toBe('9:05 AM');
  });
});
