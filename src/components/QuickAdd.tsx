import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PeopleView, Person } from '../../shared/types';
import type { AddressCard } from '../../shared/vcard';
import { api } from '../api';
import { useBackCloses } from '../back';
import { asPhone, initial, looksLikePhone, parsePeopleLines } from '../people';
import { onQuickAdd, peopleChanged, type QuickAddStart } from '../quickAdd';
import { useSettings } from '../settings';
import { plusDigits } from '../teamsLogic';
import { useAction } from '../useAction';

/**
 * The one place a person or a number is added from: type two letters of a name (found in the contacts) or a number,
 * say what it is for (teams, never answered automatically), and it is saved. A pasted list adds many at once.
 * Opened by the + of the control centre and by «Add» beside a sender in the Inbox.
 */
export function QuickAdd() {
  const [start, setStart] = useState<QuickAddStart | null>(null);
  useEffect(() => onQuickAdd(setStart), []);
  useBackCloses(start !== null, () => setStart(null));
  if (!start) return null;
  return <Sheet start={start} onClose={() => setStart(null)} />;
}

interface Roles {
  teamIds: string[];
  quiet: boolean;
}

/** Saves one person in what was chosen: their teams (kept beside the ones they already follow) and the never-answer list. */
async function savePerson(view: PeopleView, who: { name: string; phone: string }, roles: Roles): Promise<void> {
  const known = view.people.find((p) => p.phone === who.phone);
  if (roles.teamIds.length) {
    await api.saveMember({ phone: who.phone, name: who.name || known?.name || '', teamIds: [...new Set([...(known?.teamIds ?? []), ...roles.teamIds])], lang: known?.lang });
  }
}

/** The never-answer list with these numbers added, sent once however many were added. */
async function saveQuiet(view: PeopleView, phones: string[]): Promise<void> {
  const before = view.people.filter((p) => p.quiet).map((p) => p.phone);
  const next = [...new Set([...before, ...phones])];
  if (next.length !== before.length) await api.setReplyRules({ quiet: next });
}

