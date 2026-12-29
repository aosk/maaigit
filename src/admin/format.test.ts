import { describe, expect, it } from 'vitest';
import { compact, when, whenOrDash } from './format';

describe('compact', () => {
  it('leaves numbers under a thousand as they are', () => {
    expect(compact(0)).toBe('0');
    expect(compact(999)).toBe('999');
  });

  it('shows thousands with one decimal and millions with two', () => {
    expect(compact(1234)).toBe('1.2k');
    expect(compact(2_500_000)).toBe('2.50M');
  });
});

describe('whenOrDash', () => {
  it('is a dash when there is no time', () => {
    expect(whenOrDash()).toBe('—');
    expect(whenOrDash('')).toBe('—');
  });

  it('is the same text as when() for a real time', () => {
    const iso = '2026-01-03T14:05:00Z';
    expect(whenOrDash(iso)).toBe(when(iso));
  });
});
