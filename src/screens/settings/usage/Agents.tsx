import type { AgentSetting } from '../../../../shared/types';
import { api } from '../../../api';
import { Group } from '../../../components/Group';
import { dayTime } from '../../../format';
import { useSettings } from '../../../settings';
import { agentWords } from './audit';
import { useOverview } from './useOverview';

/**
 * MAAI's agents, each with its switch and what it asks before doing, and the stocks agents: who decides, with what
 * money, and when they last ran.
 */
export function Agents({ open }: { open?: string }) {
  const { t, settings } = useSettings();
  const ag = t.us.ag;
  const { data, error, reload } = useOverview();
  const trading = data?.status.trading;

  async function flip(agent: AgentSetting) {
    try {
      await api.setAgent(agent.id, !agent.enabled);
    } catch {
      // The list reloaded below shows what the server really has.
    }
    reload();
  }

  return (
    <>
      {error && <div className="error" role="alert"><bdi dir="auto">{error}</bdi></div>}

      <Group id="agents" title={ag.title} defaultOpen openNow={open === 'agents'}>
        <section className="card">
          {!data && !error && <div className="skeleton"><span /><span /></div>}
          {data && <span className="sub">{ag.model}: {data.status.aiConfigured ? <bdi dir="ltr">{data.status.model}</bdi> : ag.demo}</span>}
          <ul className="pp-list">
            {data?.agents.map((a) => {
              const words = agentWords(a, ag);
              return (
                <li key={a.id} className="pp-row us-row between">
                  <div className="us-grow">
                    <strong><bdi dir="auto">{words.name}</bdi></strong>
                    <div className="sub">{ag.asks}: <bdi dir="auto">{words.asks}</bdi></div>
                  </div>
                  <div className="row us-fixed">
                    <span className={`md-pill ${a.enabled ? 'ok' : 'off'}`}>{a.enabled ? ag.running : ag.paused}</span>
                    <button role="switch" className="switch" aria-checked={a.enabled} aria-label={ag.enable(words.name)} onClick={() => void flip(a)}>
                      <span />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      </Group>

      {trading && (
        <Group id="stock-agents" title={ag.stocks} openNow={open === 'stock-agents'}>
          <section className="card">
            <span className="sub">{ag.stocksNote}</span>
            <div className="row wrap">
              <span className={`md-pill ${trading.agentsCanDecide ? 'ok' : 'off'}`}>{trading.agentsCanDecide ? ag.deciding : ag.rule}</span>
              <span className={`md-pill ${trading.mode === 'live' ? 'fail' : 'us-done'}`}>{trading.mode === 'live' ? ag.live : ag.paper}</span>
              {trading.halted && <span className="md-pill fail">{ag.stopped}</span>}
              <span className="sub">{ag.lastRound(trading.lastRoundAt ? dayTime(trading.lastRoundAt, settings.lang) : ag.notYet)}</span>
            </div>
            {trading.agentErrors.map((e) => <div key={e} className="us-alert"><bdi dir="auto">{e}</bdi></div>)}
            <a className="us-go" href="#/stocks">{ag.openStocks}</a>
          </section>
        </Group>
      )}
    </>
  );
}
