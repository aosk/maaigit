import { useCallback, useEffect, useState } from 'react';
import { OWNER_FIRST_NAME } from '../../../shared/owner';
import type { CloudUsage, Gauge, HealthCheck, HealthLevel, HealthReport, RenderUsage, UsageLevel } from '../../../shared/types';
import { api } from '../../api';
import { levelOf, worstLevel } from './usage/levels';
import { claudeLoad, compactRounded, hourIn } from './usage/usageMath';
import { Group } from '../../components/Group';
import { ago, dayTime } from '../../format';
import { useOnRefresh } from '../../refresh';
import { useSettings } from '../../settings';
import { awaySince } from './usage/audit';
import { AREAS, LINKS, areaView, dayPart, fixLink, headline, healthParts, lastSeen, markSeen, said } from './usage/health';
import { clock, mb, usd } from './usage/numbers';
import { Legend, LevelPill, Meter, Spark, Tile } from './usage/parts';
import { useOverview } from './usage/useOverview';

const DOT: Record<HealthLevel, string> = { ok: 'ok', warn: 'warn', fail: 'bad', off: 'off' };

/**
 * Monitoring & cost, in the app's own language: a sentence on how things are, what needs the user (with what to do
 * and where), what happened since the last look, every part by area, what Claude and the hosting cost, and how
 * loaded the server is. Everything the admin portal's overview showed.
 */
