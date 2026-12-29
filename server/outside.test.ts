import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OutsideError, askOnce, isPublicAddress, probe, readTarget } from './outside';

describe('asking an address the user typed', () => {
  it('takes only public addresses', () => {
    for (const ip of ['93.184.216.34', '1.1.1.1', '8.8.8.8', '2606:4700:4700::1111']) expect(isPublicAddress(ip), ip).toBe(true);
    for (const ip of [
      '127.0.0.1', '127.9.9.9', '0.0.0.0', '10.0.0.5', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '198.18.0.1', '224.0.0.1', '255.255.255.255',
      '::', '::1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'ff02::1', '2001:db8::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:169.254.169.254', '64:ff9b::7f00:1',
      'not an address', '',
    ]) expect(isPublicAddress(ip), ip).toBe(false);
    expect(isPublicAddress('::ffff:93.184.216.34')).toBe(true);
    expect(isPublicAddress('172.32.0.1')).toBe(true); // just past the private range
  });

  it('makes a typed address whole, and refuses what is not a site', () => {
    expect(readTarget('example.com').toString()).toBe('https://example.com/');
    expect(readTarget(' http://example.com/status#top ').toString()).toBe('http://example.com/status');
    for (const bad of ['', 'ftp://example.com', 'file:///etc/passwd', 'javascript:alert(1)', 'https://user:pass@example.com', 'localhost', 'http://intranet/', 'two words.com', 'x'.repeat(301), 42, null]) {
      expect(() => readTarget(bad), String(bad)).toThrow(OutsideError);
    }
  });

  it('never asks this machine or a private network, by name or by number', async () => {
    for (const address of ['http://127.0.0.1:1/', 'http://[::1]:1/', 'http://169.254.169.254/latest/meta-data/', 'http://10.0.0.1/', 'http://192.168.1.1/']) {
      expect(await probe(address), address).toEqual({ up: false, why: 'refused-address' });
    }
    // A name that resolves to this machine is refused as well.
    expect((await probe('http://localhost.localdomain.invalid./')).up).toBe(false);
  });
});

describe('asking, against a server of our own', () => {
  let server: http.Server;
  let base: string;
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === '/ok') return res.writeHead(200).end('fine');
      if (req.url === '/forbidden') return res.writeHead(403).end();
      if (req.url === '/broken') return res.writeHead(503).end();
      if (req.url === '/moved') return res.writeHead(302, { location: '/ok' }).end();
      if (req.url === '/loop') return res.writeHead(302, { location: '/loop' }).end();
      if (req.url === '/away') return res.writeHead(302, { location: 'ftp://example.com/x' }).end();
      if (req.url === '/big') return res.writeHead(200).end('x'.repeat(5000));
      if (req.url === '/key') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ got: req.headers.authorization }));
      if (req.url === '/slow') return void setTimeout(() => res.writeHead(200).end(), 2000).unref();
      res.writeHead(404).end();
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); }));
  const inside = { allowInside: true };

  it('is refused without the test switch', async () => {
    expect(await probe(`${base}/ok`)).toEqual({ up: false, why: 'refused-address' });
  });

  it('calls a site up when it answers below 500, and down on a server error', async () => {
    expect(await probe(`${base}/ok`, inside)).toMatchObject({ up: true, status: 200 });
    expect(await probe(`${base}/forbidden`, inside)).toMatchObject({ up: true, status: 403 });
    expect(await probe(`${base}/missing`, inside)).toMatchObject({ up: true, status: 404 });
    expect(await probe(`${base}/broken`, inside)).toMatchObject({ up: false, status: 503, why: 'server-error' });
  });

  it('follows a redirect, stops a loop, and does not follow one that leaves the web', async () => {
    expect(await probe(`${base}/moved`, inside)).toMatchObject({ up: true, status: 200 });
    expect(await probe(`${base}/loop`, inside)).toEqual({ up: false, why: 'too-many-redirects' });
    expect(await probe(`${base}/away`, inside)).toMatchObject({ up: true, status: 302 });
  });

  it('gives up on a site that takes too long, and on one that is not there', async () => {
    expect(await probe(`${base}/slow`, { ...inside, timeoutMs: 150 })).toEqual({ up: false, why: 'timeout' });
    expect(await probe('http://127.0.0.1:1/', inside)).toEqual({ up: false, why: 'unreachable' });
  });

  it('reads a body up to the size asked for, sends the headers given, and follows nothing by itself', async () => {
    expect(await askOnce(new URL(`${base}/key`), { ...inside, maxBytes: 1000, headers: { authorization: 'Bearer sample-key' } })).toMatchObject({ status: 200, body: '{"got":"Bearer sample-key"}', cut: false });
    expect(await askOnce(new URL(`${base}/big`), { ...inside, maxBytes: 100 })).toMatchObject({ status: 200, cut: true });
    expect(await askOnce(new URL(`${base}/moved`), { ...inside, maxBytes: 100 })).toMatchObject({ status: 302, location: '/ok' });
    expect(await askOnce(new URL(`${base}/ok`), inside)).toMatchObject({ status: 200, body: '' });
  });
});
