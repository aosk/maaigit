import { useCallback, useState, type FormEvent } from 'react';
import type { PlatformView } from '../../../../shared/types';
import { api } from '../../../api';
import { Group } from '../../../components/Group';
import { MonitorPanel } from '../../../components/MonitorPanel';
import { dayTime } from '../../../format';
import { useSettings } from '../../../settings';
import { useAction } from '../../../useAction';
import { addedSummary, dayStats } from './summary';

/** The bars drawn for the last day: the newest checks, as many as fit a phone. */
const BARS = 72;

/**
 * My platforms → a platform the user added: is it answering and how fast, the last day's checks, its alert, its own
 * numbers when it has a monitoring page, and its name and address.
 */
export function Added({ platform: p, onChange }: { platform: PlatformView; onChange: (list: PlatformView[]) => void }) {
  const { t, settings } = useSettings();
  const pf = t.pf;
  const a = pf.a;
  const { busy, error, run } = useAction();
  const [form, setForm] = useState<{ name: string; url: string } | null>(null);
  const [numbersUrl, setNumbersUrl] = useState<string | null>(null);
  const s = addedSummary(p, pf);
  const stats = dayStats(p.checks);
  const shown = p.checks.slice(-BARS);
  const top = Math.max(1, ...shown.map((c) => c.ms ?? 0));
  // One function for as long as the page is this platform's: the panel reads again only when it changes.
  const askNumbers = useCallback((days: number, fresh?: boolean) => api.platformNumbers(p.id, days, fresh), [p.id]);
  const act = (work: () => Promise<{ platforms: PlatformView[] }>) => run(async () => onChange((await work()).platforms));

  const save = (e: FormEvent) => {
    e.preventDefault();
    if (form) void act(() => api.updatePlatform(p.id, form)).then(() => setForm(null));
  };
  const saveNumbers = (e: FormEvent) => {
    e.preventDefault();
    if (numbersUrl !== null) void act(() => api.updatePlatform(p.id, { numbersUrl })).then(() => setNumbersUrl(null));
  };
  const remove = () => {
    if (!window.confirm(a.removeConfirm(p.name))) return;
    void act(() => api.removePlatform(p.id)).then(() => {
      window.location.hash = '#/settings/platforms';
    });
  };

  return (
    <>
      {error && <div className="error" role="alert">{error}</div>}

      <section className="card pf-card" aria-label={p.name}>
        <div className="between">
          <strong className="pf-name"><span className={`cc-dot ${s.level}`} aria-hidden="true" /><bdi>{p.name}</bdi></strong>
          <span className={`md-pill ${s.level === 'bad' ? 'fail' : s.level}`}>{s.state}</span>
        </div>
        <a className="sub" href={p.url} target="_blank" rel="noreferrer" dir="ltr" style={{ overflowWrap: 'anywhere', textAlign: 'start' }}>{p.url}</a>
        <span>
          {p.state === 'up' && p.ms !== undefined && a.answers(p.ms.toLocaleString('en'))}
          {p.state === 'down' && s.line}
          {p.state === 'unknown' && a.notYet}
          {p.state === 'down' && p.why && <> · {a.why[p.why] ?? p.why}</>}
        </span>
        <span className="sub">
          {p.status ? `${a.code(p.status)} · ` : ''}
          {p.checkedAt ? a.checkedAt(dayTime(p.checkedAt, settings.lang)) : a.notYet}
        </span>
        <div className="pf-acts">
          <button className="btn primary" type="button" disabled={busy} onClick={() => void act(() => api.checkPlatform(p.id))}>{busy ? pf.add.checking : a.checkNow}</button>
          <a className="btn secondary" href={p.url} target="_blank" rel="noreferrer">{pf.visit}</a>
        </div>
      </section>

      <section className="card" aria-label={a.day}>
        <div className="between wrap">
          <strong>{a.day}</strong>
          <span className="sub">{a.dayHint} · {a.checksCount(stats.count)}</span>
        </div>
        {stats.count > 0 && (
          <>
            <dl className="pf-nums">
              {stats.uptime !== undefined && <div><dd dir="ltr">{stats.uptime}%</dd><dt>{a.uptime}</dt></div>}
              {stats.average !== undefined && <div><dd dir="ltr">{stats.average.toLocaleString('en')}</dd><dt>{a.average}</dt></div>}
              {stats.slowest !== undefined && <div><dd dir="ltr">{stats.slowest.toLocaleString('en')}</dd><dt>{a.slowest}</dt></div>}
            </dl>
            <div className="pf-bars" role="img" aria-label={a.chartLabel} dir="ltr">
              {shown.map((c) => (
                <span key={c.at} className={c.ms === null ? 'miss' : undefined} style={{ height: c.ms === null ? '100%' : `${Math.max(6, (c.ms / top) * 100)}%` }} title={`${dayTime(c.at, settings.lang)}${c.ms === null ? '' : ` · ${c.ms}`}`} />
              ))}
            </div>
            <span className="sub">{a.chartNote}</span>
          </>
        )}
        {stats.count < 12 && <span className="sub">{a.fewChecks}</span>}
      </section>

      <section className="card" aria-label={a.alertTitle}>
        <div className="tm-switch-row">
          <span id="pf-alert">
            <strong>{a.alertOn}</strong>
            <span className="sub" style={{ display: 'block' }}>{a.alertHint}</span>
          </span>
          <button role="switch" className="switch" aria-checked={p.alert} aria-labelledby="pf-alert" disabled={busy} onClick={() => void act(() => api.updatePlatform(p.id, { alert: !p.alert }))}><span /></button>
        </div>
      </section>

      <Group id="pf-numbers" title={a.numbers} hint={p.numbers ? undefined : a.numbersHint} defaultOpen={Boolean(p.numbers)}>
        <section className="card">
          {p.numbers && !p.numbers.keySet && <p className="pf-step">{a.keyStep(p.numbers.keyName)}</p>}
          <form onSubmit={saveNumbers} className="row wrap" style={{ gap: 12, alignItems: 'flex-end' }}>
            <div className="field" style={{ flex: '1 1 220px', minWidth: 0 }}>
              <label htmlFor="pf-numbers-url">{a.numbersUrl}</label>
              <input id="pf-numbers-url" type="url" dir="ltr" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={300} placeholder="https://example.com/api/monitoring" value={numbersUrl ?? p.numbers?.url ?? ''} onChange={(e) => setNumbersUrl(e.target.value)} />
            </div>
            <button className="btn primary" type="submit" disabled={busy || numbersUrl === null || !numbersUrl.trim()}>{a.numbersSave}</button>
          </form>
          {p.numbers && <button className="btn secondary" type="button" disabled={busy} onClick={() => void act(() => api.updatePlatform(p.id, { numbersUrl: '' })).then(() => setNumbersUrl(null))}>{a.numbersRemove}</button>}
        </section>
        {p.numbers?.keySet && <MonitorPanel configured ask={askNumbers} />}
      </Group>

      <Group id="pf-edit" title={a.edit}>
        <section className="card">
          <form onSubmit={save} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="field">
              <label htmlFor="pf-edit-name">{pf.add.name}</label>
              <input id="pf-edit-name" dir="auto" maxLength={60} required value={form?.name ?? p.name} onChange={(e) => setForm({ name: e.target.value, url: form?.url ?? p.url })} />
            </div>
            <div className="field">
              <label htmlFor="pf-edit-url">{pf.add.url}</label>
              <input id="pf-edit-url" dir="ltr" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={300} required value={form?.url ?? p.url} onChange={(e) => setForm({ name: form?.name ?? p.name, url: e.target.value })} />
            </div>
            <button className="btn primary" type="submit" disabled={busy || !form}>{a.save}</button>
          </form>
          <button className="btn danger" type="button" disabled={busy} onClick={remove}>{a.remove}</button>
        </section>
      </Group>
    </>
  );
}