export function MonitorDoor({ open }: { open?: string }) {
  const { t, settings } = useSettings();
  const m = t.cc.mo;
  const u = t.us.mo;
  const lang = settings.lang;
  const [health, setHealth] = useState<HealthReport | null>(null);
  const [healthError, setHealthError] = useState('');
  const [checking, setChecking] = useState(false);
  const { data: overview, reload: reloadOverview } = useOverview();
  const [cloud, setCloud] = useState<CloudUsage | null | undefined>(undefined);
  const [render, setRender] = useState<RenderUsage | null | undefined>(undefined);
  // Read once per visit: the moment the page opened, and the last visit before it.
  const [{ now, since }] = useState(() => {
    const at = Date.now();
    return { now: at, since: lastSeen(at) };
  });

  const loadHealth = useCallback((background = false) => api.health(background).then((r) => { setHealth(r); setHealthError(''); }).catch((e: Error) => setHealthError(e.message)), []);
  const loadRender = useCallback((refresh = false) => api.adminRender(refresh).then(setRender, () => setRender((was) => was ?? null)), []);
  const loadCloud = useCallback(() => api.adminCloud().then(setCloud, () => setCloud((was) => was ?? null)), []);

  // Health again every half minute and the server's load every minute, quietly, while the screen is showing.
  useEffect(() => {
    void loadHealth();
    void loadRender();
    void loadCloud();
    const healthTimer = setInterval(() => document.hidden || void loadHealth(true), 30_000);
    const renderTimer = setInterval(() => document.hidden || void loadRender(), 60_000);
    return () => {
      clearInterval(healthTimer);
      clearInterval(renderTimer);
    };
  }, [loadHealth, loadRender, loadCloud]);
  useOnRefresh(() => {
    void loadHealth(true);
    void loadRender();
    void loadCloud();
  });

  // Leaving remembers this visit for "since you last looked".
  useEffect(() => {
    const leave = () => markSeen();
    window.addEventListener('pagehide', leave);
    return () => {
      window.removeEventListener('pagehide', leave);
      markSeen();
    };
  }, []);

  /** "Check now": everything is checked again, and Render is asked afresh. */
  const checkNow = () => {
    setChecking(true);
    reloadOverview();
    void Promise.all([loadHealth(), loadRender(true)]).finally(() => setChecking(false));
  };

  const name = (c: HealthCheck) => t.cc.checks[c.id] ?? c.name;
  const detail = (c: HealthCheck) => said(c, lang).detail;
  const fix = (c: HealthCheck) => said(c, lang).fix;
  // An Arabic line can begin with a Latin name (a key, Render): it still reads right to left.
  const dirOf = (c: HealthCheck) => (lang === 'ar' && c.ar ? 'rtl' : 'auto');
  const parts = healthParts(health);
  const line = headline(health);
  const sentence = line.kind === 'looking' ? u.looking : line.kind === 'all' ? u.allWorking(line.working) : line.kind === 'one' ? u.oneNeeds(name(line.check)) : u.manyNeed(line.count, line.stopped);
  const tz = overview?.status.location.timezone ?? 'Asia/Riyadh';
  const away = awaySince(overview?.audit ?? [], since);
  const trading = overview?.status.trading;

  const load14 = overview ? claudeLoad(overview.usageLog, tz) : null;
  const levelWord = (l: UsageLevel) => m.level[l];
  const self = render?.self;
  const local = render?.self?.memory || render?.self?.cpu ? { memory: render.self.memory ?? render.local.memory, cpu: render.self.cpu ?? render.local.cpu, disk: render.local.disk } : render?.local;
  const up = render ? { d: Math.floor(render.local.uptimeSec / 86_400), h: Math.floor((render.local.uptimeSec % 86_400) / 3600) } : null;
  const overall = worstLevel([local?.memory.level, local?.cpu.level, local?.disk?.level, self?.requests?.level, render?.monthly?.level, load14?.level]);
  /** What a gauge is measured against: megabytes used of the limit, or the busiest moment of so many processors. */
  const amount = (g: Gauge, kind: 'size' | 'cpu') => (g.pct === undefined || g.limit === undefined ? undefined : kind === 'cpu' ? (self?.cpu ? u.cpu24(g.limit) : u.cpuHour(g.limit)) : t.us.h.of(mb(g.used), mb(g.limit)));

  return (
    <>
      <section className="card" aria-labelledby="mo-health">
        <span className="sub">{u.hello(u.greet[dayPart(hourIn(tz, new Date(now)))], OWNER_FIRST_NAME[lang])}</span>
        <div className="us-hero">
          <div className="us-grow">
            <div className="between wrap">
              <strong id="mo-health">{m.health}</strong>
              {health && <span className={`md-pill ${health.status}`}>{m.overall[health.status]}</span>}
            </div>
            <p className="us-headline" role="status">{sentence}</p>
          </div>
          {health && <Ring pct={parts.pct} level={health.status} label={u.ring(parts.pct)} />}
        </div>
        {healthError && <div className="error" role="alert">{u.noAnswer} <bdi dir="auto">{healthError}</bdi></div>}
        {!health && !healthError && <div className="skeleton"><span /><span /></div>}
        {health && (
          <>
            <span className="sub">{u.counts(parts.working, parts.needs.length, parts.off)} · {m.checkedAt(dayTime(health.checkedAt, lang))}</span>
            <span className="sub">{u.upSince(dayTime(health.startedAt, lang))}{health.version ? ` · ${u.version(health.version)}` : ''} · {u.alerted}</span>
          </>
        )}
        <button className="btn secondary us-start" type="button" disabled={checking} onClick={checkNow}>{checking ? u.checking : u.checkNow}</button>
        {parts.needs.length > 0 && (
          <ul className="md-checks" aria-label={u.attention}>
            {parts.needs.map((c) => (
              <li key={c.id} className={c.status}>
                <strong>{c.status === 'fail' ? t.cc.notWorking(name(c)) : t.cc.needsLook(name(c))}</strong>
                <span className="sub" dir={dirOf(c)}>{detail(c)}</span>
                {fix(c) && <span className="sub"><strong>{m.fix}: </strong><bdi dir={dirOf(c)}>{fix(c)}</bdi></span>}
                {fixLink(c) && <a className="us-go" href={fixLink(c)}>{u.openFix}</a>}
              </li>
            ))}
          </ul>
        )}
        {health && (
          <div className="md-fine">
            {health.checks.filter((c) => c.status === 'ok').map((c) => <span key={c.id}>✓ {name(c)}</span>)}
          </div>
        )}
      </section>

      <Group id="mo-since" title={u.since} hint={ago(new Date(since), lang, now)} defaultOpen openNow={open === 'mo-since'}>
        <section className="card">
          {away.entries.length === 0 ? (
            <p className="sub">{u.quiet}</p>
          ) : (
            <>
              <span className="sub">{u.awayLine(away.entries.length, away.approved, away.problems)}</span>
              <ol className="us-timeline">
                {away.entries.slice(0, 5).map((a) => (
                  <li key={a.id} className={`us-t-${a.outcome}`}>
                    <span className="sub">{clock(a.at, lang, tz)}</span>
                    <span className="us-grow"><bdi dir="auto">{a.event}</bdi></span>
                    <span className="us-t-out">{u.outcome[a.outcome]}</span>
                  </li>
                ))}
              </ol>
              {away.entries.length > 5 && <a className="us-go" href={LINKS.log}>{u.allInLog(away.entries.length)}</a>}
            </>
          )}
        </section>
      </Group>

      <Group id="mo-parts" title={u.parts} hint={health ? u.counts(parts.working, parts.needs.length, parts.off) : undefined} openNow={open === 'mo-parts'}>
        {!health && <section className="card">{healthError ? <p className="sub">{m.unavailable}</p> : <div className="skeleton"><span /><span /></div>}</section>}
        {health && AREAS.map((area) => {
          const v = areaView(health, area.id);
          const stocks = area.id === 'stocks' ? trading : undefined;
          if (!v && !stocks) return null;
          return (
            <section key={area.id} className="card" aria-label={u.areas[area.id]}>
              <div className="between">
                <strong>{u.areas[area.id]}</strong>
                {v && <span className={`md-pill ${v.worst}`}>{v.issues ? u.toLook(v.issues) : v.set.length ? u.allOk : u.notSet}</span>}
              </div>
              {stocks && (
                <span className="sub">
                  <strong>{stocks.halted ? u.stocksMode.stopped : stocks.mode === 'live' ? u.stocksMode.live : u.stocksMode.paper}</strong> · {stocks.marketOpen ? u.market.open : u.market.closed} · {u.decider[stocks.decider]}
                </span>
              )}
              {v?.set.map((c) => (
                <details key={c.id} className="us-part">
                  <summary className="us-part-head">
                    <span className={`cc-dot ${DOT[c.status]}`} aria-hidden="true" />
                    <span className="us-grow">{name(c)}</span>
                    <span className={`us-word ${c.status}`}>{u.word[c.status]}</span>
                  </summary>
                  <div className="sub"><bdi dir={dirOf(c)}>{detail(c)}</bdi></div>
                  {fix(c) && <div className="sub"><strong>{m.fix}: </strong><bdi dir={dirOf(c)}>{fix(c)}</bdi></div>}
                </details>
              ))}
              {v && v.notSet.length > 0 && (
                <details className="us-part">
                  <summary className="us-part-head sub">{u.notSetList(v.notSet.length, v.notSet.map(name).join(lang === 'ar' ? '، ' : ', '))}</summary>
                  {v.notSet.map((c) => (
                    <div key={c.id} className="us-off-row">
                      <strong>{name(c)}</strong> <span className="sub"><bdi dir={dirOf(c)}>{detail(c)}</bdi></span>
                      {fix(c) && <div className="sub"><strong>{m.fix}: </strong><bdi dir={dirOf(c)}>{fix(c)}</bdi></div>}
                    </div>
                  ))}
                </details>
              )}
              {area.link && area.id !== 'core' && <a className="us-go" href={area.link}>{u.areaLinks[area.id]}</a>}
            </section>
          );
        })}
      </Group>

      <Group id="cost" title={m.cost} defaultOpen openNow={open === 'cost'}>
        <section className="card">
          {render && (
            <div className="between wrap">
              <LevelPill level={overall} label={u.overall(levelWord(overall))} />
              <Legend />
            </div>
          )}
          <div className="md-nums">
            {cloud?.cost && <Tile label={m.claudeToday} value={usd(cloud.cost.today)} />}
            {cloud?.cost && <Tile label={m.claude30} value={usd(cloud.cost.last30)} sub={u.todayFrom(usd(cloud.cost.today))} level={levelOf(cloud.cost.last30, 30, 100)} />}
            {load14 && (
              <Tile
                label={m.tokensToday}
                value={compactRounded(load14.today)}
                sub={`${m.requests(load14.requests)}${load14.avg ? ` · ${m.vsUsual((load14.today / load14.avg).toFixed(1))} · ${u.usual(compactRounded(load14.avg))}` : ''}`}
                level={load14.level}
                series={load14.series}
              />
            )}
            {render?.monthly ? (
              <Tile label={m.monthly} value={usd(render.monthly.usd)} sub={u.paid(render.monthly.running)} level={render.monthly.level} />
            ) : (
              render && <Tile label={u.renderCost} value="—" sub={render.reports === 'needs-key' ? u.addKey : <bdi dir="auto">{render.message}</bdi>} />
            )}
          </div>
          {cloud === undefined && !load14 && <div className="skeleton"><span /><span /></div>}
          {cloud && !cloud.cost && <p className="sub">{m.noCost}</p>}
          {cloud === null && !load14 && <p className="sub">{m.unavailable}</p>}
          <a className="us-go" href={LINKS.tokens}>{u.detail}</a>
        </section>
      </Group>

      <Group id="server" title={m.server} openNow={open === 'server'}>
        <section className="card">
          {render === undefined && <div className="skeleton"><span /><span /></div>}
          {render === null && <p className="sub">{m.unavailable}</p>}
          {local && (
            <>
              <Bar label={m.memory} g={local.memory} word={levelWord} amount={amount(local.memory, 'size')} />
              <Bar label={m.cpu} g={local.cpu} word={levelWord} amount={amount(local.cpu, 'cpu')} />
              {local.disk && <Bar label={m.disk} g={local.disk} word={levelWord} amount={amount(local.disk, 'size')} />}
              {self?.requests && (
                <div className="md-bar">
                  <div className="between">
                    <span>{u.errors24}</span>
                    <span className="sub"><bdi dir="ltr">{self.requests.errorRate}%</bdi> · {levelWord(self.requests.level)}</span>
                  </div>
                  <Meter pct={Math.min(100, self.requests.errorRate * 10)} level={self.requests.level} marks={[10, 50]} />
                  <span className="sub">{u.errorsOf(self.requests.errors24h, compactRounded(self.requests.total24h))}</span>
                  <Spark values={self.requests.series} level={self.requests.level} />
                </div>
              )}
              {up && <span className="sub">{m.uptime(up.d, up.h)}</span>}
            </>
          )}
          <a className="us-go" href={LINKS.tokens}>{u.detail}</a>
        </section>
      </Group>
    </>
  );
}

