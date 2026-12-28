import { beforeEach, describe, expect, it, vi } from 'vitest';

// A scripted stand-in for the cheap classifier; `client` is made truthy so the router runs.
vi.mock('./claude.js', async (original) => ({ ...(await original<typeof import('./claude')>()), client: {}, classify: vi.fn() }));

import { classify } from './claude';
import { routeTools } from './route';

const scripted = vi.mocked(classify);
const says = (text: string) => ({ content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }) as never;
const groups = (g: string[]) => says(JSON.stringify({ groups: g }));

beforeEach(() => scripted.mockReset());

describe('chat tool router', () => {
  it('offers only the tools of the chosen group', async () => {
    scripted.mockResolvedValue(groups(['email']));
    const picked = await routeTools('رد على إيميل سارة');
    expect(picked?.map((t) => t.name)).toEqual(['read_email', 'search_email', 'propose_email']);
  });

  it('merges several groups, in the tools-table order', async () => {
    scripted.mockResolvedValue(groups(['calendar', 'whatsapp']));
    const picked = await routeTools('ردّ عليه ونسّق اجتماع');
    expect(picked?.map((t) => t.name)).toEqual(['read_whatsapp', 'propose_whatsapp', 'propose_meeting', 'propose_reminder']);
  });

  it('offers no assistant tools for a turn that needs none', async () => {
    scripted.mockResolvedValue(groups([]));
    expect(await routeTools('كم الساعة في طوكيو؟')).toEqual([]);
  });

  it('drops unknown group names', async () => {
    scripted.mockResolvedValue(groups(['email', 'nonsense']));
    expect((await routeTools('x'))?.map((t) => t.name)).toEqual(['read_email', 'search_email', 'propose_email']);
  });

  it('returns null (caller offers every tool) on a malformed answer', async () => {
    scripted.mockResolvedValue(says('sorry, not JSON'));
    expect(await routeTools('x')).toBeNull();
  });

  it('returns null when the router call fails', async () => {
    scripted.mockRejectedValueOnce(new Error('boom'));
    expect(await routeTools('x')).toBeNull();
  });

  it('does not call the model for empty input', async () => {
    expect(await routeTools('   ')).toBeNull();
    expect(scripted).not.toHaveBeenCalled();
  });
});
