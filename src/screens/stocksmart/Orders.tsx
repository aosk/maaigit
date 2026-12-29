import type { TradingState } from '../../../shared/trading';
import { api } from '../../api';
import { time } from '../../format';
import { stageText, type T } from './text';

export function Orders({ st, t, lang }: { st: TradingState; t: T; lang: 'ar' | 'en' }) {
  // The newest order's session: orders within the same 18 hours (the list comes newest first).
  const newest = st.orders[0] ? Date.parse(st.orders[0].createdAt) : 0;
  const today = st.orders.filter((o) => newest - Date.parse(o.createdAt) < 18 * 3_600_000).slice(0, 8);
  if (!today.length) return null;
  return (
    <details className="ss-orders">
      <summary className="sub">{t.ss.orders} ({today.length})</summary>
      <ul>
        {today.map((o) => (
          <li key={o.id} className="between">
            <span><b>{o.side === 'buy' ? '▲' : '▼'}</b> <bdi dir="ltr">{o.symbol}</bdi> · {o.filledQty || o.qty} × <bdi dir="ltr">{(o.avgFillPrice ?? o.limitPrice).toFixed(2)}</bdi></span>
            <span className={`ss-status ${o.status}`}>{t.ss.orderStatus[o.status]}{o.stage && o.status === 'sent' ? ` · ${stageText(o.stage, t)}` : ''} · {time(o.createdAt, lang)}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

/**
 * Orders SNB may or may not have (the bot was cut off after Submit): trading stays stopped until each is resolved,
 * by the bot or by the user after looking in the SNB app.
 */
export function UnknownOrders({ st, t, busy, act }: { st: TradingState; t: T; busy: boolean; act: (run: () => Promise<TradingState>) => Promise<boolean> }) {
  const unknown = st.orders.filter((o) => o.status === 'unknown');
  if (!unknown.length) return null;
  const name = (symbol: string) => st.universe.find((i) => i.symbol === symbol)?.nameAr ?? symbol;
  return (
    <section className="card ss-unknown" role="alert">
      <b>{t.ss.unknownTitle}</b>
      <p className="sub">{t.ss.unknownHint}</p>
      {unknown.map((o) => (
        <div key={o.id} className="ss-unknown-row">
          <span>{o.side === 'buy' ? '▲' : '▼'} <bdi>{name(o.symbol)}</bdi> · <bdi dir="ltr">{o.qty} × {o.limitPrice.toFixed(2)}</bdi></span>
          <span className="row wrap" style={{ gap: 6 }}>
            <button type="button" className="btn secondary" disabled={busy} onClick={() => window.confirm(t.ss.unknownExecutedConfirm) && act(() => api.tradingResolve(o.id, true))}>{t.ss.unknownExecuted}</button>
            <button type="button" className="btn secondary" disabled={busy} onClick={() => window.confirm(t.ss.unknownNotConfirm) && act(() => api.tradingResolve(o.id, false))}>{t.ss.unknownNot}</button>
          </span>
        </div>
      ))}
    </section>
  );
}
