import type { TradingState } from '../../../shared/trading';
import { money, signed, tone, type T } from './text';

/** A small line chart of today's portfolio value. */
function Spark({ points, width = 320, height = 56 }: { points: number[]; width?: number; height?: number }) {
  if (points.length < 2) return <div className="ss-spark-empty" style={{ height }} />;
  const lo = Math.min(...points);
  const hi = Math.max(...points);
  const span = hi - lo || 1;
  // A day that has not moved is a flat line through the middle, not along the bottom.
  const xy = points.map((v, i) => [(i / (points.length - 1)) * width, hi === lo ? height / 2 : height - 3 - ((v - lo) / span) * (height - 8)]);
  const line = `M${xy.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(' L')}`;
  return (
    <svg className="ss-spark" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-hidden="true">
      {hi !== lo && <path d={`${line} L${width} ${height} L0 ${height} Z`} className="area" />}
      <path d={line} className="line" />
    </svg>
  );
}

export function Hero({ st, t }: { st: TradingState; t: T }) {
  const invested = st.positions.reduce((sum, p) => sum + p.qty * (p.price ?? p.avgCost), 0);
  const most = (st.limits.capital * st.limits.dailyLossPct) / 100;
  const used = st.dayPnl < 0 && most > 0 ? Math.min(100, Math.round((-st.dayPnl / most) * 100)) : 0;
  return (
    <section className="ss-hero" aria-label={t.ss.dayPnl}>
      <div className="between">
        <span className="ss-muted">{t.ss.dayPnl}</span>
        <span className="ss-muted">{t.ss.totalPnl} <bdi dir="ltr">{signed(st.totalPnl)}</bdi></span>
      </div>
      <div className={`ss-pnl ${tone(st.dayPnl)}`} dir="ltr">
        {signed(st.dayPnl)} <small>{st.currency} ({st.dayPnlPct > 0 ? '+' : ''}{st.dayPnlPct.toFixed(2)}%)</small>
      </div>
      <Spark points={st.curve.map((c) => c.value)} />
      <div className="ss-kv">
        <div>{t.ss.portfolio}<b dir="ltr">{money(st.portfolioValue)}</b></div>
        <div>{t.ss.invested}<b dir="ltr">{money(invested)}</b></div>
        <div>{t.ss.cash}<b dir="ltr">{money(st.cash)}</b></div>
        <div>{t.ss.tradesToday}<b dir="ltr">{st.ordersToday} / {st.limits.maxOrdersPerDay}</b></div>
      </div>
      <div>
        <div className="ss-muted" style={{ marginBottom: 4 }}>{t.ss.lossLimit(st.limits.dailyLossPct, used)}</div>
        <div className="ss-bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={used} aria-label={t.ss.lossLimit(st.limits.dailyLossPct, used)}><i style={{ width: `${Math.max(2, used)}%` }} /></div>
      </div>
    </section>
  );
}
