import type { AgentSetting, AuditEntry } from '../../../../shared/types';
import { usEn } from '../../../i18nUsage';
import type { Strings } from '../../../i18n';

/** The audit log's search and counts, and the agents' words. No React here. */

type Outcome = AuditEntry['outcome'];

/** The entries shown: of the chosen outcome (all of them when none is chosen), with the typed words in what happened or who did it. */
export function filterAudit(entries: AuditEntry[], query: string, outcome: Outcome | ''): AuditEntry[] {
  const q = query.toLowerCase();
  return entries.filter((a) => (!outcome || a.outcome === outcome) && (!q || `${a.event} ${a.who}`.toLowerCase().includes(q)));
}

/** Each outcome in the log with how many entries have it, in the order they first appear (the newest entry first). */
export function outcomeCounts(entries: AuditEntry[]): { outcome: Outcome; count: number }[] {
  const counts = new Map<Outcome, number>();
  for (const a of entries) counts.set(a.outcome, (counts.get(a.outcome) ?? 0) + 1);
  return [...counts].map(([outcome, count]) => ({ outcome, count }));
}

/** What was logged after `since`: the entries, how many were approved, and how many went wrong or were blocked. */
export function awaySince(entries: AuditEntry[], since: number): { entries: AuditEntry[]; approved: number; problems: number } {
  const away = entries.filter((a) => Date.parse(a.at) > since);
  return {
    entries: away,
    approved: away.filter((a) => a.outcome === 'approved').length,
    problems: away.filter((a) => a.outcome === 'error' || a.outcome === 'blocked').length,
  };
}

/**
 * An agent's name and what it asks before, in the app's language. The server sends both in English: they are put
 * into the app's words only while they are the texts known here, so a text the server changes is shown as it sends it.
 */
export function agentWords(a: AgentSetting, ag: Strings['us']['ag']): { name: string; asks: string } {
  return {
    name: usEn.ag.names[a.id] === a.name ? ag.names[a.id] : a.name,
    asks: usEn.ag.approval[a.id] === a.needsApprovalFor ? ag.approval[a.id] : a.needsApprovalFor,
  };
}
