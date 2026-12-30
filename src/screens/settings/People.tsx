import { useCallback, useEffect, useState } from 'react';
import type { PeopleView, Person, TeamsView } from '../../../shared/types';
import { api } from '../../api';
import { ContactsImport } from '../../components/ContactsImport';
import { Group } from '../../components/Group';
import { Plus, Search } from '../../components/Icons';
import { PersonForm } from '../../components/PersonForm';
import { ReminderSettings } from '../../components/ReminderSettings';
import { TeamDuties } from '../../components/TeamDuties';
import { TeamList } from '../../components/TeamList';
import { countPeople, filterPeople, initial, teamNames, type PeopleFilter } from '../../people';
import { onPeopleChanged, openQuickAdd } from '../../quickAdd';
import { useOnRefresh } from '../../refresh';
import { useSettings } from '../../settings';
import { plusDigits } from '../../teamsLogic';
import { useAction } from '../../useAction';

/**
 * People & numbers: every number MAAI treats in a special way, once, with what it is used for written beside it
 * (its teams, never answered automatically, the user's own numbers). Searched and filtered in place; a row opens
 * to change it. The teams themselves, the follow-ups and the contacts are underneath.
 */
export function People({ open }: { open?: string }) {
  const { t } = useSettings();
  const c = t.cc.pp;
  const [view, setView] = useState<PeopleView | null>(null);
  const [teams, setTeams] = useState<TeamsView | null>(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<PeopleFilter>('all');
  const [teamId, setTeamId] = useState('');
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState('');

  const reload = useCallback(
    () =>
      Promise.all([api.people(), api.teams()]).then(
        ([people, all]) => {
          setView(people);
          setTeams(all);
          setError('');
        },
        (e: Error) => setError(e.message),
      ),
    [],
  );
  useEffect(() => {
    void reload();
    return onPeopleChanged(() => void reload());
  }, [reload]);
  useOnRefresh(() => void reload());

  const counts = view ? countPeople(view.people) : null;
  const shown = view ? filterPeople(view.people, filter, q, teamId) : [];
  const filters: [PeopleFilter, string][] = [['all', c.all], ['team', c.inTeams], ['quiet', c.quiet], ['mine', c.mine]];

  return (
    <>
      <section className="card" aria-labelledby="pp-title">
        <div className="between">
          <span>
            <strong id="pp-title">{c.title}</strong>
            <span className="sub" style={{ display: 'block' }}>{c.hint}</span>
          </span>
          <button className="cc-plus" type="button" aria-label={t.cc.add} onClick={() => openQuickAdd()}><Plus size={22} /></button>
        </div>
        {error && <div className="error" role="alert">{error}</div>}
        {!view ? (
          !error && <div className="skeleton"><span /><span /></div>
        ) : (
          <>
            <label className="cc-search">
              <Search size={18} />
              <input type="search" value={q} placeholder={c.searchHint} aria-label={c.searchHint} autoComplete="off" onChange={(e) => setQ(e.target.value)} />
            </label>
            <div className="pp-filters" role="radiogroup" aria-label={c.title}>
              {filters.map(([id, label]) => (
                <button key={id} type="button" role="radio" aria-checked={filter === id} onClick={() => { setFilter(id); setTeamId(''); }}>{label} <span className="pp-n">{counts?.[id]}</span></button>
              ))}
            </div>
            {filter === 'team' && view.teams.length > 1 && (
              <div className="pp-filters sub-row" role="radiogroup" aria-label={c.inTeams}>
                <button type="button" role="radio" aria-checked={teamId === ''} onClick={() => setTeamId('')}>{c.all}</button>
                {view.teams.map((team) => (
                  <button key={team.id} type="button" role="radio" aria-checked={teamId === team.id} onClick={() => setTeamId(team.id)}><bdi>{team.name}</bdi></button>
                ))}
              </div>
            )}
            {view.people.length === 0 ? <p className="sub">{c.empty}</p> : shown.length === 0 ? <p className="sub" role="status">{c.nothing}</p> : null}
            <ul className="pp-list">
              {shown.map((p) => (
                <li key={p.phone} className="pp-row">
                  <button type="button" className="pp-head" aria-expanded={editing === p.phone} onClick={() => setEditing(editing === p.phone ? '' : p.phone)}>
                    <span className="pp-av" aria-hidden="true">{initial(p.name)}</span>
                    <span className="pp-who">
                      <strong><bdi>{p.name ?? c.noName}</bdi></strong>
                      <bdi dir="ltr" className="sub">{plusDigits(p.phone)}</bdi>
                    </span>
                    <span className="pp-tags">
                      {teamNames(p, view.teams).map((name) => <span key={name} className="pp-tag team"><bdi>{name}</bdi></span>)}
                      {p.quiet && <span className="pp-tag quiet">{c.quiet}</span>}
                      {p.mine.map((m) => <span key={m} className="pp-tag mine">{c[m]}</span>)}
                    </span>
                  </button>
                  {editing === p.phone && <Editor person={p} view={view} onChanged={reload} onClose={() => setEditing('')} />}
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      {teams && (
        <>
          <Group id="teams-list" title={t.cc.items.teams} openNow={open === 'teams-list'}>
            <TeamList view={teams} reload={reload} />
          </Group>
          <Group id="duties" title={t.cc.items.duties} openNow={open === 'duties'}>
            <TeamDuties view={teams} reload={reload} />
          </Group>
          <Group id="team-reminders" title={t.cc.items.teamReminders} openNow={open === 'team-reminders'}>
            <ReminderSettings settings={teams.settings} reload={reload} />
          </Group>
        </>
      )}
      <Group id="contacts" title={t.cc.items.contacts} openNow={open === 'contacts'}>
        <ContactsImport />
      </Group>
    </>
  );
}

/** What a row opens to: the teams and language of a member, the never-answer switch, and taking the number off the list. */
function Editor({ person, view, onChanged, onClose }: { person: Person; view: PeopleView; onChanged: () => Promise<void>; onClose: () => void }) {
  const { t } = useSettings();
  const c = t.cc.pp;
  const { busy, error, run } = useAction();
  const quietPhones = view.people.filter((p) => p.quiet).map((p) => p.phone);
  const member = person.teamIds.length > 0;

  const setQuiet = (on: boolean) =>
    run(async () => {
      await api.setReplyRules({ quiet: on ? [...quietPhones, person.phone] : quietPhones.filter((x) => x !== person.phone) });
      await onChanged();
    });
  const remove = () => {
    if (!window.confirm(c.removeConfirm(person.name ?? plusDigits(person.phone)))) return;
    void run(async () => {
      if (member) await api.deleteMember(person.phone);
      if (person.quiet) await api.setReplyRules({ quiet: quietPhones.filter((x) => x !== person.phone) });
      onClose();
      await onChanged();
    });
  };

  return (
    <div className="pp-edit">
      {member ? (
        <PersonForm teams={view.teams} person={{ phone: person.phone, name: person.name ?? '', teamIds: person.teamIds, lang: person.lang ?? 'ar', ...(person.aka ? { aka: person.aka } : {}) }} onCancel={onClose} onSaved={async () => { onClose(); await onChanged(); }} />
      ) : (
        <button className="btn secondary" type="button" onClick={() => openQuickAdd({ name: person.name, phone: person.phone })}>{c.addToTeam}</button>
      )}
      <div className="tm-switch-row">
        <span id={`pp-quiet-${person.phone}`}>{c.quietOn}</span>
        <button role="switch" className="switch" aria-checked={person.quiet} aria-labelledby={`pp-quiet-${person.phone}`} disabled={busy} onClick={() => void setQuiet(!person.quiet)}><span /></button>
      </div>
      {person.mine.includes('orders') && <p className="sub">{c.ordersNote}</p>}
      {person.mine.includes('alerts') && <p className="sub">{c.alertsNote}</p>}
      {(member || person.quiet) && <button className="btn danger" type="button" disabled={busy} onClick={remove}>{c.removeAll}</button>}
      {error && <div className="error" role="alert">{error}</div>}
    </div>
  );
}
