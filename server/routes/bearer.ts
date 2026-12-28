import type { NextFunction, Request, Response } from 'express';

/**
 * A door guarded by an "Authorization: Bearer …" key: the device bot's and the SNB trading bot's own endpoints share
 * this. Before any key is set the door does not exist (404). The right key is checked first and always works, so wrong
 * keys from the same address (a shared network, a proxy) cannot lock the owner's own bot out; too many wrong keys from
 * one address, or too many requests a minute, get 429. The small differences between the two doors — the wording of the
 * 401, how many requests a minute, whether a Retry-After header is set, and what to do on a passing request — are
 * passed in, so the lockout and rate-limit logic itself lives in one place.
 */
const WINDOW_MS = 15 * 60_000;
const MAX_FAILURES = 10;

export interface BearerGuardOptions {
  /** Whether a key has been set; when none is, the door 404s. */
  hasKey: () => boolean;
  /** Whether the presented key is the right one. */
  matches: (key: string) => boolean;
  /** Named in the 401 body: "The <label> is missing or wrong." */
  label: string;
  /** Requests allowed a minute from a caller with the right key before 429. */
  maxRequests: number;
  /** Set a Retry-After header on the 429 responses. */
  retryAfter?: boolean;
  /** Run on a passing request, e.g. to record when the bot was last seen. */
  onPass?: (now: number) => void;
}

/** Builds the middleware and a counter-reset (tests only) for one such door. */
export function bearerGuard(options: BearerGuardOptions): {
  guard: (req: Request, res: Response, next: NextFunction) => void;
  reset: () => void;
} {
  const failures = new Map<string, { count: number; since: number }>();
  let requests = { count: 0, since: 0 };
  const reset = () => {
    failures.clear();
    requests = { count: 0, since: 0 };
  };
  const guard = (req: Request, res: Response, next: NextFunction) => {
    if (!options.hasKey()) return res.status(404).json({ error: 'Not found' });
    const now = Date.now();
    const where = req.ip ?? 'unknown';
    const failed = failures.get(where);
    const given = /^Bearer\s+(\S{1,200})$/i.exec(req.get('authorization') ?? '')?.[1] ?? '';
    if (!options.matches(given)) {
      if (failed && now - failed.since < WINDOW_MS && failed.count >= MAX_FAILURES) {
        if (options.retryAfter) res.setHeader('Retry-After', String(Math.ceil((failed.since + WINDOW_MS - now) / 1000)));
        return res.status(429).json({ error: 'Too many wrong keys. Try again later.' });
      }
      const fresh = !failed || now - failed.since >= WINDOW_MS;
      // The list is kept small: addresses whose window has passed are forgotten.
      if (failures.size >= 500) for (const [key, f] of failures) if (now - f.since >= WINDOW_MS) failures.delete(key);
      if (failures.size >= 5000) failures.clear();
      failures.set(where, { count: fresh ? 1 : failed.count + 1, since: fresh ? now : failed.since });
      return res.status(401).json({ error: `The ${options.label} is missing or wrong.` });
    }
    failures.delete(where);
    if (now - requests.since >= 60_000) requests = { count: 0, since: now };
    if (++requests.count > options.maxRequests) {
      if (options.retryAfter) res.setHeader('Retry-After', '60');
      return res.status(429).json({ error: 'Too many requests. Slow down.' });
    }
    options.onPass?.(now);
    next();
  };
  return { guard, reset };
}
