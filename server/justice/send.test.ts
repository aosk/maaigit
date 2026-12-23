import { describe, expect, it } from 'vitest';
import { codeMessage } from './send';

const NOON = Date.parse('2026-12-22T09:00:00Z');

describe('the code message', () => {
  it('is worded many ways, each with the name, the code, how long it lasts and the warning', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 1500; i++) seen.add(codeMessage({ name: 'سعد الحربي' }, '123456', NOON));
    expect(seen.size).toBeGreaterThan(100);
    for (const text of seen) {
      expect(text).toContain('سعد');
      expect(text).toContain('123456');
      expect(text).toContain('5 دقائق');
      expect(text).toContain('لا تشاركه');
      expect(text).toContain('دخول المنصة التجريبية');
      expect(text).not.toContain('العدلي');
    }
  });
  it('greets by the time in Riyadh and keeps "أبو فلان" whole', () => {
    const last = (max: number) => max - 1;
    expect(codeMessage({ name: 'أبو خالد' }, '1', NOON - 3 * 3_600_000, last)).toMatch(/^صباح الخير أبو خالد\n/);
    expect(codeMessage({ name: 'نورة' }, '1', NOON + 6 * 3_600_000, last)).toMatch(/^مساء الخير نورة\n/);
  });
});
