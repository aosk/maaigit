import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, { MAAI_DEMO_INBOX: '1', GMAIL_USER: '', GMAIL_APP_PASSWORD: '' });
});

import { cachedInbox, fetchInbox, trashEmail } from './gmail-inbox';

describe('deleting an email from the list', () => {
  it('takes it off the inbox list', async () => {
    await fetchInbox({ refresh: true });
    const mail = await trashEmail(104);
    expect(mail.subject).toBe('50% off this weekend only');
    expect(cachedInbox().map((m) => m.uid)).not.toContain(104);
  });

  it('refuses an email that is not in the inbox list', async () => {
    await expect(trashEmail(999)).rejects.toThrow(/no longer in the inbox/);
  });
});
