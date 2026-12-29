import { describe, expect, it } from 'vitest';
import type { AgentSetting, AuditEntry } from '../../../../shared/types';
import { strings } from '../../../i18n';
import { agentWords, awaySince, filterAudit, outcomeCounts } from './audit';

const entry = (id: string, event: string, who: string, outcome: AuditEntry['outcome'], at = '2026-11-02T10:00:00Z'): AuditEntry => ({ id, at, event, who, outcome });
const log = [
  entry('1', 'Proposed reminder: Call the sample office', 'Assistant', 'done'),
  entry('2', 'Sent the sample reply', 'User', 'approved'),
  entry('3', 'Cancelled reminder: Sample', 'User', 'cancelled'),
  entry('4', 'Wrong PIN from WhatsApp (sample)', 'WhatsApp order number', 'error'),
  entry('5', 'Booked a sample meeting', 'MAAI', 'approved'),
];

describe('the audit log: searching and narrowing', () => {
  it('shows everything with nothing typed and no outcome chosen', () => {
    expect(filterAudit(log, '', '')).toEqual(log);
  });

  it('finds the typed words in what happened or in who did it, whatever the case', () => {
    expect(filterAudit(log, 'SAMPLE REPLY', '').map((a) => a.id)).toEqual(['2']);
    expect(filterAudit(log, 'user', '').map((a) => a.id)).toEqual(['2', '3']);
    expect(filterAudit(log, 'whatsapp order', '').map((a) => a.id)).toEqual(['4']);
  });

  it('matches across what happened and who did it, as one line', () => {
    expect(filterAudit(log, 'meeting maai', '').map((a) => a.id)).toEqual(['5']);
  });

  it('narrows by outcome, alone or with a search', () => {
    expect(filterAudit(log, '', 'approved').map((a) => a.id)).toEqual(['2', '5']);
    expect(filterAudit(log, 'user', 'approved').map((a) => a.id)).toEqual(['2']);
    expect(filterAudit(log, '', 'blocked')).toEqual([]);
  });

  it('finds nothing for words that are nowhere', () => {
    expect(filterAudit(log, 'nothing like this', '')).toEqual([]);
  });
});

describe('the audit log: the outcome chips', () => {
  it('counts each outcome, in the order it first appears', () => {
    expect(outcomeCounts(log)).toEqual([
      { outcome: 'done', count: 1 },
      { outcome: 'approved', count: 2 },
      { outcome: 'cancelled', count: 1 },
      { outcome: 'error', count: 1 },
    ]);
  });

  it('has no outcomes for an empty log, and one when every entry ended the same way', () => {
    expect(outcomeCounts([])).toEqual([]);
    expect(outcomeCounts([log[1], log[4]])).toEqual([{ outcome: 'approved', count: 2 }]);
  });
});

describe('since you last looked', () => {
  const at = (hour: number) => `2026-11-02T${String(hour).padStart(2, '0')}:00:00Z`;
  const day = [entry('a', 'One', 'MAAI', 'approved', at(12)), entry('b', 'Two', 'MAAI', 'error', at(11)), entry('c', 'Three', 'MAAI', 'blocked', at(10)), entry('d', 'Four', 'MAAI', 'done', at(9)), entry('e', 'Five', 'MAAI', 'approved', at(6))];

  it('keeps only what was logged after the last look, and counts the approvals and the problems', () => {
    const away = awaySince(day, Date.parse(at(8)));
    expect(away.entries.map((a) => a.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(away).toMatchObject({ approved: 1, problems: 2 });
  });

  it('leaves out an entry logged at the very moment of the last look', () => {
    expect(awaySince(day, Date.parse(at(12))).entries).toEqual([]);
  });

  it('is quiet when nothing was logged', () => {
    expect(awaySince([], 0)).toEqual({ entries: [], approved: 0, problems: 0 });
  });
});

describe('the agents’ words', () => {
  const agent = (more: Partial<AgentSetting> = {}): AgentSetting => ({ id: 'booking', name: 'Booking', needsApprovalFor: 'Every booking and invite', enabled: true, ...more });

  it('puts the texts the server is known to send into the app’s language', () => {
    expect(agentWords(agent(), strings.ar.us.ag)).toEqual({ name: 'الحجز', asks: 'كل حجز ودعوة' });
    expect(agentWords(agent(), strings.en.us.ag)).toEqual({ name: 'Booking', asks: 'Every booking and invite' });
  });

  it('shows a text the server changed as the server sends it', () => {
    expect(agentWords(agent({ name: 'Sample name', needsApprovalFor: 'Sample rule' }), strings.ar.us.ag)).toEqual({ name: 'Sample name', asks: 'Sample rule' });
    expect(agentWords(agent({ needsApprovalFor: 'Sample rule' }), strings.ar.us.ag)).toEqual({ name: 'الحجز', asks: 'Sample rule' });
  });

  it('knows every agent the server has', () => {
    const known = { assistant: ['Assistant', '—'], booking: ['Booking', 'Every booking and invite'], reminders: ['Reminders', 'Every new reminder'], messaging: ['Messaging', 'Every message and email (you tap Send)'], planner: ['Day planner', 'Adding suggested blocks'], device: ['Device bot', 'Every task sent to your device'] } as const;
    for (const [id, [name, needsApprovalFor]] of Object.entries(known)) {
      const words = agentWords({ id: id as AgentSetting['id'], name, needsApprovalFor, enabled: true }, strings.ar.us.ag);
      expect(words.name, id).not.toBe(name);
      if (needsApprovalFor !== '—') expect(words.asks, id).not.toBe(needsApprovalFor);
    }
  });
});
