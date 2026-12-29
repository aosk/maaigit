import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

/**
 * Asking an address the user typed in («منصاتي» → add a platform). The server must never be made to ask its own
 * network: the name is resolved first, every address it resolves to must be a public one, and the request then goes
 * to exactly that address (so a name that changes its answer between the check and the call gains nothing).
 * Redirects are followed by hand, each one checked the same way.
 */

/** Addresses that are not on the public internet: this machine, private networks, link-local (cloud metadata), and the reserved ranges. */
const inside = new net.BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) inside.addSubnet(address, bits, 'ipv4');
for (const [address, bits] of [['::', 128], ['::1', 128], ['64:ff9b::', 96], ['2001:db8::', 32], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) inside.addSubnet(address, bits, 'ipv6');

/** A public address: one the server may be sent to. An IPv4 address written inside an IPv6 one is judged as IPv4. */
export function isPublicAddress(address: string): boolean {
  const family = net.isIP(address);
  if (!family) return false;
  if (family === 4) return !inside.check(address, 'ipv4');
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  if (mapped) return !inside.check(mapped, 'ipv4');
  return !inside.check(address, 'ipv6');
}

export type OutsideWhy = 'bad-address' | 'refused-address' | 'unreachable' | 'timeout';
export class OutsideError extends Error {
  constructor(readonly why: OutsideWhy) {
    super(why);
  }
}

/** The address as typed, made whole: https:// when no scheme is given; only http and https, no name and password in it. */
export function readTarget(raw: unknown): URL {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text || text.length > 300 || /\s/.test(text)) throw new OutsideError('bad-address');
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    throw new OutsideError('bad-address');
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || (!url.hostname.includes('.') && !net.isIP(host(url)))) throw new OutsideError('bad-address');
  url.hash = '';
  return url;
}

/** The host without the brackets an IPv6 address is written in. */
const host = (url: URL) => url.hostname.replace(/^\[|\]$/g, '');

export interface Answer {
  status: number;
  location?: string;
  body: string;
  /** The body was longer than asked for and was cut. */
  cut: boolean;
}
export interface AskOptions {
  headers?: Record<string, string>;
  /** How much of the body to read; 0 reads none. */
  maxBytes?: number;
  timeoutMs?: number;
  /** For the tests only: lets a request reach this machine. Never set from a route. */
  allowInside?: boolean;
}

/** One request to one address, with no redirect followed. */
export async function askOnce(target: URL, o: AskOptions = {}): Promise<Answer> {
  const name = host(target);
  let addresses: { address: string; family: number }[];
  try {
    addresses = net.isIP(name) ? [{ address: name, family: net.isIP(name) }] : await dns.lookup(name, { all: true });
  } catch {
    throw new OutsideError('unreachable');
  }
  if (!addresses.length) throw new OutsideError('unreachable');
  if (!o.allowInside && addresses.some((a) => !isPublicAddress(a.address))) throw new OutsideError('refused-address');
  const pinned = addresses[0];
  const lib = target.protocol === 'https:' ? https : http;
  const maxBytes = o.maxBytes ?? 0;
  const timeoutMs = o.timeoutMs ?? 10_000;

  return new Promise<Answer>((resolve, reject) => {
    const req = lib.request(
      target,
      {
        method: 'GET',
        agent: false,
        headers: { 'user-agent': 'MAAI-monitor/1', accept: '*/*', ...o.headers },
        // The address already checked, whatever the name says now.
        lookup: (_hostname, options, done) => {
          const all = typeof options === 'object' && options.all;
          if (all) (done as (e: null, list: { address: string; family: number }[]) => void)(null, [pinned]);
          else (done as (e: null, address: string, family: number) => void)(null, pinned.address, pinned.family);
        },
      },
      (res) => {
        const location = typeof res.headers.location === 'string' ? res.headers.location : undefined;
        const status = res.statusCode ?? 0;
        if (!maxBytes) {
          clearTimeout(deadline);
          res.destroy();
          return resolve({ status, location, body: '', cut: false });
        }
        const chunks: Buffer[] = [];
        let size = 0;
        let cut = false;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) {
            cut = true;
            res.destroy();
          } else chunks.push(chunk);
        });
        const finish = () => {
          clearTimeout(deadline);
          resolve({ status, location, body: Buffer.concat(chunks).toString('utf8'), cut });
        };
        res.on('end', finish);
        res.on('close', finish);
        res.on('error', () => finish());
      },
    );
    // The whole exchange, not only a quiet socket.
    const deadline = setTimeout(() => req.destroy(new OutsideError('timeout')), timeoutMs);
    req.on('error', (error) => {
      clearTimeout(deadline);
      reject(error instanceof OutsideError ? error : new OutsideError('unreachable'));
    });
    req.end();
  });
}

export interface Probe {
  /** It answered, and not with a server error. */
  up: boolean;
  status?: number;
  /** From asking to the answer's first line, redirects included. */
  ms?: number;
  why?: OutsideWhy | 'server-error' | 'too-many-redirects';
}

const MAX_HOPS = 4;

/** Is the address answering? Follows a few redirects; any answer below 500 counts as up (the site is there, whatever it thinks of the visit). */
export async function probe(address: string, o: AskOptions = {}, clock: () => number = Date.now): Promise<Probe> {
  const started = clock();
  try {
    let target = readTarget(address);
    for (let hop = 0; hop < MAX_HOPS; hop++) {
      const answer = await askOnce(target, { ...o, maxBytes: 0 });
      if (answer.status >= 300 && answer.status < 400 && answer.location) {
        let next: URL;
        try {
          next = new URL(answer.location, target);
        } catch {
          return { up: true, status: answer.status, ms: clock() - started };
        }
        if (next.protocol !== 'https:' && next.protocol !== 'http:') return { up: true, status: answer.status, ms: clock() - started };
        target = next;
        continue;
      }
      const ms = clock() - started;
      return answer.status >= 500 || answer.status === 0 ? { up: false, status: answer.status, ms, why: 'server-error' } : { up: true, status: answer.status, ms };
    }
    return { up: false, why: 'too-many-redirects' };
  } catch (error) {
    return { up: false, why: error instanceof OutsideError ? error.why : 'unreachable' };
  }
}
