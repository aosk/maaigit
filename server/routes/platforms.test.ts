import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, { MAAI_DATA_DIR: '/tmp/claude-0/platform-routes-data', MAAI_DATA_FILE: '/tmp/claude-0/platform-routes-data/store.json', PLATFORM_KEY_1: 'sample-key-one' });
});
const outside = vi.hoisted(() => ({ up: true }));
vi.mock('../outside.js', async (original) => ({
  ...(await original<typeof import('../outside')>()),
  probe: vi.fn(async () => (outside.up ? { up: true, status: 200, ms: 140 } : { up: false, why: 'timeout' })),
  askOnce: vi.fn(async () => ({ status: 200, body: '{"status":"ok"}', cut: false })),
}));
vi.mock('../notify.js', async (original) => ({ ...(await original<typeof import('../notify')>()), alertAddedPlatform: vi.fn(async () => {}) }));

import type { PlatformView } from '../../shared/types';
import { askOnce } from '../outside';
import { resetPlatforms } from '../platforms';
import { listen, raw } from '../security/helpers';
import { state } from '../store';
import { platforms } from './platforms';

let site: Awaited<ReturnType<typeof listen>>;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api', platforms);
  app.use((error: { status?: number; message: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => void res.status(error.status ?? 500).json({ error: error.message }));
  site = await listen(app);
});
afterAll(() => site.close());
beforeEach(() => {
  state.platforms = [];
  state.audit = [];
  outside.up = true;
  resetPlatforms();
  vi.mocked(askOnce).mockClear();
});

const send = async (method: string, path: string, body?: unknown) => {
  const res = await raw(site.port, method, `/api${path}`, body === undefined ? {} : { body: JSON.stringify(body) });
  return { status: res.status, list: (res.status === 200 ? (res.json() as { platforms?: PlatformView[] }).platforms : undefined) ?? [], body: res.body };
};

describe('my platforms over the API', () => {
  it('adds a platform and checks it at once, so its card opens with an answer', async () => {
    const added = await send('POST', '/platforms', { name: 'Shop', url: 'shop.example.com' });
    expect(added.status).toBe(200);
    expect(added.list).toHaveLength(1);
    expect(added.list[0]).toMatchObject({ name: 'Shop', url: 'https://shop.example.com/', state: 'up', ms: 140, status: 200, alert: true, uptime: 100 });
    expect(added.list[0].checks).toHaveLength(1);
    expect(state.audit[0]).toMatchObject({ event: 'Platform added to follow: Shop', outcome: 'done' });
    expect((await send('GET', '/platforms')).list).toEqual(added.list);
  });

  it('answers a mistake in what was typed with its words, and changes nothing', async () => {
    for (const url of ['', 'localhost', 'ftp://example.com', 'javascript:alert(1)']) {
      const res = await send('POST', '/platforms', { url });
      expect(res.status, url).toBe(400);
      expect(res.body).toContain('site address');
    }
    await send('POST', '/platforms', { url: 'https://example.com' });
    expect((await send('POST', '/platforms', { url: 'example.com' })).status).toBe(400);
    expect(state.platforms).toHaveLength(1);
    expect((await send('PATCH', '/platforms/nope', { name: 'x' })).status).toBe(404);
    expect((await send('DELETE', '/platforms/nope')).status).toBe(404);
    expect((await send('POST', '/platforms/nope/check')).status).toBe(404);
    expect((await raw(site.port, 'GET', '/api/platforms/nope/numbers?days=7')).status).toBe(404);
  });

  it('changes, checks again on request, and removes', async () => {
    const [p] = (await send('POST', '/platforms', { url: 'https://example.com' })).list;
    expect((await send('PATCH', `/platforms/${p.id}`, { name: 'Store', alert: false })).list[0]).toMatchObject({ name: 'Store', alert: false });
    expect(state.platforms[0].name).toBe('Store');
    outside.up = false;
    const down = (await send('POST', `/platforms/${p.id}/check`)).list[0];
    expect(down).toMatchObject({ state: 'down', why: 'timeout', uptime: 50 });
    expect(down.downSince).toBeDefined();
    // A new address starts over and is checked at once.
    outside.up = true;
    expect((await send('PATCH', `/platforms/${p.id}`, { url: 'https://example.org' })).list[0]).toMatchObject({ url: 'https://example.org/', state: 'up', uptime: 100 });
    expect((await send('DELETE', `/platforms/${p.id}`)).list).toEqual([]);
    expect(state.audit.map((a) => a.event)).toEqual(expect.arrayContaining(['Platform removed: Store']));
  });

  it('reads a platform’s own numbers with the key kept on the server, which never appears in an answer', async () => {
    const [p] = (await send('POST', '/platforms', { url: 'https://example.com' })).list;
    expect((await raw(site.port, 'GET', `/api/platforms/${p.id}/numbers?days=7`)).status).toBe(400); // no monitoring address yet
    const set = await send('PATCH', `/platforms/${p.id}`, { numbersUrl: 'https://example.com/api/monitoring' });
    expect(set.list[0].numbers).toEqual({ url: 'https://example.com/api/monitoring', keyName: 'PLATFORM_KEY_1', keySet: true });
    expect(set.body).not.toContain('sample-key-one');
    const res = await raw(site.port, 'GET', `/api/platforms/${p.id}/numbers?days=7`);
    expect(res.json()).toMatchObject({ ok: true, data: { status: 'ok' } });
    expect(res.body).not.toContain('sample-key-one');
    const [url, options] = vi.mocked(askOnce).mock.calls[0];
    expect(url.toString()).toBe('https://example.com/api/monitoring?days=7');
    expect(options?.headers).toMatchObject({ authorization: 'Bearer sample-key-one' });
    expect((await send('PATCH', `/platforms/${p.id}`, { numbersUrl: 'http://example.com/api' })).status).toBe(400);
  });
});
