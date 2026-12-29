import { useState } from 'react';
import type { AuditEntry } from '../../../../shared/types';
import { Search } from '../../../components/Icons';
import { Group } from '../../../components/Group';
import { dayTime } from '../../../format';
import { useSettings } from '../../../settings';
import { filterAudit, outcomeCounts } from './audit';
import { useOverview } from './useOverview';

type Outcome = AuditEntry['outcome'];

/** The colour of each outcome: green for a yes, the app's own for done, grey for a no, red for what was stopped or failed. */
const PILL: Record<Outcome, string> = { approved: 'ok', done: 'us-done', cancelled: 'off', blocked: 'fail', error: 'fail' };

/** Safety & audit: every proposal, approval and admin change the server logged, to search and to narrow by how it ended. */
export function AuditLog({ open }: { open?: string }) {
  const { t, settings } = useSettings();
  const au = t.us.au;
  const { data, error } = useOverview();
  const [query, setQuery] = useState('');
  const [outcome, setOutcome] = useState<Outcome | ''>('');

  const all = data?.audit ?? [];
  const counts = outcomeCounts(all);
  const shown = filterAudit(all, query, outcome);

  return (
    <Group id="audit" title={au.title} hint={au.hint} defaultOpen openNow={open === 'audit'}>
      <section className="card">
        {error && <div className="error" role="alert"><bdi dir="auto">{error}</bdi></div>}
        <label className="cc-search">
          <Search size={18} />
          <input type="search" value={query} placeholder={au.search} aria-label={au.search} autoComplete="off" onChange={(e) => setQuery(e.target.value)} />
        </label>
        {counts.length > 1 && (
          <div className="pp-filters" role="radiogroup" aria-label={au.filter}>
            <button type="button" role="radio" aria-checked={outcome === ''} onClick={() => setOutcome('')}>{au.all} <span className="pp-n">{all.length}</span></button>
            {counts.map((c) => (
              <button key={c.outcome} type="button" role="radio" aria-checked={outcome === c.outcome} onClick={() => setOutcome(c.outcome)}>{au.outcome[c.outcome]} <span className="pp-n">{c.count}</span></button>
            ))}
          </div>
        )}
        {!data && !error && <div className="skeleton"><span /><span /></div>}
        {data && shown.length === 0 && <p className="sub" role="status">{all.length ? au.noMatch : au.empty}</p>}
        <ul className="pp-list" aria-label={au.entries}>
          {shown.map((a) => (
            <li key={a.id} className="pp-row us-row between us-top">
              <div className="us-grow">
                <div><bdi dir="auto">{a.event}</bdi></div>
                <div className="sub">{dayTime(a.at, settings.lang)} · <bdi dir="auto">{a.who}</bdi></div>
              </div>
              <span className={`md-pill ${PILL[a.outcome]}`}>{au.outcome[a.outcome]}</span>
            </li>
          ))}
        </ul>
      </section>
    </Group>
  );
}
