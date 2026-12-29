import { useCallback, useEffect, useState } from 'react';
import type { JusticeView, MonitorResult } from '../../../../shared/types';
import { api } from '../../../api';
import { MonitorPanel } from '../../../components/MonitorPanel';
import { useOnRefresh } from '../../../refresh';
import { useSettings } from '../../../settings';
import { useAction } from '../../../useAction';
import { Justice } from './Justice';
import { justiceSummary, siteSummary, type PlatformId, type Summary } from './summary';

/** What both the list and the control centre's tile read: each platform's answer, undefined until it comes, null when it cannot be read. */
export function usePlatforms(siteConfigured: boolean) {
  const [site, setSite] = useState<MonitorResult | null | undefined>(undefined);
  const [justice, setJustice] = useState<JusticeView | null | undefined>(undefined);
  const load = useCallback(() => {
    // Today's numbers are enough for a card; the server keeps the site's answer for a few minutes.
    if (siteConfigured) api.monitoring(1).then(setSite, () => setSite(null));
    api.justice(true).then(setJustice, () => setJustice(null));
  }, [siteConfigured]);
  useEffect(load, [load]);
  useOnRefresh(load);
  return { site, justice, setJustice };
}

/** Which platform an address names: #/settings/platforms/justice. Anything else is the list. */
export const platformAt = (open: string): PlatformId | '' => (open === 'site' || open === 'justice' ? open : '');

/**
 * My platforms: the other platforms the user follows and runs from MAAI, a card each (its state, its main numbers,
 * what can be done from here), and a page of its own behind every card.
 */
export function Platforms({ open, siteConfigured }: { open: string; siteConfigured: boolean }) {
  const at = platformAt(open);
  if (at === 'justice') return <Justice />;
  if (at === 'site') return <MonitorPanel configured={siteConfigured} />;
  return <List siteConfigured={siteConfigured} />;
}

function List({ siteConfigured }: { siteConfigured: boolean }) {
  const { t } = useSettings();
  const pf = t.pf;
  const { site, justice, setJustice } = usePlatforms(siteConfigured);
  const { busy, error, run } = useAction();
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
      <section className="pf-more">
        <strong>{pf.more}</strong>
        <span className="sub">{pf.moreHint}</span>
      </section>
    </>
  );
}

function Card({ summary, name, where, children }: { summary: Summary; name: string; where: string; children: React.ReactNode }) {
  return (
    <section className="card pf-card" aria-label={name}>
      <div className="between">
        <strong className="pf-name"><span className={`cc-dot ${summary.level}`} aria-hidden="true" />{name}</strong>
        <span className={`md-pill ${summary.level === 'bad' ? 'fail' : summary.level}`}>{summary.state}</span>
      </div>
      <span className="sub">{where}</span>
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