function Sheet({ start, onClose }: { start: QuickAddStart; onClose: () => void }) {
  const { t } = useSettings();
  const c = t.cc.qa;
  const [view, setView] = useState<PeopleView | null>(null);
  const [many, setMany] = useState(false);
  const [roles, setRoles] = useState<Roles>({ teamIds: [], quiet: false });
  const [done, setDone] = useState('');
  const [failures, setFailures] = useState<string[]>([]);
  const { busy, error, setError, run } = useAction();

  // One person
  const [q, setQ] = useState(start.phone ? '' : start.name ?? '');
  const [picked, setPicked] = useState<{ name: string; phone: string } | null>(start.phone ? { name: start.name ?? '', phone: asPhone(start.phone) || start.phone.replace(/\D/g, '') } : null);
  const [extra, setExtra] = useState('');
  // Many
  const [text, setText] = useState('');
  const lines = useMemo(() => parsePeopleLines(text), [text]);
  const ready = lines.filter((l) => !l.problem);

  const load = useCallback(() => api.people().then(setView, (e: Error) => setError(e.message)), [setError]);
  useEffect(() => {
    void load();
  }, [load]);

  const typedPhone = !picked && looksLikePhone(q);
  const name = (picked ? picked.name || extra : typedPhone ? extra : q).trim();
  const phone = picked ? picked.phone : typedPhone ? asPhone(q) : asPhone(extra);
  const known: Person | undefined = view?.people.find((p) => p.phone === phone);

  const toggleTeam = (id: string) => setRoles((r) => ({ ...r, teamIds: r.teamIds.includes(id) ? r.teamIds.filter((x) => x !== id) : [...r.teamIds, id] }));

  const reset = () => {
    setQ('');
    setPicked(null);
    setExtra('');
    setText('');
    setDone('');
    setFailures([]);
  };

  const addOne = () =>
    run(async () => {
      if (!view) return;
      if (!phone) return setError(c.needPhone);
      if (!roles.teamIds.length && !roles.quiet) return setError(c.needRole);
      if (roles.teamIds.length && !name && !known?.name) return setError(c.needName);
      await savePerson(view, { name, phone }, roles);
      if (roles.quiet) await saveQuiet(view, [phone]);
      peopleChanged();
      await load();
      setDone(c.done(name || known?.name || plusDigits(phone)));
    });

  const addMany = () =>
    run(async () => {
      if (!view) return;
      if (!roles.teamIds.length && !roles.quiet) return setError(c.needRole);
      const failed: string[] = [];
      const added: string[] = [];
      for (const l of ready) {
        try {
          await savePerson(view, l, roles);
          added.push(l.phone);
        } catch (e) {
          failed.push(`${l.name} (${plusDigits(l.phone)}): ${(e as Error).message}`);
        }
      }
      if (roles.quiet && added.length) await saveQuiet(view, added);
      peopleChanged();
      await load();
      setFailures(failed);
      setDone(c.doneMany(added.length));
    });

  return (
    <div className="sheet-backdrop" role="presentation" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sheet qa" role="dialog" aria-modal="true" aria-labelledby="qa-title">
        <div className="between">
          <h2 className="h2" id="qa-title" style={{ fontSize: '1.15em', margin: 0 }}>{c.title}</h2>
          <button className="btn ghost" type="button" onClick={onClose}>{c.close}</button>
        </div>

        {done ? (
          <>
            <p role="status" className="qa-done">{done}</p>
            {failures.length > 0 && (
              <div className="error" role="alert">
                {c.failed(failures.length)}
                <ul>{failures.map((f) => <li key={f}><bdi dir="auto">{f}</bdi></li>)}</ul>
              </div>
            )}
            <div className="row wrap">
              <button className="btn primary grow" type="button" onClick={reset}>{c.another}</button>
              <button className="btn secondary" type="button" onClick={onClose}>{c.close}</button>
            </div>
          </>
        ) : (
          <form className="tm-form" onSubmit={(e) => { e.preventDefault(); void (many ? addMany() : addOne()); }}>
            <div className="seg" role="radiogroup" aria-label={c.title}>
              <button type="button" role="radio" aria-checked={!many} onClick={() => { setMany(false); setError(''); }}>{c.one}</button>
              <button type="button" role="radio" aria-checked={many} onClick={() => { setMany(true); setError(''); }}>{c.many}</button>
            </div>

            {many ? (
              <div className="field">
                <label htmlFor="qa-paste">{c.paste}</label>
                <textarea id="qa-paste" rows={6} value={text} dir="auto" placeholder={c.pasteHint} onChange={(e) => setText(e.target.value)} />
                {lines.length > 0 && <span className="sub" role="status">{c.ready(ready.length)}</span>}
                {lines.filter((l) => l.problem).slice(0, 6).map((l) => (
                  <span key={l.line} className="sub qa-problem">{c.line(l.line, c.problems[l.problem!])}</span>
                ))}
              </div>
            ) : picked ? (
              <>
                <div className="qa-picked">
                  <span className="pp-av" aria-hidden="true">{initial(picked.name || extra)}</span>
                  <span className="grow">
                    {picked.name && <strong style={{ display: 'block' }}><bdi>{picked.name}</bdi></strong>}
                    <bdi dir="ltr" className="sub">{plusDigits(picked.phone)}</bdi>
                  </span>
                  <button className="btn ghost" type="button" onClick={() => { setPicked(null); setExtra(''); }}>{c.change}</button>
                </div>
                {!picked.name && <Field id="qa-extra" label={c.name} value={extra} onChange={setExtra} />}
              </>
            ) : (
              <>
                <Who q={q} setQ={(v) => { setQ(v); setError(''); }} onPick={(n, p) => { setPicked({ name: n, phone: asPhone(p) || p.replace(/\D/g, '') }); setError(''); }} />
                {q.trim().length > 0 && (typedPhone ? <Field id="qa-extra" label={c.name} value={extra} onChange={setExtra} /> : <Field id="qa-extra" label={c.phone} value={extra} onChange={setExtra} phone />)}
              </>
            )}

            <fieldset className="tm-fieldset">
              <legend className="section-label" style={{ padding: 0 }}>{c.role}</legend>
              {view ? (
                <div className="qa-roles">
                  {view.teams.map((team) => (
                    <button key={team.id} type="button" className="qa-role" aria-pressed={roles.teamIds.includes(team.id)} onClick={() => toggleTeam(team.id)}><bdi>{team.name}</bdi></button>
                  ))}
                  <button type="button" className="qa-role quiet" aria-pressed={roles.quiet} onClick={() => setRoles((r) => ({ ...r, quiet: !r.quiet }))}>{c.quiet}</button>
                  <NewTeam onAdded={async (id) => { await load(); setRoles((r) => ({ ...r, teamIds: [...r.teamIds, id] })); }} />
                </div>
              ) : (
                <div className="skeleton"><span /><span /></div>
              )}
            </fieldset>

            {error && <div className="error" role="alert">{error}</div>}
            <button className="btn primary big" type="submit" disabled={busy || !view || (many && ready.length === 0)}>
              {many ? c.addMany(ready.length) : name ? c.addOne(name) : c.addPlain}
            </button>
            <p className="sub">{c.ways}</p>
          </form>
        )}
      </div>
    </div>
  );
}

