// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const locked = vi.fn();
const store = new Map<string, string>();
Object.assign(globalThis, {
  document: { documentElement: { lang: 'en' } },
  window: { dispatchEvent: locked, addEventListener: () => {} },
  localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) },
});
const { api } = await import('./api');
const { strings } = await import('./i18n');

const answer = (status: number, body: unknown) =>
  vi.stubGlobal('fetch', vi.fn(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })));
const upload = () => api.upload(new Blob(['x'], { type: 'image/png' }), 'صورة.png');
const hear = () => api.hear(new ArrayBuffer(4), 'ar');

describe('the calls that send a raw body', () => {
  beforeEach(() => locked.mockClear());

  it.each([502, 503, 504])('say MAAI is restarting when the host answers %i', async (status) => {
    answer(status, '<html>Bad Gateway</html>');
    await expect(upload()).rejects.toThrow('MAAI is restarting');
    await expect(api.importContacts([])).rejects.toThrow('MAAI is restarting');
    await expect(hear()).rejects.toThrow(/^restarting$/);
  });

  it('keep the reason MAAI gives for a voice note, so the phone recogniser can take over', async () => {
    answer(503, { error: 'The recording could not be written out.', why: 'bot-away' });
    await expect(hear()).rejects.toThrow(/^bot-away$/);
  });

  it("show the lock screen on a locked 401, and otherwise the server's own error", async () => {
    answer(401, { error: 'locked', kind: 'pin', face: true });
    await expect(upload()).rejects.toThrow('locked');
    expect(locked).toHaveBeenCalledTimes(1);
    expect((locked.mock.calls[0][0] as CustomEvent).detail).toEqual({ kind: 'pin', face: true });
    answer(400, { error: 'No file was sent.' });
    await expect(upload()).rejects.toThrow('No file was sent.');
    answer(500, 'oops');
    await expect(api.importContacts([])).rejects.toThrow('Import failed (500)');
  });

  it('word a restart in both languages', () => {
    expect(strings.en.hearFailed('restarting')).toContain('restarting');
    expect(strings.ar.hearFailed('restarting')).toContain('يُعاد تشغيله');
  });
});
