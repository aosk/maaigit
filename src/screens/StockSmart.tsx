import { useCallback, useEffect, useRef, useState } from 'react';
import type { TradeEvent, TradingState } from '../../shared/trading';
import { api, onMarket, setTradingMarket, type TradingMarket } from '../api';
import { time } from '../format';
import { useOnRefresh } from '../refresh';
import { useSettings } from '../settings';
import { Stop } from '../components/Icons';
import { AgentOrbit } from '../components/AgentOrbit';
import { MarketPulse } from '../components/MarketPulse';
import { Holders } from '../components/Holders';
import { Calendar, FundamentalsCard, Review, Scorecard, Shariah, WatchOnly } from '../components/DeskAgents';
import { Performance } from '../components/Performance';
import { Feed } from './stocksmart/Feed';
import { Hero } from './stocksmart/Hero';
import { Orders, UnknownOrders } from './stocksmart/Orders';
import { Positions } from './stocksmart/Positions';
import { SettingsPanel } from './stocksmart/SettingsPanel';
import { clock12, executorLabel, type T } from './stocksmart/text';

/**
 * StockSmart: what the trading agents hold and earn today, what they are doing right now (the desk's log, live), and the
 * controls that are the user's alone: stop, resume, real money, the limits, and instructions to the agents.
 */

