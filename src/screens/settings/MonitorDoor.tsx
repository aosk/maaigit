import { useEffect, useState } from 'react';
import type { AdminOverview, CloudUsage, Gauge, HealthLevel, HealthReport, RenderUsage, UsageLevel } from '../../../shared/types';
import { api } from '../../api';
import { claudeLoad, compactRounded } from '../../admin/usageMath';
import { Group } from '../../components/Group';
import { MonitorPanel } from '../../components/MonitorPanel';
import { dayTime } from '../../format';
import { useOnRefresh } from '../../refresh';
import { useSettings } from '../../settings';
import { healthCount } from './attention';

const RANK: Record<HealthLevel, number> = { fail: 0, warn: 1, ok: 2, off: 3 };
const usd = (n: number) => `$${n.toFixed(n < 10 ? 2 : 0)}`;

/**
 * Monitoring & cost, in the app's own language: what works and what does not (with what to do), what Claude cost
 * today and this month, and how loaded the server is. The same numbers as the admin portal, which keeps the detail.
 */
export function MonitorDoor({ siteConfigured, open }: { siteConfigured: boolean; open?: string }) {
  const { t, settings } = useSettings();
  const m = t.cc.mo;
  const [health, setHealth] = useState<HealthReport | null | undefined>(undefined);
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [cloud, setCloud] = useState<CloudUsage | null | undefined>(undefined);
  const [render, setRender] = useState<RenderUsage | null | undefined>(undefined);

  const load = () => {
    api.health(true).then(setHealth, () => setHealth(null));
    api.admin(true).then(setOverview, () => {});
    api.adminCloud().then(setCloud, () => setCloud(null));
    api.adminRender().then(setRender, () => setRender(null));
  };
  useEffect(load, []);
  useOnRefresh(load);

  const checks = health ? [...health.checks].filter((c) => c.status !== 'off').sort((a, b) => RANK[a.status] - RANK[b.status]) : [];
  const wrong = checks.filter((c) => c.status !== 'ok');
  const fine = checks.filter((c) => c.status === 'ok');
  const count = health ? healthCount(health) : null;
  const load14 = overview ? claudeLoad(overview.usageLog, overview.status.location.timezone) : null;
  const levelWord = (l: UsageLevel) => m.level[l];
  const local = render?.self?.memory || render?.self?.cpu ? { memory: render.self.memory ?? render.local.memory, cpu: render.self.cpu ?? render.local.cpu, disk: render.local.disk } : render?.local;
  const up = render ? { d: Math.floor(render.local.uptimeSec / 86_400), h: Math.floor((render.local.uptimeSec % 86_400) / 3600) } : null;

  return (
    <>
      <section className="card" aria-labelledby="mo-health">
        <div className="between wrap">
          <strong id="mo-health">{m.health}</strong>
          {health && <span className={`md-pill ${health.status}`}>{m.overall[health.status]}</span>}
        </div>
        {health === undefined && <div className="skeleton"><span /><span /></div>}
        {health === null && <p className="sub">{m.unavailable}</p>}
        {health && count && (
          <>
            <span className="sub">{t.cc.tile.health(count.ok, count.all)} · {m.checkedAt(dayTime(health.checkedAt, settings.lang))}</span>
            {wrong.length > 0 && (
              <ul className="md-checks">
                {wrong.map((c) => (
                  <li key={c.id} className={c.status}>
                    <strong>{c.status === 'fail' ? t.cc.notWorking(t.cc.checks[c.id] ?? c.name) : t.cc.needsLook(t.cc.checks[c.id] ?? c.name)}</strong>
                    <span className="sub" dir="auto">{c.detail}</span>
                    {c.fix && <span className="sub"><strong>{m.fix}: </strong><bdi dir="auto">{c.fix}</bdi></span>}
                  </li>
                ))}
              </ul>
            )}
            <div className="md-fine">
              {fine.map((c) => <span key={c.id}>✓ {t.cc.checks[c.id] ?? c.name}</span>)}
            </div>
          </>
        )}
      </section>

      <Group id="cost" title={m.cost} defaultOpen openNow={open === 'cost'}>
        <section className="card">
          <div className="md-nums">
            {cloud?.cost && <Num label={m.claudeToday} value={usd(cloud.cost.today)} />}
            {cloud?.cost && <Num label={m.claude30} value={usd(cloud.cost.last30)} />}
            {load14 && <Num label={m.tokensToday} value={compactRounded(load14.today)} sub={`${m.requests(load14.requests)}${load14.avg ? ` · ${m.vsUsual((load14.today / load14.avg).toFixed(1))}` : ''}`} level={load14.level} word={levelWord(load14.level)} />}
            {render?.monthly && <Num label={m.monthly} value={usd(render.monthly.usd)} level={render.monthly.level} word={levelWord(render.monthly.level)} />}
          </div>
          {cloud === undefined && !load14 && <div className="skeleton"><span /><span /></div>}
          {cloud && !cloud.cost && <p className="sub">{m.noCost}</p>}
          {cloud === null && !load14 && <p className="sub">{m.unavailable}</p>}
        </section>
      </Group>

      <Group id="server" title={m.server} openNow={open === 'server'}>
        <section className="card">
          {render === undefined && <div className="skeleton"><span /><span /></div>}
          {render === null && <p className="sub">{m.unavailable}</p>}
          {local && (
            <>
              <Bar label={m.memory} g={local.memory} word={levelWord} />
              <Bar label={m.cpu} g={local.cpu} word={levelWord} />
              {local.disk && <Bar label={m.disk} g={local.disk} word={levelWord} />}
              {up && <span className="sub">{m.uptime(up.d, up.h)}</span>}
            </>
          )}
        </section>
      </Group>

      <Group id="monitor" title={t.cc.items.site} hint={t.mon.hint} openNow={open === 'monitor'}>
        <MonitorPanel configured={siteConfigured} />
      </Group>

      <a className="card link-row" href="#/admin">
        <strong>{m.details}</strong>
      </a>
    </>
  );
}

function Num({ label, value, sub, level, word }: { label: string; value: string; sub?: string; level?: UsageLevel; word?: string }) {
  return (
    <div className="md-num">
      <span className="sub">{label}</span>
      <strong dir="ltr">{value}</strong>
      {level && word && <span className={`md-pill lv-${level}`}>{word}</span>}
      {sub && <span className="sub">{sub}</span>}
    </div>
  );
}

function Bar({ label, g, word }: { label: string; g: Gauge; word: (l: UsageLevel) => string }) {
  const pct = Math.round(g.pct ?? 0);
  const level = g.level ?? 'low';
  return (
    <div className="md-bar">
      <div className="between">
        <span>{label}</span>
        <span className="sub"><bdi dir="ltr">{g.pct === undefined ? `${Math.round(g.used)} ${g.unit}` : `${pct}%`}</bdi> · {word(level)}</span>
      </div>
      <span className={`md-track lv-${level}`} role="img" aria-label={`${label} ${pct}%`}><span style={{ width: `${Math.min(100, Math.max(2, pct))}%` }} /></span>
    </div>
  );
}
