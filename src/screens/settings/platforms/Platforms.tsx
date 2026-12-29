import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { JusticeView, MonitorResult, PlatformView } from '../../../../shared/types';
import { api } from '../../../api';
import { Group } from '../../../components/Group';
import { MonitorPanel } from '../../../components/MonitorPanel';
import { useOnRefresh } from '../../../refresh';
import { useSettings } from '../../../settings';
import { useAction } from '../../../useAction';
import { Added } from './Added';
import { Justice } from './Justice';
import { addedSummary, justiceSummary, siteSummary, type PlatformId, type Summary } from './summary';

/** What both the list and the control centre's tile read: each platform's answer, undefined until it comes, null when it cannot be read. */
export function usePlatforms(siteConfigured: boolean) {
  const [site, setSite] = useState<MonitorResult | null | undefined>(undefined);
  const [justice, setJustice] = useState<JusticeView | null | undefined>(undefined);
  /** The platforms the user added; empty until they are read (and when they cannot be). */
  const [added, setAdded] = useState<PlatformView[] | undefined>(undefined);
  const load = useCallback(() => {
    // Today's numbers are enough for a card; the server keeps the site's answer for a few minutes.
    if (siteConfigured) api.monitoring(1).then(setSite, () => setSite(null));
    api.justice(true).then(setJustice, () => setJustice(null));
    api.platforms(true).then((r) => setAdded(r.platforms), () => setAdded([]));
  }, [siteConfigured]);
  useEffect(load, [load]);
  useOnRefresh(load);
  // The checks run every few minutes: an open page follows them.
  useEffect(() => {
    const timer = setInterval(() => document.hidden || api.platforms(true).then((r) => setAdded(r.platforms), () => {}), 60_000);
    return () => clearInterval(timer);
  }, []);
  return { site, justice, setJustice, added, setAdded };
}

/** Which built-in platform an address names: #/settings/platforms/justice. Anything else is the list, or a platform the user added. */
export const platformAt = (open: string): PlatformId | '' => (open === 'site' || open === 'justice' ? open : '');
/** The list itself, and its section for adding one. */
const isList = (open: string) => open === '' || open === 'add';

/**
 * My platforms: the other platforms the user follows and runs from MAAI, a card each (its state, its main numbers,
 * what can be done from here), and a page of its own behind every card.
 */
export function Platforms({ open, siteConfigured }: { open: string; siteConfigured: boolean }) {
  const at = platformAt(open);
  if (at === 'justice') return <Justice />;
  if (at === 'site') return <MonitorPanel configured={siteConfigured} />;
  return <List siteConfigured={siteConfigured} open={open} />;
}

function List({ siteConfigured, open }: { siteConfigured: boolean; open: string }) {
  const { t } = useSettings();
  const pf = t.pf;
  const { site, justice, setJustice, added, setAdded } = usePlatforms(siteConfigured);
  const { busy, error, run } = useAction();
  const [form, setForm] = useState({ name: '', url: '', alert: true });

  // A platform the user added, on a page of its own.
  if (!isList(open)) {
    const platform = added?.find((p) => p.id === open);
    if (platform) return <Added platform={platform} onChange={setAdded} />;
    return added === undefined ? <section className="card"><div className="skeleton"><span /><span /></div></section> : <section className="card"><p className="sub">{pf.a.gone}</p></section>;
  }
  const add = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      setAdded((await api.addPlatform(form)).platforms);
      setForm({ name: '', url: '', alert: true });
    });
  };
  const s = siteSummary(site, siteConfigured, pf);
  const j = justiceSummary(justice, pf);
  const toggle = () => {
    if (!justice) return;
    void run(async () => setJustice(await api.setJustice({ open: !justice.open })));
  };

  return (
    <>
      <p className="sub">{pf.hint}</p>
      <Card summary={j} name={pf.justice} where={pf.justiceWhere}>
        <a className="btn primary" href="#/settings/platforms/justice">{pf.manage}</a>
        <a className="btn secondary" href="/justice/" target="_blank" rel="noreferrer">{pf.visit}</a>
        {justice && <button className="btn secondary" type="button" disabled={busy} onClick={toggle}>{justice.open ? pf.closeIt : pf.openIt}</button>}
      </Card>
      {error && <div className="error" role="alert">{error}</div>}
      <Card summary={s} name={pf.site} where={pf.siteWhere}>
        <a className="btn primary" href="#/settings/platforms/site">{pf.details}</a>
      </Card>
      {added?.map((p) => (
        <Card key={p.id} summary={addedSummary(p, pf)} name={p.name} where={p.url.replace(/^https?:\/\//, '').replace(/\/$/, '')} whereLtr>
          <a className="btn primary" href={`#/settings/platforms/${p.id}`}>{pf.details}</a>
          <a className="btn secondary" href={p.url} target="_blank" rel="noreferrer">{pf.visit}</a>
        </Card>
      ))}
      <Group id="pf-add" title={`+ ${pf.add.title}`} hint={pf.add.hint} openNow={open === 'add'}>
        <section className="card">
          <form onSubmit={add} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="field">
              <label htmlFor="pf-add-url">{pf.add.url}</label>
              <input id="pf-add-url" dir="ltr" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={300} required placeholder="example.com" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="pf-add-name">{pf.add.name}</label>
              <input id="pf-add-name" dir="auto" maxLength={60} placeholder={pf.add.namePlaceholder} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </div>
            <div className="tm-switch-row">
              <span id="pf-add-alert">{pf.add.alert}</span>
              <button type="button" role="switch" className="switch" aria-checked={form.alert} aria-labelledby="pf-add-alert" onClick={() => setForm({ ...form, alert: !form.alert })}><span /></button>
            </div>
            <button className="btn primary" type="submit" disabled={busy}>{busy ? pf.add.checking : pf.add.submit}</button>
          </form>
        </section>
      </Group>
    </>
  );
}

function Card({ summary, name, where, whereLtr, children }: { summary: Summary; name: string; where: string; whereLtr?: boolean; children: React.ReactNode }) {
  return (
    <section className="card pf-card" aria-label={name}>
      <div className="between">
        <strong className="pf-name"><span className={`cc-dot ${summary.level}`} aria-hidden="true" /><bdi>{name}</bdi></strong>
        <span className={`md-pill ${summary.level === 'bad' ? 'fail' : summary.level}`}>{summary.state}</span>
      </div>
      <span className="sub" dir={whereLtr ? 'ltr' : undefined} style={whereLtr ? { textAlign: 'start', overflowWrap: 'anywhere' } : undefined}>{where}</span>
      {summary.nums.length > 0 && (
        <dl className="pf-nums">
          {summary.nums.map((n) => (
            <div key={n.label}>
              <dd dir="ltr">{n.value}</dd>
              <dt>{n.label}</dt>
            </div>
          ))}
        </dl>
      )}
      <div className="pf-acts">{children}</div>
    </section>
  );
}