export function StockSmart() {
  const { t, settings } = useSettings();
  const lang = settings.lang;
  const [market, setMarket] = useState<TradingMarket>(() => {
    try {
      const saved = localStorage.getItem('maai.stocksMarket');
      return saved === 'us' || saved === 'crypto' ? saved : 'sa';
    } catch {
      return 'sa';
    }
  });
  // Point the API's default desk at the one on screen — on commit, not during render: a render that React throws away
  // (StrictMode, a concurrent re-render) must not leave the shared default pointing at a desk that was never shown,
  // where an action from the desk still mounted would act on the wrong market.
  useEffect(() => {
    setTradingMarket(market);
  }, [market]);
  // The desk on screen right now. A reply that was on its way for another desk (a poll, a retry, a slow action)
  // is dropped: shown under the wrong desk, its Stop, limits and LIVE buttons would act on the desk selected.
  const showing = useRef(market);
  showing.current = market;
  const [st, setSt] = useState<TradingState | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const refetch = useRef<ReturnType<typeof setTimeout>>();

  const load = useCallback((background = false) => {
    api
      .trading(background, market)
      .then((s) => {
        if (s.market !== showing.current) return;
        setSt(s);
        setError('');
      })
      .catch((e: Error) => setError(e.message));
  }, [market]);

  useEffect(() => {
    load();
    const poll = setInterval(() => !document.hidden && load(true), 60_000);
    // The log as it happens; the numbers follow a moment after each event.
    let source: EventSource | undefined;
    let again: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    const listen = () => {
      if (closed || typeof EventSource === 'undefined') return;
      source = new EventSource(onMarket('/api/trading/stream', market));
      source.addEventListener('trade', (msg) => {
        let event: TradeEvent;
        try {
          event = JSON.parse((msg as MessageEvent<string>).data) as TradeEvent;
        } catch {
          return;
        }
        setSt((prev) => (prev && prev.market === market && !prev.events.some((e) => e.id === event.id) ? { ...prev, events: [...prev.events, event].slice(-150) } : prev));
        clearTimeout(refetch.current);
        refetch.current = setTimeout(() => load(true), 800);
      });
      // A refused connection (the server restarting after an update) is not retried by the browser: try again shortly.
      source.addEventListener('error', () => {
        if (source?.readyState !== EventSource.CLOSED) return;
        source.close();
        again = setTimeout(listen, 15_000);
      });
    };
    listen();
    return () => {
      closed = true;
      clearInterval(poll);
      clearTimeout(refetch.current);
      clearTimeout(again);
      source?.close();
    };
  }, [load, market]);

  /** Switches between the Tadawul and US desks (remembered on this device). */
  function pickMarket(next: TradingMarket) {
    if (next === market) return;
    try {
      localStorage.setItem('maai.stocksMarket', next);
    } catch {
      // private mode: the choice lasts this visit only
    }
    setSt(null);
    setMarket(next);
  }

  const switcher = (
    <div className="seg ss-market" role="radiogroup" aria-label={t.ss.marketPick}>
      {(['sa', 'us', 'crypto'] as const).map((m) => (
        <button key={m} type="button" role="radio" aria-checked={market === m} onClick={() => pickMarket(m)}>
          {m === 'sa' ? t.ss.marketSa : m === 'us' ? t.ss.marketUs : t.ss.marketCrypto}
        </button>
      ))}
    </div>
  );
  useOnRefresh(() => load());

  async function act(run: () => Promise<TradingState>): Promise<boolean> {
    setBusy(true);
    try {
      const next = await run();
      if (next.market === showing.current) setSt(next);
      setError('');
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (!st) {
    return (
      <div className="screen">
        <h1 className="title">{t.stocks}</h1>
        {switcher}
        {error ? <div className="error" role="alert">{error}</div> : <div className="skeleton" aria-label={t.loading}><span /><span /><span /></div>}
      </div>
    );
  }

  const live = st.mode === 'live';
  return (
    <div className={`screen ss${live ? ' ss-live' : ''}`}>
      <header className="ss-head">
        <div>
          <div className="eyebrow">{st.market === 'us' ? t.ss.subtitleUs : st.market === 'crypto' ? t.ss.subtitleCrypto : t.ss.subtitle}{st.market !== 'crypto' && <> · <Clock st={st} t={t} /></>}</div>
          <h1 className="title">{t.stocks}</h1>
          <div className="sub ss-hours">{st.hoursRiyadh ? t.ss.hours(clock12(st.hoursRiyadh.open, lang), clock12(st.hoursRiyadh.close, lang)) : t.ss.hours247}</div>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <span className={`ss-mode ${st.mode}`}>● {live ? t.ss.live : t.ss.paper}</span>
          {st.halted ? (
            <button className="btn primary" disabled={busy} onClick={() => window.confirm(t.ss.resumeConfirm) && act(api.tradingResume)}>{t.ss.resume}</button>
          ) : (
            <button className="btn ss-stop" disabled={busy} onClick={() => window.confirm(t.ss.stopConfirm) && act(() => api.tradingHalt())}><Stop size={16} />{t.ss.stop}</button>
          )}
        </div>
      </header>

      {switcher}
      {st.market === 'us' && (
        <div className="ss-us-note row wrap" role="note">
          <span className="ss-halal">{t.ss.halalBadge}</span>
          <span className="sub">{t.ss.usNote}</span>
        </div>
      )}
      {st.market === 'crypto' && (
        <div className="ss-us-note row wrap" role="note">
          <span className="ss-halal ss-crypto">{t.ss.cryptoBadge}</span>
          <span className="sub">{t.ss.cryptoNote}</span>
        </div>
      )}
      {st.halted && <div className="error" role="alert">{t.ss.halted(st.haltReason ?? '')}</div>}
      <UnknownOrders st={st} t={t} busy={busy} act={act} />
      {st.caution && (
        <section className="card ss-caution" role="status">
          <b>{t.ss.cautionTitle}</b>
          <p className="sub" dir="auto">{st.caution.reason} · {st.caution.source}</p>
          <p className="sub">{t.ss.cautionRules(st.caution.sectors.map((s) => t.ss.sectorNames[s] ?? s).join('، '), time(st.caution.until, lang))}</p>
          <button type="button" className="btn secondary" style={{ alignSelf: 'flex-start' }} disabled={busy} onClick={() => act(api.tradingCautionEnd)}>{t.ss.cautionEnd}</button>
        </section>
      )}
      {error && <div className="error" role="alert">{error}</div>}

      <div className="ss-grid">
        <div className="ss-col">
          <Hero st={st} t={t} />
          {st.pulse && <MarketPulse pulse={st.pulse} indexName={st.indexName ? (lang === 'ar' ? st.indexName.ar : st.indexName.en) : undefined} />}
          <AgentOrbit st={st} status={executorLabel(st, t)} />
          {st.calendar && <Calendar st={st} />}
          {st.watch?.length > 0 && <WatchOnly st={st} />}
          <Positions st={st} t={t} />
          {st.market === 'us' && <Shariah st={st} busy={busy} act={act} />}
          <FundamentalsCard st={st} />
          <Performance st={st} busy={busy} act={act} />
          <Scorecard st={st} />
          <Review st={st} busy={busy} act={act} />
          {st.market === 'sa' && st.holders && <Holders view={st.holders} universe={st.universe} />}
          <Orders st={st} t={t} lang={lang} />
          <SettingsPanel key={st.market} st={st} t={t} busy={busy} act={act} />
        </div>
        <div className="ss-col ss-side">
          <Feed st={st} t={t} lang={lang} onAsk={(q) => api.tradingAsk(q, lang).then((r) => r.answer)} onKeep={(text) => act(() => api.tradingDirective(text))} />
        </div>
      </div>
    </div>
  );
}

function Clock({ st, t }: { st: TradingState; t: T }) {
  const m = st.clock.minutesToChange;
  return <>{st.clock.open ? t.ss.closesIn(Math.floor(m / 60), m % 60) : t.ss.opensIn(Math.floor(m / 60), m % 60)}</>;
}
