import { useEffect, useState } from 'react';
import type { HealthReport, PeopleView, StatusInfo } from '../../../shared/types';
import { api } from '../../api';
import { Bell, ChartUp, Chat, Chevron, Gear, Grid, Person, Plus, Search, Sun } from '../../components/Icons';
import { openQuickAdd } from '../../quickAdd';
import { useOnRefresh } from '../../refresh';
import { useSettings } from '../../settings';
import { headline, healthCount, linksCount, needsOf } from './attention';
import { DOORS, ITEMS, findItems, hrefOf, type DoorId } from './doors';
import { readRecent } from './recent';
import { usePlatforms } from './platforms/Platforms';
import { addedSummary, justiceSummary, siteSummary } from './platforms/summary';

const ICONS: Record<DoorId, typeof Sun> = { platforms: Grid, people: Person, whatsapp: Chat, links: Gear, alerts: Bell, monitor: ChartUp, look: Sun };

/**
 * The control centre: one line on how things are, what needs the user (each a tap from where it is put right), six
 * doors that say their state without being opened, a search over every setting, and what was opened lately.
 */
export function Home({ status }: { status: StatusInfo | null }) {
  const { t, settings } = useSettings();
  const cc = t.cc;
  const [health, setHealth] = useState<HealthReport | null | undefined>(undefined);
  const [people, setPeople] = useState<PeopleView | null>(null);
  const [devices, setDevices] = useState<number | null>(null);
  const [pending, setPending] = useState(0);
  const [q, setQ] = useState('');

  const load = () => {
    api.health(true).then(setHealth, () => setHealth(null));
    api.people().then(setPeople, () => {});
    api.notify().then((n) => setDevices(n.devices), () => {});
    api.chat().then((c) => setPending(c.proposals.filter((p) => p.status === 'pending').length), () => {});
  };
  useEffect(load, []);
  useOnRefresh(load);

  const needs = needsOf({ status, health, pending }, cc, settings.lang);
  const top = health === undefined && !status ? { level: 'ok' as const, text: cc.checking } : headline(needs, cc);
  const found = findItems(q, cc);
  const recent = readRecent().map((id) => ITEMS.find((i) => i.id === id)).filter((i) => i !== undefined);

  const links = status ? linksCount(status) : null;
  const parts = health ? healthCount(health) : null;
  const siteOn = Boolean(status?.monitor);
  const { site, justice, added } = usePlatforms(siteOn);
  const platforms = [
    { name: t.pf.justice, href: '#/settings/platforms/justice', s: justiceSummary(justice, t.pf) },
    ...(siteOn ? [{ name: t.pf.site, href: '#/settings/platforms/site', s: siteSummary(site, siteOn, t.pf) }] : []),
    ...(added ?? []).map((p) => ({ name: p.name, href: `#/settings/platforms/${p.id}`, s: addedSummary(p, t.pf) })),
  ];
  const lines: Record<Exclude<DoorId, 'platforms'>, { text: string; dot?: 'ok' | 'warn' | 'bad' }> = {
    people: { text: people ? cc.tile.people(people.people.length, people.teams.length) : cc.doorHints.people },
    whatsapp: status?.bot ? (status.bot.connected ? { text: cc.tile.replies(t.replyModes[status.bot.replyMode]), dot: status.bot.stale ? 'bad' : 'ok' } : { text: cc.tile.noBot }) : { text: cc.doorHints.whatsapp },
    links: links ? { text: cc.tile.links(links.on, links.all), dot: links.bad ? 'bad' : 'ok' } : { text: cc.doorHints.links },
    alerts: { text: devices === null ? cc.doorHints.alerts : cc.tile.devices(devices), dot: devices === 0 ? 'warn' : undefined },
    monitor: parts ? { text: cc.tile.health(parts.ok, parts.all), dot: health?.status === 'fail' ? 'bad' : health?.status === 'warn' ? 'warn' : 'ok' } : { text: cc.doorHints.monitor },
    look: { text: cc.tile.look(settings.lang === 'ar' ? 'العربية' : 'English', t.looks[settings.look]) },
  };

  return (
    <div className="screen cc">
      <div className="between top">
        <h1 className="title">{cc.title}</h1>
        <button className="cc-plus" type="button" aria-label={cc.add} title={cc.add} onClick={() => openQuickAdd()}><Plus size={24} /></button>
      </div>

      <label className="cc-search">
        <Search size={18} />
        <input type="search" value={q} placeholder={cc.searchHint} aria-label={cc.search} autoComplete="off" onChange={(e) => setQ(e.target.value)} />
      </label>

      {q.trim() ? (
        found.length === 0 ? (
          <p className="sub" role="status">{cc.noResults}</p>
        ) : (
          <ul className="cc-results" aria-label={cc.search}>
            {found.map((item) => (
              <li key={item.id}>
                <a href={hrefOf(item)}>
                  <span>
                    <strong>{cc.items[item.id]}</strong>
                    <span className="sub" style={{ display: 'block' }}>{cc.doors[item.door]}</span>
                  </span>
                  <Chevron size={18} />
                </a>
              </li>
            ))}
          </ul>
        )
      ) : (
        <>
          <div className={`cc-status ${top.level}`} role="status">
            <span className="cc-dot" aria-hidden="true" />
            <strong>{top.text}</strong>
          </div>

          {needs.length > 0 && (
            <ul className="cc-needs" aria-label={top.text}>
              {needs.map((n) => (
                <li key={n.id}>
                  <a href={n.href} title={n.detail}>
                    <span className={`cc-dot ${n.level}`} aria-hidden="true" />
                    <span className="grow">{n.text}</span>
                    <span className="cc-go">{cc.open}</span>
                  </a>
                </li>
              ))}
            </ul>
          )}

          <nav className="cc-doors" aria-label={cc.title}>
            <div className="cc-door cc-wide">
              <a href="#/settings/platforms" className="cc-wide-head">
                <span className="cc-ico cc-ico-platforms" aria-hidden="true"><Grid size={22} /></span>
                <strong>{cc.doors.platforms}</strong>
                <span className="cc-go">{t.pf.count(platforms.length)}</span>
              </a>
              {platforms.map((p) => (
                <a key={p.href} href={p.href} className="cc-wide-line">
                  <span className={`cc-dot ${p.s.level}`} aria-hidden="true" />
                  <bdi>{p.name}</bdi>
                  <span className="sub">{p.s.line}</span>
                </a>
              ))}
            </div>
            {DOORS.filter((door) => door !== 'platforms').map((door) => {
              const Icon = ICONS[door];
              return (
                <a key={door} href={`#/settings/${door}`} className="cc-door">
                  <span className={`cc-ico cc-ico-${door}`} aria-hidden="true"><Icon size={22} /></span>
                  <strong>{cc.doors[door]}</strong>
                  <span className="sub cc-line">
                    {lines[door].dot && <span className={`cc-dot ${lines[door].dot}`} aria-hidden="true" />}
                    {lines[door].text}
                  </span>
                </a>
              );
            })}
          </nav>

          {recent.length > 0 && (
            <div>
              <span className="section-label" style={{ padding: 0 }}>{cc.recent}</span>
              <div className="cc-recent">
                {recent.map((item) => <a key={item.id} href={hrefOf(item)}>{cc.items[item.id]}</a>)}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
