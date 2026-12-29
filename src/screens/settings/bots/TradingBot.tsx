import type { TradingSummary } from '../../../../shared/trading';
import { Group } from '../../../components/Group';
import { dayTime } from '../../../format';
import { useSettings } from '../../../settings';
import { Coded } from './BotSetup';
import { pillOf, tradingState } from './summary';

/**
 * The trading bot (the Broker desktop bot of Stocks), beside the WhatsApp bot so both bots are reviewed in one
 * place. Its key is made and revoked in Stocks itself (where going live is decided), so this shows its state and
 * links there.
 */
export function TradingBot({ s, open }: { s: TradingSummary; open?: string }) {
  const { t, settings } = useSettings();
  const r = t.bt.trading;
  const b = s.bot;
  const state = tradingState(s);
  return (
    <Group id="trading-bot" title={r.title} hint={r.state[state.word]} openNow={open === 'trading-bot'}>
      <section className="card" aria-label={r.title}>
        <div className="between wrap">
          <strong>{r.status}</strong>
          <span className={`md-pill ${pillOf(state.level)}`}>{r.state[state.word]}</span>
        </div>
        <span className="sub">{r.about}</span>
        <dl className="bt-facts">
          <div><dt>{r.lastSeen}</dt><dd>{b.lastSeen ? dayTime(b.lastSeen, settings.lang) : '—'}</dd></div>
          <div><dt>{r.desk}</dt><dd>{s.mode === 'live' ? r.live : r.paper}{s.halted && ` · ${r.stopped}`}</dd></div>
        </dl>
        {!b.connected && <span className="sub wrap-anywhere"><Coded parts={r.howTo} /></span>}
        <a className="btn secondary bt-go" href="#/stocks">{b.connected ? r.manage : r.connect}</a>
      </section>
    </Group>
  );
}
