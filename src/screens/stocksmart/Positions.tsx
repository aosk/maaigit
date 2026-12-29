import type { TradingState } from '../../../shared/trading';
import { signed, tone, type T } from './text';

export function Positions({ st, t }: { st: TradingState; t: T }) {
  const name = (symbol: string) => st.universe.find((i) => i.symbol === symbol);
  return (
    <>
      <h2 className="h2 sec ss-sec-pos">{t.ss.positions}</h2>
      {st.positions.length === 0 ? <p className="sub ss-empty">{t.ss.noPositions}</p> : <section className="card flush">
        {st.positions.map((p) => {
          const price = p.price ?? p.avgCost;
          const pnl = (price - p.avgCost) * p.qty;
          const pct = p.avgCost > 0 ? ((price - p.avgCost) / p.avgCost) * 100 : 0;
          const i = name(p.symbol);
          return (
            <div key={p.symbol} className="ss-pos">
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="ss-sym"><bdi>{i?.nameAr ?? p.symbol}</bdi> · <bdi dir="ltr">{p.symbol}</bdi></div>
                <div className="sub">{st.fractional ? <bdi dir="ltr">{p.qty} {p.symbol}</bdi> : t.ss.shares(p.qty)} · {t.ss.avg(p.avgCost.toFixed(2))} · <bdi dir="ltr">{price.toFixed(2)}</bdi></div>
              </div>
              <div style={{ textAlign: 'end' }}>
                <div className={`ss-num ${tone(pnl)}`} dir="ltr">{signed(pnl)}</div>
                <div className="sub" dir="ltr">{pct > 0 ? '+' : ''}{pct.toFixed(2)}%</div>
              </div>
            </div>
          );
        })}
      </section>}
    </>
  );
}
