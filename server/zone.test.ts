import { describe, expect, it } from 'vitest';
import { ZONE, ZONE_WORDS, zoneOffsetMs } from './zone';

describe('the time zone', () => {
  it('is Riyadh unless another is set, three hours ahead all year', () => {
    expect(ZONE).toBe('Asia/Riyadh');
    expect(ZONE_WORDS).toBe('Riyadh time');
    expect(zoneOffsetMs(Date.UTC(2026, 0, 15, 12))).toBe(3 * 3_600_000);
    expect(zoneOffsetMs(Date.UTC(2026, 6, 15, 23, 59, 59, 500))).toBe(3 * 3_600_000);
  });

  it('follows daylight saving and odd offsets where a zone has them', () => {
    expect(zoneOffsetMs(Date.UTC(2026, 0, 15, 12), 'America/New_York')).toBe(-5 * 3_600_000);
    expect(zoneOffsetMs(Date.UTC(2026, 6, 15, 12), 'America/New_York')).toBe(-4 * 3_600_000);
    expect(zoneOffsetMs(Date.UTC(2026, 6, 15, 12), 'Asia/Kolkata')).toBe(5.5 * 3_600_000);
    expect(zoneOffsetMs(Date.UTC(2026, 6, 15, 12), 'UTC')).toBe(0);
  });
});
