import { describe, expect, it } from 'vitest';
import type { FeedItem } from '../../../shared/types';
import { attentionOrder, initials, sourceLink } from './feed';

const item = (over: Partial<FeedItem>): FeedItem => ({ key: 'k', channel: 'email', source: 'manual', from: 'someone', text: '', body: '', at: '2026-01-01T10:00:00Z', waiting: true, needsReply: 'no', analysed: false, ...over });

describe('initials', () => {
  it('takes the first letters of the first two Latin words', () => {
    expect(initials('blue door')).toBe('BD');
    expect(initials('garden')).toBe('G');
  });

  it('takes one letter for Arabic, and a question mark when there are no letters', () => {
    expect(initials('مكتب العمل')).toBe('م');
    expect(initials(' … ')).toBe('؟');
  });
});

describe('attentionOrder', () => {
  it('puts what needs a reply first, then urgent, then important, then the newest', () => {
    const reply = item({ key: 'reply', needsReply: 'yes' });
    const urgent = item({ key: 'urgent', urgentSaid: true });
    const high = item({ key: 'high', priority: 'high' });
    const newer = item({ key: 'newer', at: '2026-01-02T10:00:00Z' });
    const plain = item({ key: 'plain' });
    expect([plain, high, newer, urgent, reply].sort(attentionOrder).map((i) => i.key)).toEqual(['reply', 'urgent', 'high', 'newer', 'plain']);
  });
});

describe('sourceLink', () => {
  it('has nowhere to open a pasted message', () => {
    expect(sourceLink(item({}))).toBeNull();
  });
});
