import { useEffect, useState } from 'react';
import type { TradingState } from '../../shared/trading';
import { api, type TradingMarket } from '../api';
import { useSettings } from '../settings';
import { signed } from '../screens/stocksmart/text';
import { Dial, MOOD_COLOR } from './MarketPulse';

const MARKETS: TradingMarket[] = ['sa', 'us', 'crypto'];
const FLAG: Record<TradingMarket, string> = { sa: '🇸🇦', us: '🇺🇸', crypto: '₿' };

/** «أسواقي» at the top of «يومك»: one line per desk, its flag, the market's overall mood today and the desk's profit or loss in money. */
export function StockStrip() {
  const { t } = useSettings();
  const s = t.ss;
  const [desks, setDesks] = useState<Partial<Record<TradingMarket, TradingState>>>({});

  useEffect(() => {
    const load = () =>
      MARKETS.forEach((m) =>
        api
          .trading(true, m)
          .then((st) => setDesks((d) => ({ ...d, [m]: st })))
          .catch(() => undefined),
      );
    load();
    const poll = setInterval(() => !document.hidden && load(), 60_000);
    return () => clearInterval(poll);
  }, []);

  const shown = MARKETS.filter((m) => desks[m]);
  if (shown.length === 0) return null;
  const name: Record<TradingMarket, string> = { sa: s.marketSa, us: s.marketUs, crypto: s.marketCrypto };
  const open = (m: TradingMarket) => {
    try {
      localStorage.setItem('maai.stocksMarket', m);
    } catch {
      /* the screen opens on the Saudi desk */
    }
  };

  return (
    <section className="sx" aria-label={s.stripTitle}>
      {shown.map((m) => {
        const st = desks[m]!;
        const tone = st.dayPnl > 0 ? 'up' : st.dayPnl < 0 ? 'down' : '';
        return (
          <a key={m} className={`sx-row${st.halted ? ' halted' : ''}`} href="#/stocks" onClick={() => open(m)} aria-label={`${name[m]} · ${s.open}`} title={name[m]}>
            <span className="sx-flag" aria-hidden="true">{FLAG[m]}</span>
            <span className="sx-cell">
              <span className="sub">{s.stripMarket}</span>
              {st.pulse ? (
                <span className="sx-mood" title={s.pulseMood[st.pulse.mood]}>
                  <Dial score={st.pulse.score} mood={st.pulse.mood} mini />
                  <small style={{ color: MOOD_COLOR[st.pulse.mood] }}>{s.pulseMood[st.pulse.mood]}</small>
                </span>
              ) : (
                <b>—</b>
              )}
            </span>
            <span className="sx-cell">
              <span className="sub">{s.stripMine}</span>
              <b className={`ss-num ${tone}`} dir="ltr">{signed(st.dayPnl)} <small>{st.currency}</small></b>
            </span>
          </a>
        );
      })}
    </section>
  );
}
