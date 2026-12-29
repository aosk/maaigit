import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { AdminOverview, CloudUsage, Gauge, RateLimitInfo, RenderUsage, UsageRow } from '../../../../shared/types';
import { compact } from '../../../admin/format';
import { tokenBreakdown, total } from '../../../admin/usageMath';
import { api } from '../../../api';
import { Group } from '../../../components/Group';
import { useOnRefresh } from '../../../refresh';
import { useSettings } from '../../../settings';
import { approvalPercent, clock, cloudTotals, countedShare, countedTokens, limitUse, mb, thousands, usd } from './numbers';
import { Legend, LevelPill, Meter, Spark, Tile } from './parts';
import { useOverview } from './useOverview';

/** Where each gauge turns amber and red, marked on its bar. */
const MARKS = { memory: [60, 85], cpu: [50, 80], disk: [60, 85] };

/**
 * Usage & cost in full: what the hosting costs and how hard the server works, what MAAI did, the tokens Claude used
 * by feature and by day, and what Anthropic itself reports. Everything the admin portal's "Usage & cost" page showed,
 * in the app's language.
 */
export function UsageDetail({ open }: { open?: string }) {
  const { t } = useSettings();
  const u = t.us;
  const { data, error } = useOverview();
  const [render, setRender] = useState<RenderUsage | null>(null);
  const [renderError, setRenderError] = useState('');
  const [renderBusy, setRenderBusy] = useState(false);

  /** The quiet read: what the server already knows about Render, without "Reading…". */
  const readRender = useCallback(() => {
    api.adminRender().then((r) => { setRender(r); setRenderError(''); }).catch((e: Error) => setRenderError(e.message));
  }, []);
  /** The tap on Refresh: Render is asked afresh. */
  const refreshRender = () => {
    setRenderBusy(true);
    api.adminRender(true).then((r) => { setRender(r); setRenderError(''); }).catch((e: Error) => setRenderError(e.message)).finally(() => setRenderBusy(false));
  };
  useEffect(() => {
    readRender();
    const timer = setInterval(() => document.hidden || readRender(), 60_000);
    return () => clearInterval(timer);
  }, [readRender]);
  useOnRefresh(readRender);

  return (
    <>
      {error && <div className="error" role="alert"><bdi dir="auto">{error}</bdi></div>}

      <Group id="usage-hosting" title={u.h.title} hint={`${u.h.where} · ${render?.reports === 'ok' ? u.h.live : u.h.localOnly}`} defaultOpen openNow={open === 'usage-hosting'}>
        <Hosting data={render} error={renderError} busy={renderBusy} reload={refreshRender} />
      </Group>

      {!data && !error && <section className="card"><div className="skeleton"><span /><span /></div></section>}

      {data && (
        <Group id="usage-activity" title={u.a.title} openNow={open === 'usage-activity'}>
          <Activity data={data} />
        </Group>
      )}

      {data && (
        <Group id="usage-tokens" title={u.tk.title} hint={u.tk.allTime(compact(data.usage.inputTokens + data.usage.outputTokens), data.usage.requests)} openNow={open === 'usage-tokens'}>
          <Tokens rows={data.usageLog} timeZone={data.status.location.timezone} />
        </Group>
      )}

      {data && (
        <Group id="usage-claude" title={u.cl.title} hint={u.cl.live} openNow={open === 'usage-claude'}>
          <Claude counted={countedTokens(data.usageLog)} />
        </Group>
      )}
    </>
  );
}

function GaugeRow({ name, g, kind, note }: { name: string; g?: Gauge; kind: keyof typeof MARKS; note: string }) {
  const { t } = useSettings();
  const h = t.us.h;
  if (!g || g.pct === undefined || !g.level) return null;
  return (
    <div className="us-gauge">
      <div className="between">
        <strong>{name}</strong>
        <LevelPill level={g.level} />
      </div>
      <Meter pct={g.pct} level={g.level} marks={MARKS[kind]} />
      <div className="between wrap sub">
        <span>{kind === 'cpu' ? h.cpuAmount(Math.round(g.pct), g.limit ?? 0) : h.of(mb(g.used), mb(g.limit ?? 0))}</span>
        <span>{note}</span>
      </div>
      {g.series && g.series.length > 2 && <Spark values={g.series} level={g.level} />}
    </div>
  );
}

