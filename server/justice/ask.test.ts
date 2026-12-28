import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    MAAI_DATA_DIR: '/tmp/claude-0/justice-ask',
    MAAI_DATA_FILE: '/tmp/claude-0/justice-ask/store.json',
  });
});

const create = vi.hoisted(() => vi.fn());
vi.mock('../ai/claude.js', async (original) => ({ ...(await original<typeof import('../ai/claude')>()), client: {}, create }));
// No other-company key in the test, so Claude is the only path and we control it through `create`.
vi.mock('./provider.js', async (original) => ({ ...(await original<typeof import('./provider')>()), provider: () => undefined }));

import type { JusticePerson } from '../../shared/types';
import { ask, AskError } from './ask';
import { state } from '../store';

const person: JusticePerson = { id: 'v1', name: 'زائر', org: '', phone: '966500000000', enabled: true, logins: 1, rev: 0 };
const body = { messages: [{ role: 'user', content: 'ما هي المنصة؟' }] };

beforeEach(() => {
  state.justice.ask = { perDay: 5, monthlyUsd: 100, used: {}, otherDailyUsd: 1 };
  state.usageLog = [];
  create.mockReset();
});

describe('a visitor keeps their daily question when no answer could be produced', () => {
  it('refunds the reserved slot when the model call fails', async () => {
    create.mockRejectedValue(new Error('overloaded'));
    await expect(ask(person, body)).rejects.toBeInstanceOf(AskError);
    expect(state.justice.ask.used.v1?.count ?? 0).toBe(0); // the failed question was not charged against the daily limit
  });

  it('still counts a question that was answered', async () => {
    create.mockResolvedValue({ content: [{ type: 'text', text: 'المنصة تشرح إستراتيجية المرفق العدلي.' }] });
    const answer = await ask(person, body);
    expect(answer).toContain('المنصة');
    expect(state.justice.ask.used.v1.count).toBe(1); // a real answer does consume the slot
  });

  it('does not let repeated failures drain the daily quota', async () => {
    create.mockRejectedValue(new Error('overloaded'));
    for (let i = 0; i < 8; i++) await expect(ask(person, body)).rejects.toBeInstanceOf(AskError);
    expect(state.justice.ask.used.v1?.count ?? 0).toBe(0); // eight failures, still none charged
  });
});
