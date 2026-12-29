import { useState, type FormEvent } from 'react';
import type { TradeLimits, TradingState } from '../../../shared/trading';
import { api } from '../../api';
import { latinDigits } from '../../digits';
import { ChartUp, Chevron } from '../../components/Icons';
import type { T } from './text';

const LIMIT_KEYS: (keyof TradeLimits)[] = ['capital', 'maxOrder', 'maxPerSymbolPct', 'maxPerSectorPct', 'maxOrdersPerDay', 'dailyLossPct', 'cycleMinutes'];

export function SettingsPanel({ st, t, busy, act }: { st: TradingState; t: T; busy: boolean; act: (run: () => Promise<TradingState>) => Promise<boolean> }) {
  const [limits, setLimits] = useState<Record<string, string>>(() => Object.fromEntries(LIMIT_KEYS.map((k) => [k, String(st.limits[k])])));
  const [saved, setSaved] = useState(false);
  const [confirmLive, setConfirmLive] = useState('');
  const [keys, setKeys] = useState<{ key: string; signSecret: string } | null>(null);
  const sectors = [...new Set(st.universe.map((i) => i.sector))];

  async function saveLimits(e: FormEvent) {
    e.preventDefault();
    // Only what was changed is sent: the other limits may have moved since this form opened (another device).
    const changed = Object.fromEntries(LIMIT_KEYS.filter((k) => latinDigits(limits[k]).trim() !== String(st.limits[k])).map((k) => [k, Number(latinDigits(limits[k]))]));
    if (Object.keys(changed).length === 0) return;
    if (!(await act(() => api.tradingLimits(changed)))) return;
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  }

  return (
    <details className="group ss-settings">
      <summary className="group-head"><span className="h2" style={{ fontSize: '1.05em' }}>{t.ss.settings}</span><Chevron size={20} /></summary>
      <div className="group-body" style={{ padding: '0 16px 16px', gap: 16 }}>
        <form className="ss-limits" onSubmit={saveLimits}>
          {LIMIT_KEYS.map((k) => (
            <div key={k} className="field">
              <label htmlFor={`lim-${k}`}>{st.currency === 'USD' ? t.ss.limits[k].replace('ر.س', '$').replace('SAR', 'USD') : t.ss.limits[k]}</label>
              <input id={`lim-${k}`} inputMode="decimal" dir="ltr" value={limits[k]} onChange={(e) => setLimits({ ...limits, [k]: e.target.value })} />
            </div>
          ))}
          <button className="btn primary" disabled={busy}>{saved ? `✓ ${t.ss.saved}` : t.ss.saveLimits}</button>
        </form>

        <div>
          <div className="section-label">{t.ss.sectors}</div>
          <div className="row wrap" style={{ gap: 6 }}>
            {sectors.map((s) => {
              const on = !st.excluded.includes(s);
              return (
                <button key={s} type="button" className={`ss-toggle${on ? ' on' : ''}`} aria-pressed={on} disabled={busy} onClick={() => act(() => api.tradingExcluded(on ? [...st.excluded, s] : st.excluded.filter((x) => x !== s)))}>
                  {t.ss.sectorNames[s] ?? s}
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <div className="section-label">{t.ss.styleTitle}</div>
          <div className="seg" role="radiogroup" aria-label={t.ss.styleTitle}>
            {(['conservative', 'balanced', 'aggressive'] as const).map((x) => (
              <button key={x} type="button" role="radio" aria-checked={st.style === x} disabled={busy} onClick={() => act(() => api.tradingStyle(x))}>{t.ss.styleNames[x]}</button>
            ))}
          </div>
          <p className="sub">{t.ss.styleHints[st.style]} {t.ss.styleTake(st.takePct)}</p>
          <p className="sub">{t.ss.styleSame}</p>
        </div>

        <div>
          <div className="section-label">{t.ss.cautionAutoTitle}</div>
          <div className="seg" role="radiogroup" aria-label={t.ss.cautionAutoTitle}>
            <button type="button" role="radio" aria-checked={st.cautionAuto} disabled={busy} onClick={() => act(() => api.tradingCautionAuto(true))}>{t.ss.on}</button>
            <button type="button" role="radio" aria-checked={!st.cautionAuto} disabled={busy} onClick={() => act(() => api.tradingCautionAuto(false))}>{t.ss.off}</button>
          </div>
          <p className="sub">{t.ss.cautionAutoHint}</p>
        </div>

        <div>
          <div className="section-label">{t.ss.deciderTitle}</div>
          <div className="seg" role="radiogroup" aria-label={t.ss.deciderTitle}>
            <button type="button" role="radio" aria-checked={st.decider === 'claude'} disabled={busy} onClick={() => act(() => api.tradingDecider('claude'))}>{t.ss.deciderClaude}</button>
            <button type="button" role="radio" aria-checked={st.decider === 'rules'} disabled={busy} onClick={() => act(() => api.tradingDecider('rules'))}>{t.ss.deciderRules}</button>
          </div>
          <p className="sub">{st.decider === 'rules' ? t.ss.deciderRulesHint : t.ss.deciderClaudeHint}</p>
        </div>

        <div>
          <div className="section-label">{t.ss.agents}</div>
          <div className="row wrap" style={{ gap: 6 }}>
            {st.agents.filter((a) => a.id === 'technical' || a.id === 'news' || a.id === 'decision').map((a) => (
              <button key={a.id} type="button" className={`ss-toggle${a.enabled ? ' on' : ''}`} aria-pressed={a.enabled} disabled={busy} onClick={() => act(() => api.tradingAgent(a.id, !a.enabled))}>
                {t.ss.agentNames[a.id]}
              </button>
            ))}
            {st.clock.open && !st.halted && <button type="button" className="btn secondary" disabled={busy} onClick={() => act(api.tradingRound)}><ChartUp size={16} />{t.ss.runNow}</button>}
          </div>
        </div>

        <div>
          <div className="section-label">{t.ss.instructions}</div>
          {st.directives.length === 0 && <p className="sub">{t.ss.noInstructions}</p>}
          <ul className="ss-directives">
            {st.directives.map((d) => (
              <li key={d.id} className="between">
                <span dir="auto">{d.text}</span>
                <button className="link-btn" disabled={busy} onClick={() => act(() => api.tradingRemoveDirective(d.id))}>{t.ss.remove}</button>
              </li>
            ))}
          </ul>
        </div>

        {!st.liveAllowed ? (
          <div>
            <div className="section-label">{t.ss.mode}: {t.ss.paperLong}</div>
            <p className="sub">{t.ss.usPaperOnly}</p>
          </div>
        ) : (<>
        <div>
          <div className="section-label">{t.ss.mode}: {st.mode === 'live' ? t.ss.liveLong : t.ss.paperLong}</div>
          {st.mode === 'live' ? (
            <button className="btn secondary" disabled={busy} onClick={() => act(() => api.tradingMode('paper'))}>{t.ss.backToPaper}</button>
          ) : (
            <div className="ss-golive">
              <p className="sub">{t.ss.liveNeeds}</p>
              <div className="row wrap" style={{ gap: 8 }}>
                <input className="ss-confirm" value={confirmLive} onChange={(e) => setConfirmLive(e.target.value)} placeholder={t.ss.typeLive} aria-label={t.ss.typeLive} dir="ltr" />
                <button className="btn ss-live-btn" disabled={busy || confirmLive !== 'LIVE'} onClick={() => act(() => api.tradingMode('live', confirmLive))}>{t.ss.goLive}</button>
              </div>
            </div>
          )}
        </div>

        <div>
          <div className="section-label">{t.ss.bot}</div>
          {keys && (
            <div className="banner" role="status">
              <p>{t.ss.botKeyShown}</p>
              <div className="ss-secret"><span>{t.ss.botKey}</span><code dir="ltr">{keys.key}</code></div>
              <div className="ss-secret"><span>{t.ss.botSecret}</span><code dir="ltr">{keys.signSecret}</code></div>
            </div>
          )}
          <div className="row wrap" style={{ gap: 8 }}>
            <button className="btn secondary" disabled={busy} onClick={async () => {
              if (st.executor.connected && !window.confirm(t.ss.newBotKeyConfirm)) return;
              try {
                setKeys(await api.tradingBotKey());
                // Shown for two minutes, long enough to copy, then hidden.
                setTimeout(() => setKeys(null), 120_000);
              } catch (e) {
                window.alert((e as Error).message);
              }
            }}>{st.executor.connected ? t.ss.newBotKey : t.ss.connectBot}</button>
            {st.executor.connected && <button className="btn danger" disabled={busy} onClick={() => window.confirm(t.ss.disconnectConfirm) && act(api.tradingRevokeBot).then(() => setKeys(null))}>{t.ss.disconnectBot}</button>}
          </div>
        </div>
        </>)}
      </div>
    </details>
  );
}