/** Render: the month's bill (estimated), every service in the workspace, and how hard this server is working. */
function Hosting({ data, error, busy, reload }: { data: RenderUsage | null; error: string; busy: boolean; reload: () => void }) {
  const { t } = useSettings();
  const h = t.us.h;
  const self = data?.self;
  const memory = self?.memory ?? data?.local.memory;
  const cpu = self?.cpu ?? data?.local.cpu;
  return (
    <section className="card">
      <div className="between wrap">
        <Legend />
        <button className="btn secondary" type="button" onClick={reload} disabled={busy}>{busy ? t.us.reading : t.us.refresh}</button>
      </div>
      {error && <div className="error" role="alert"><bdi dir="auto">{error}</bdi></div>}

      {data?.monthly && (
        <div className="us-bill">
          <div>
            <span className="sub">{h.billLabel}</span>
            <div className="us-big"><bdi dir="ltr">{usd(data.monthly.usd)}</bdi></div>
            <span className="sub">
              {h.billLine(data.monthly.running, data.monthly.free, data.monthly.suspended)}
              {data.monthly.idleUsd ? ` ${h.idle(usd(data.monthly.idleUsd))}` : ''}
            </span>
          </div>
          <LevelPill level={data.monthly.level} label={h.cost[data.monthly.level]} />
        </div>
      )}

      <div className="us-gauges">
        <GaugeRow name={h.memory} g={memory} kind="memory" note={self?.memory ? h.last24 : h.now} />
        <GaugeRow name={h.cpu} g={cpu} kind="cpu" note={self?.cpu ? h.last24 : h.lastHour} />
        <GaugeRow name={h.disk} g={data?.local.disk} kind="disk" note={h.now} />
        {self?.bandwidth && (
          <div className="us-gauge">
            <div className="between"><strong>{h.bandwidth}</strong><LevelPill level={self.bandwidth.level} /></div>
            <Meter pct={(self.bandwidth.projectedMonthMB / self.bandwidth.includedMB) * 100} level={self.bandwidth.level} marks={[50, 80]} />
            <div className="between wrap sub">
              <span>{h.bw30(mb(self.bandwidth.last30MB))}</span>
              <span>{h.bwMonth(mb(self.bandwidth.projectedMonthMB), mb(self.bandwidth.includedMB))}</span>
            </div>
            <Spark values={self.bandwidth.series} level={self.bandwidth.level} />
          </div>
        )}
        {self?.requests && (
          <div className="us-gauge">
            <div className="between"><strong>{h.errors}</strong><LevelPill level={self.requests.level} /></div>
            <Meter pct={Math.min(100, self.requests.errorRate * 10)} level={self.requests.level} marks={[10, 50]} />
            <div className="between wrap sub">
              <span>{h.errLine(self.requests.errors24h, self.requests.total24h.toLocaleString('en-US'), self.requests.errorRate)}</span>
              <span>{h.last24}</span>
            </div>
            <Spark values={self.requests.series} level={self.requests.level} />
          </div>
        )}
      </div>
      {self?.requests && self.requests.errors24h > 0 && <p className="sub">{h.deployNote}</p>}

      {data?.reports === 'needs-key' && (
        <div className="us-setup">
          <strong>{h.setupTitle}</strong>
          <ol>
            <li>{h.setup1}</li>
            <li>{h.setup2}</li>
            <li>{h.setup3}</li>
          </ol>
          <span className="sub">{h.setupNote}</span>
        </div>
      )}
      {data?.reports === 'error' && <div className="banner" role="status"><bdi dir="auto">{data.message}</bdi></div>}
      {data?.reports === 'ok' && data.message && <p className="sub"><bdi dir="auto">{data.message}</bdi></p>}

      {data?.services && (
        <div>
          <strong id="us-services">{h.services}</strong>
          <ul className="pp-list" aria-labelledby="us-services">
            {data.services.map((s) => (
              <li key={s.id} className={`pp-row us-row between${s.suspended ? ' us-off' : ''}`}>
                <div className="us-grow">
                  <strong>
                    {s.dashboardUrl ? <a href={s.dashboardUrl} target="_blank" rel="noreferrer"><bdi dir="ltr">{s.name}</bdi></a> : <bdi dir="ltr">{s.name}</bdi>}
                    {s.self && <span className="tag-chip us-tag">MAAI</span>}
                  </strong>
                  <div className="sub">{h.type[s.type] ?? s.type}{s.suspended ? ` · ${h.suspended}` : ''}{s.note && <> · <bdi dir="auto">{s.note}</bdi></>}</div>
                  <div className="sub">{h.plan}: <bdi dir="ltr">{s.plan}</bdi>{s.diskGB ? ` ${h.disk1(s.diskGB)}` : ''}</div>
                </div>
                <span className="us-amount">
                  <strong><bdi dir="ltr">{s.monthlyUsd ? usd(s.monthlyUsd) : '—'}</bdi></strong>
                  <span className="sub">{h.aMonth}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="sub">
        {h.estimate} <a href="https://dashboard.render.com/billing" target="_blank" rel="noreferrer">{h.billing}</a>.
      </p>
    </section>
  );
}

/** What MAAI did, in five numbers. */
function Activity({ data }: { data: AdminOverview }) {
  const { t } = useSettings();
  const a = t.us.a;
  return (
    <section className="card">
      <div className="md-nums">
        <Tile label={a.requests} value={data.counts.chats} sub={a.drafts(data.counts.drafts)} />
        <Tile label={a.proposals} value={data.counts.proposals} sub={a.proposalsNote(data.counts.approved, data.counts.cancelled)} />
        <Tile label={a.approvalRate} value={approvalPercent(data.approvalRate)} sub={a.approvalNote} />
        <Tile label={a.calendar} value={data.counts.events} sub={a.reminders(data.counts.reminders)} />
        <Tile label={a.claudeCalls} value={data.usage.requests} sub={a.claudeNote(thousands(data.usage.inputTokens), thousands(data.usage.outputTokens))} />
      </div>
    </section>
  );
}

/** How many tokens Claude has used: today, this week, this month, by feature, and day by day. */
function Tokens({ rows, timeZone }: { rows: UsageRow[]; timeZone: string }) {
  const { t } = useSettings();
  const tk = t.us.tk;
  const { today, week, month, byPurpose, monthTotal, perDay, peak } = tokenBreakdown(rows, timeZone, (p) => Boolean(tk.purposes[p]));
  const tiles = [
    { label: tk.today, ...today },
    { label: tk.week, ...week },
    { label: tk.month, ...month },
  ];
  return (
    <>
      <section className="card">
        <div className="md-nums">
          {tiles.map((x) => <Tile key={x.label} label={x.label} value={compact(total(x))} sub={tk.tile(x.requests, x.hits, compact(x.input + x.cached), compact(x.output))} />)}
        </div>
      </section>

      <section className="card">
        <strong id="us-by-feature">{tk.byFeature}</strong>
        {byPurpose.length === 0 ? (
          <p className="sub">{tk.none}</p>
        ) : (
          <ul className="pp-list" aria-labelledby="us-by-feature">
            {byPurpose.map((r) => (
              <li key={r.key} className="pp-row us-row us-feature">
                <strong>{tk.purposes[r.purpose]}{r.desk ? ` (${tk.desks[r.desk]})` : ''}</strong>
                <dl className="us-stats">
                  <div><dt>{tk.cols.total}</dt><dd><strong dir="ltr">{compact(total(r))}</strong></dd></div>
                  <div><dt>{tk.cols.share}</dt><dd dir="ltr">{Math.round((total(r) / monthTotal) * 100)}%</dd></div>
                  <div><dt>{tk.cols.requests}</dt><dd dir="ltr">{r.requests}</dd></div>
                  <div><dt>{tk.cols.reused}</dt><dd dir="ltr">{r.hits}</dd></div>
                  <div><dt>{tk.cols.input}</dt><dd dir="ltr">{compact(r.input)}</dd></div>
                  <div><dt>{tk.cols.cached}</dt><dd dir="ltr">{compact(r.cached)}</dd></div>
                  <div><dt>{tk.cols.output}</dt><dd dir="ltr">{compact(r.output)}</dd></div>
                </dl>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card">
        <strong>{tk.perDay}</strong>
        <DayBars days={perDay.map((d) => ({ day: d.day, share: (total(d) / peak) * 100, text: tk.dayLine(compact(total(d)), d.requests) }))} />
        <p className="sub">{tk.note}</p>
      </section>
    </>
  );
}

/** Day by day: the day (month and day), a bar against the busiest day, and the day's numbers. */
function DayBars({ days }: { days: { day: string; share: number; text: ReactNode }[] }) {
  return (
    <ol className="us-days">
      {days.map((d) => (
        <li key={d.day}>
          <span className="sub" dir="ltr">{d.day.slice(5)}</span>
          <span className="md-track" aria-hidden="true"><span style={{ width: `${d.share}%` }} /></span>
          <span className="us-day-text">{d.text}</span>
        </li>
      ))}
    </ol>
  );
}

/** One rate limit: how much is left of what Anthropic allows in the current window. */
function Limit({ label, info }: { label: string; info?: RateLimitInfo }) {
  const { t, settings } = useSettings();
  const cl = t.us.cl;
  const use = limitUse(info);
  if (!use) return null;
  return (
    <li>
      <div className="between wrap">
        <span>{label}</span>
        <span className="sub">{cl.left(compact(use.remaining), compact(use.limit))}{info?.resetAt ? ` · ${cl.resets(clock(info.resetAt, settings.lang))}` : ''}</span>
      </div>
      <span className={`md-track${use.high ? ' lv-high' : ''}`} aria-hidden="true"><span style={{ width: `${use.percent}%` }} /></span>
    </li>
  );
}

/** What Anthropic itself reports for the key MAAI uses: live limits, and (with an admin key) tokens and cost. */
function Claude({ counted }: { counted: number }) {
  const { t, settings } = useSettings();
  const cl = t.us.cl;
  const [data, setData] = useState<CloudUsage | null>(null);
  const [error, setError] = useState('');
  // Reading from the moment it opens: the first read is under way.
  const [busy, setBusy] = useState(true);

  const load = useCallback((refresh = false) => {
    api
      .adminCloud(refresh)
      .then((d) => {
        setData(d);
        setError('');
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  }, []);
  useEffect(() => load(), [load]);

  const sums = cloudTotals(data);
  const share = data ? countedShare(counted, sums.total, data.scope) : null;
  const l = data?.limits;

  return (
    <>
      <section className="card">
        <div className="between wrap">
          {data ? (
            <span className="sub">
              {cl.key} <bdi dir="ltr">{data.key.hint}</bdi>
              {data.key.matched && <> · <bdi dir="auto">“{data.key.name}”</bdi> · <bdi dir="auto">{data.key.status}</bdi></>}
            </span>
          ) : <span />}
          <button className="btn secondary" type="button" disabled={busy} onClick={() => { setBusy(true); load(true); }}>{busy ? t.us.reading : t.us.refresh}</button>
        </div>
        {error && <div className="error" role="alert"><bdi dir="auto">{error}</bdi></div>}

        <strong>{cl.limits}</strong>
        {l ? (
          <ul className="us-limits">
            <Limit label={cl.limit.requests} info={l.requests} />
            <Limit label={cl.limit.input} info={l.inputTokens} />
            <Limit label={cl.limit.output} info={l.outputTokens} />
            <Limit label={cl.limit.all} info={l.tokens} />
            <li className="sub">{cl.reportedAt(clock(l.updatedAt, settings.lang))}</li>
          </ul>
        ) : (
          <p className="sub">{cl.noLimits}</p>
        )}
      </section>

      {data?.reports === 'ok' ? (
        <>
          <section className="card">
            <div className="md-nums">
              <Tile label={cl.tokens30(cl.scope[data.scope])} value={compact(sums.total)} sub={cl.split(compact(sums.input), compact(sums.cached), compact(sums.output))} />
              {data.cost && <Tile label={cl.cost30} value={usd(data.cost.last30)} sub={cl.today(usd(data.cost.today))} />}
              <Tile label={cl.counted} value={compact(counted)} sub={share !== null ? cl.share(share) : cl.counted30} />
            </div>
          </section>
          <section className="card">
            <strong>{cl.perDay}</strong>
            <DayBars days={sums.last14.map((d) => ({ day: d.day, share: (d.total / sums.peak) * 100, text: <bdi dir="ltr">{compact(d.total)}{d.usd !== undefined ? ` · ${usd(d.usd)}` : ''}</bdi> }))} />
          </section>
        </>
      ) : (
        data && (
          <section className="card">
            <div className="banner" role="status">
              {data.reports === 'needs-admin-key' && <strong>{cl.needsAdmin} </strong>}
              <bdi dir="auto">{data.message}</bdi>
            </div>
          </section>
        )
      )}

      <section className="card">
        {data?.message && data.reports === 'ok' && <p className="sub"><bdi dir="auto">{data.message}</bdi></p>}
        <p className="sub">
          {cl.credit} <a href="https://platform.claude.com/usage" target="_blank" rel="noreferrer">Usage</a> {cl.and} <a href="https://platform.claude.com/cost" target="_blank" rel="noreferrer">Cost</a>.
        </p>
      </section>
    </>
  );
}
