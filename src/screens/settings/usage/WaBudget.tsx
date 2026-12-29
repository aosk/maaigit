import { useState } from 'react';
import { api } from '../../../api';
import { Group } from '../../../components/Group';
import { useSettings } from '../../../settings';
import { budgetShare, budgetState, budgetTone, usd2 } from './numbers';
import { useOverview } from './useOverview';

/** This month's WhatsApp AI spend against its limits, and the button that allows going on to the top limit. */
export function WaBudget({ open }: { open?: string }) {
  const { t } = useSettings();
  const w = t.us.wa;
  const { data, error: loadError, reload } = useOverview();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const b = data?.whatsappBudget;

  async function approve() {
    setBusy(true);
    setError('');
    try {
      await api.approveWhatsAppBudget();
      reload(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : w.approveFailed);
    } finally {
      setBusy(false);
    }
  }

  const state = !b ? '' : { needsApproval: w.needsApproval(usd2(b.stop)), top: w.top(usd2(b.max)), approved: w.approved(usd2(b.max)), running: w.running(usd2(b.first), usd2(b.second), usd2(b.stop)) }[budgetState(b)];

  return (
    <Group id="wa-budget" title={w.title} hint={b ? w.hint(b.month, usd2(b.spent), usd2(b.cap)) : undefined} defaultOpen openNow={open === 'wa-budget'}>
      <section className="card">
        {loadError && <div className="error" role="alert"><bdi dir="auto">{loadError}</bdi></div>}
        {!b && !loadError && <div className="skeleton"><span /><span /></div>}
        {b && (
          <>
            <div className="between wrap">
              <span className="sub"><bdi dir="ltr">{b.month}</bdi></span>
              <strong className={`us-big us-tone-${budgetTone(b)}`}>{w.of(usd2(b.spent), usd2(b.cap))}</strong>
            </div>
            <div className={`us-budget us-tone-${budgetTone(b)}`} role="meter" aria-valuemin={0} aria-valuemax={b.max} aria-valuenow={b.spent} aria-label={w.meter}>
              <span style={{ width: `${budgetShare(b, b.spent)}%` }} />
              {[b.first, b.second, b.stop, b.max].map((n, i) => <i key={i} style={{ insetInlineStart: `${budgetShare(b, n)}%` }} title={usd2(n)} />)}
            </div>
            <span className="sub">{w.marks(usd2(b.first), usd2(b.second), usd2(b.stop), usd2(b.max))}</span>
            <p className="sub">{state} {w.counts}</p>
            {b.needsApproval && (
              <div className="row wrap">
                <button className="btn primary" type="button" disabled={busy} onClick={() => void approve()}>{w.allow(usd2(b.max))}</button>
                {error && <span role="alert" className="us-alert"><bdi dir="auto">{error}</bdi></span>}
              </div>
            )}
          </>
        )}
      </section>
    </Group>
  );
}
