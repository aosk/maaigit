import { useState } from 'react';
import type { WhatsAppBudget as Budget } from '../../shared/types';
import { api } from '../api';

const usd = (n: number) => `$${n.toFixed(2)}`;

/** This month's WhatsApp AI spend against its limits, and the button that allows going on to the top limit. */
export function WhatsAppBudget({ budget, reload }: { budget: Budget; reload: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const b = budget;
  const pct = (n: number) => `${Math.min(100, (n / b.max) * 100)}%`;
  const tone = b.paused ? '#c0392b' : b.spent >= b.second ? '#b86e00' : b.spent >= b.first ? '#d4a017' : '#1f8a4c';
  const state = b.paused
    ? b.needsApproval
      ? `Stopped at ${usd(b.stop)}: replies use the fixed note until you approve the higher limit.`
      : `Stopped at the top limit of ${usd(b.max)} until next month: replies use the fixed note.`
    : b.approved
      ? `Running, approved up to ${usd(b.max)} this month.`
      : `Running. Alerts at ${usd(b.first)} and ${usd(b.second)}; stops at ${usd(b.stop)}.`;

  async function approve() {
    setBusy(true);
    setError('');
    try {
      await api.approveWhatsAppBudget();
      reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not approve.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="WhatsApp AI limit" className="admin-card" style={{ gap: 14 }}>
      <div className="between wrap">
        <h2 className="h2" style={{ fontSize: 18 }}>WhatsApp AI · {b.month}</h2>
        <span style={{ fontSize: 26, fontWeight: 700, color: tone }}>
          {usd(b.spent)} <span className="sub" style={{ fontSize: 14 }}>of {usd(b.cap)}</span>
        </span>
      </div>
      <div style={{ position: 'relative', height: 14, borderRadius: 7, background: 'rgba(127,127,127,.2)' }} role="meter" aria-valuemin={0} aria-valuemax={b.max} aria-valuenow={b.spent} aria-label="Spent this month">
        <div style={{ width: pct(b.spent), height: '100%', borderRadius: 7, background: tone, transition: 'width .4s' }} />
        {[b.first, b.second, b.stop, b.max].map((n) => (
          <span key={n} style={{ position: 'absolute', top: -4, bottom: -4, left: pct(n), width: 2, background: 'currentColor', opacity: 0.35 }} title={usd(n)} />
        ))}
      </div>
      <span className="sub" style={{ fontSize: 12 }}>
        Alert {usd(b.first)} · Alert {usd(b.second)} · Stop {usd(b.stop)} · Top {usd(b.max)}
      </span>
      <p className="sub" style={{ margin: 0 }}>
        {state} The reply AI and the WhatsApp summary count; amounts are MAAI&apos;s estimate, not the invoice.
      </p>
      {b.needsApproval && (
        <div className="row wrap" style={{ gap: 10 }}>
          <button className="btn primary" type="button" disabled={busy} onClick={approve}>
            Allow up to {usd(b.max)} this month
          </button>
          {error && <span role="alert" className="sub" style={{ color: '#c0392b' }}>{error}</span>}
        </div>
      )}
    </section>
  );
}
