import { describe, expect, it, vi } from 'vitest';
import { bearerGuard } from './bearer';

type Captured = { status: number; body: unknown; headers: Record<string, string> };

function fakeRes() {
  const cap: Captured = { status: 0, body: undefined, headers: {} };
  const res = {
    setHeader: (k: string, v: string) => {
      cap.headers[k] = v;
    },
    status(code: number) {
      cap.status = code;
      return { json: (b: unknown) => (cap.body = b) };
    },
  };
  return { res: res as never, cap };
}

const req = (auth?: string, ip = '1.1.1.1') => ({ ip, get: (h: string) => (h.toLowerCase() === 'authorization' ? auth : undefined) }) as never;

describe('bearerGuard', () => {
  it('404s before any key is set', () => {
    const { guard } = bearerGuard({ hasKey: () => false, matches: () => true, label: 'device key', maxRequests: 120 });
    const { res, cap } = fakeRes();
    guard(req('Bearer x'), res, () => {});
    expect(cap.status).toBe(404);
  });

  it('401s a wrong key with its own label and no Retry-After until the lockout', () => {
    const { guard } = bearerGuard({ hasKey: () => true, matches: () => false, label: 'device key', maxRequests: 120, retryAfter: true });
    const { res, cap } = fakeRes();
    guard(req('Bearer wrong'), res, () => {});
    expect(cap.status).toBe(401);
    expect(cap.body).toEqual({ error: 'The device key is missing or wrong.' });
    expect(cap.headers['Retry-After']).toBeUndefined();
  });

  it('locks an address out after ten wrong keys, with Retry-After only when asked', () => {
    const withHeader = bearerGuard({ hasKey: () => true, matches: () => false, label: 'device key', maxRequests: 120, retryAfter: true });
    let last = fakeRes();
    for (let i = 0; i < 11; i++) {
      last = fakeRes();
      withHeader.guard(req('Bearer wrong'), last.res, () => {});
    }
    expect(last.cap.status).toBe(429);
    expect(last.cap.body).toEqual({ error: 'Too many wrong keys. Try again later.' });
    expect(last.cap.headers['Retry-After']).toBeDefined();

    // The trade bot sets no Retry-After header.
    const noHeader = bearerGuard({ hasKey: () => true, matches: () => false, label: 'bot key', maxRequests: 240 });
    let tb = fakeRes();
    for (let i = 0; i < 11; i++) {
      tb = fakeRes();
      noHeader.guard(req('Bearer wrong'), tb.res, () => {});
    }
    expect(tb.cap.status).toBe(429);
    expect(tb.cap.headers['Retry-After']).toBeUndefined();
  });

  it('passes a right key, runs onPass, and rate-limits past the per-minute cap', () => {
    const onPass = vi.fn();
    const { guard } = bearerGuard({ hasKey: () => true, matches: () => true, label: 'bot key', maxRequests: 2, onPass });
    const nexts: boolean[] = [];
    for (let i = 0; i < 3; i++) {
      const { res } = fakeRes();
      guard(req('Bearer right'), res, () => nexts.push(true));
    }
    expect(nexts.length).toBe(2); // the third is over the cap
    expect(onPass).toHaveBeenCalledTimes(2);
  });
});