function Field({ id, label, value, onChange, phone = false }: { id: string; label: string; value: string; onChange: (v: string) => void; phone?: boolean }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} value={value} maxLength={80} autoComplete="off" {...(phone ? { dir: 'ltr' as const, inputMode: 'tel' as const } : {})} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

/** The one box: a name looks the contacts up after a short pause; a number is taken as it is. */
function Who({ q, setQ, onPick }: { q: string; setQ: (v: string) => void; onPick: (name: string, phone: string) => void }) {
  const { t } = useSettings();
  const c = t.cc.qa;
  const [cards, setCards] = useState<AddressCard[] | null>(null);
  const [open, setOpen] = useState<AddressCard | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    const query = q.trim();
    const mine = ++seq.current;
    // Too little to search by, or a number: nothing is looked up, and what was found before is put away.
    const search = query.length >= 2 && !looksLikePhone(query);
    const timer = setTimeout(() => {
      if (!search) return setCards(null);
      api.teamContacts(query).then(
        (found) => { if (mine === seq.current) setCards(found); },
        () => { if (mine === seq.current) setCards(null); },
      );
    }, search ? 250 : 0);
    return () => clearTimeout(timer);
  }, [q]);

  return (
    <div className="field">
      <label htmlFor="qa-who">{c.who}</label>
      <input id="qa-who" value={q} placeholder={c.whoHint} autoComplete="off" autoFocus onChange={(e) => { setQ(e.target.value); setOpen(null); }} />
      {cards && cards.length === 0 && <span className="sub" role="status">{c.noMatches}</span>}
      {cards && cards.length > 0 && (
        <ul className="tm-list" aria-label={c.who}>
          {cards.map((card, i) => (
            <li key={`${card.name}-${i}`} className="tm-item">
              <button
                type="button"
                className="tm-result"
                aria-expanded={card.phones.length > 1 ? open === card : undefined}
                disabled={card.phones.length === 0}
                onClick={() => (card.phones.length === 1 && card.phones[0] ? onPick(card.name, card.phones[0]) : setOpen(open === card ? null : card))}
              >
                <strong><bdi>{card.name}</bdi></strong>
                {card.org && <span className="sub"><bdi>{card.org}</bdi></span>}
                {card.phones.length === 1 && <bdi dir="ltr" className="sub">{plusDigits(card.phones[0] ?? '')}</bdi>}
                {card.phones.length > 1 && <span className="sub">{t.tm.pickNumber}</span>}
              </button>
              {open === card && card.phones.length > 1 && (
                <div role="group" aria-label={t.tm.pickNumber} className="tm-numbers">
                  <span className="sub">{t.tm.pickNumber}</span>
                  {card.phones.map((p) => (
                    <button key={p} type="button" className="btn secondary" onClick={() => onPick(card.name, p)}><bdi dir="ltr">{plusDigits(p)}</bdi></button>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A team made on the spot, so adding someone to a team that does not exist yet is still one visit. */
function NewTeam({ onAdded }: { onAdded: (id: string) => Promise<void> }) {
  const { t } = useSettings();
  const c = t.cc.qa;
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const { busy, error, run } = useAction();
  if (!open) return <button type="button" className="qa-role new" onClick={() => setOpen(true)}>{c.newTeam}</button>;
  const create = () =>
    run(async () => {
      if (!name.trim()) return;
      const team = await api.addTeam(name.trim());
      setName('');
      setOpen(false);
      await onAdded(team.id);
    });
  return (
    <span className="qa-newteam">
      <input value={name} maxLength={60} aria-label={c.newTeamName} placeholder={c.newTeamName} autoFocus onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void create(); } }} />
      <button type="button" className="btn secondary" disabled={busy || !name.trim()} onClick={() => void create()}>{c.create}</button>
      {error && <span className="error" role="alert">{error}</span>}
    </span>
  );
}