/** The ring: the share of the parts set up that are working. */
function Ring({ pct, level, label }: { pct: number; level: HealthReport['status']; label: string }) {
  const r = 26;
  const c = 2 * Math.PI * r;
  return (
    <svg className={`us-ring ${level}`} width="64" height="64" viewBox="0 0 64 64" role="img" aria-label={label}>
      <circle className="us-ring-track" cx="32" cy="32" r={r} fill="none" strokeWidth="7" />
      <circle cx="32" cy="32" r={r} fill="none" stroke="currentColor" strokeWidth="7" strokeLinecap="round" strokeDasharray={`${(pct / 100) * c} ${c}`} transform="rotate(-90 32 32)" />
      <text x="32" y="37" textAnchor="middle" fontSize="15" fontWeight="700" fill="currentColor" style={{ direction: 'ltr' }}>{pct}%</text>
    </svg>
  );
}

function Bar({ label, g, word, amount }: { label: string; g: Gauge; word: (l: UsageLevel) => string; amount?: string }) {
  const pct = Math.round(g.pct ?? 0);
  const level = g.level ?? 'low';
  return (
    <div className="md-bar">
      <div className="between">
        <span>{label}</span>
        <span className="sub"><bdi dir="ltr">{g.pct === undefined ? `${Math.round(g.used)} ${g.unit}` : `${pct}%`}</bdi> · {word(level)}</span>
      </div>
      <span className={`md-track lv-${level}`} role="img" aria-label={`${label} ${pct}%`}><span style={{ width: `${Math.min(100, Math.max(2, pct))}%` }} /></span>
      {amount && <span className="sub">{amount}</span>}
      {g.series && g.series.length > 2 && <Spark values={g.series} level={level} />}
    </div>
  );
}
