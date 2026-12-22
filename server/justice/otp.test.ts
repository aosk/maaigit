import { beforeEach, describe, expect, it } from 'vitest';
import { CHECKS_PER_IP_HOUR, MAX_TRIES, PER_PHONE_HOUR, SERVICE_HOUR, STARTS_PER_IP_HOUR, checkWait, newCode, resetOtp, startWait, takeServiceSend, useCode } from './otp';

const T = Date.parse('2026-12-22T09:00:00Z');
const MIN = 60_000;
const wrong = (code: string) => (code === '000000' ? '000001' : '000000');

beforeEach(resetOtp);

describe('sign-in codes', () => {
  it('has six digits and works once', () => {
    const code = newCode('9665', T);
    expect(code).toMatch(/^\d{6}$/);
    expect(useCode('9665', code, T)).toBe(true);
    expect(useCode('9665', code, T)).toBe(false);
  });
  it('ends after five minutes', () => {
    const code = newCode('9665', T);
    expect(useCode('9665', code, T + 5 * MIN)).toBe(false);
    const again = newCode('9665', T);
    expect(useCode('9665', again, T + 5 * MIN - 1)).toBe(true);
  });
  it('is dropped after five wrong tries', () => {
    const code = newCode('9665', T);
    for (let i = 0; i < MAX_TRIES; i++) expect(useCode('9665', wrong(code), T)).toBe(false);
    expect(useCode('9665', code, T)).toBe(false);
  });
  it('works only for its own number, and a new one replaces it', () => {
    const first = newCode('9665', T);
    expect(useCode('9666', first, T)).toBe(false);
    let second = newCode('9665', T);
    while (second === first) second = newCode('9665', T);
    expect(useCode('9665', first, T)).toBe(false);
    expect(useCode('9665', second, T)).toBe(true);
  });
});

describe('limits', () => {
  it('one a minute and five an hour for a number', () => {
    expect(startWait('9665', 'a', T)).toBe(0);
    expect(startWait('9665', 'b', T + 10_000)).toBe(50);
    for (let i = 1; i < PER_PHONE_HOUR; i++) expect(startWait('9665', 'a', T + i * MIN)).toBe(0);
    expect(startWait('9665', 'a', T + 10 * MIN)).toBe(50 * 60);
    expect(startWait('9665', 'a', T + 61 * MIN)).toBe(0);
  });
  it('for one address, whatever the numbers', () => {
    for (let i = 0; i < STARTS_PER_IP_HOUR; i++) expect(startWait(`966${i}`, 'a', T)).toBe(0);
    expect(startWait('9669999', 'a', T)).toBeGreaterThan(0);
    expect(startWait('9669999', 'b', T)).toBe(0);
    for (let i = 0; i < CHECKS_PER_IP_HOUR; i++) expect(checkWait('a', T)).toBe(0);
    expect(checkWait('a', T)).toBeGreaterThan(0);
  });
  it('for the whole service, even when thousands of made-up numbers are tried', () => {
    for (let i = 0; i < SERVICE_HOUR; i++) expect(takeServiceSend(T)).toBe(true);
    for (let i = 0; i < 6000; i++) startWait(`97${i}`, `ip${i}`, T);
    expect(takeServiceSend(T)).toBe(false);
    expect(takeServiceSend(T + 61 * MIN)).toBe(true);
  });
});
