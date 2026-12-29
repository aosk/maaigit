import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { JusticeView } from '../../../../shared/types';
import { api } from '../../../api';
import { Group } from '../../../components/Group';
import { dayTime } from '../../../format';
import { useSettings } from '../../../settings';
import { allowedCount } from './summary';

type Person = JusticeView['people'][number];
/** The list's last line: a name typed by hand. */
const OTHER = '(other)';
const EMPTY = { name: '', org: '', phone: '', expiresOn: '' };

/**
 * My platforms → the justice platform: whether it is open, who may enter it, what it may spend, who answers in it,
 * its files, and the last sign-in attempts. Everything the admin portal's Platform page did, in the app's language.
 */
export function Justice() {
  const { t, settings } = useSettings();
  const j = t.pf.j;
  const lang = settings.lang;
  const [v, setV] = useState<JusticeView | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(EMPTY);
  /** The person being edited; empty while adding. */
  const [editing, setEditing] = useState('');
  const [limits, setLimits] = useState<{ perDay: string; monthlyUsd: string; otherDailyUsd: string } | null>(null);
  /** The models the other company's key offers, once asked for. */
  const [models, setModels] = useState<string[] | null>(null);
  /** What is chosen in the list, before it is tried. */
  const [picked, setPicked] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const skill = useRef<HTMLInputElement>(null);

  const load = useCallback((background = false) => {
    api.justice(background).then(setV).catch((e: Error) => background || setError(e.message));
  }, []);
  useEffect(() => {
    load();
    const timer = setInterval(() => document.hidden || load(true), 15_000);
    return () => clearInterval(timer);
  }, [load]);

  async function run(work: () => Promise<JusticeView>): Promise<boolean> {
    setBusy(true);
    setError('');
    try {
      setV(await work());
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : j.failed);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function listModels() {
    setBusy(true);
    setError('');
    try {
      setModels((await api.justiceModels()).models);
    } catch (e) {
      setError(e instanceof Error ? e.message : j.failed);
    } finally {
      setBusy(false);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (await run(() => (editing ? api.updateJusticePerson(editing, form) : api.addJusticePerson(form)))) {
      setForm(EMPTY);
      setEditing('');
    }
  }
  const edit = (p: Person) => {
    setEditing(p.id);
    setForm({ name: p.name, org: p.org, phone: `+${p.phone}`, expiresOn: p.expiresOn ?? '' });
  };

  if (!v) return error ? <div className="error" role="alert">{error}</div> : <section className="card"><div className="skeleton"><span /><span /></div></section>;

  const when = (iso: string) => dayTime(iso, lang);
  const canSend = v.channel.botOnline || v.channel.twilio;
  const channel = v.channel.botOnline ? j.byBot : v.channel.twilio ? j.byTwilio : j.noChannel;
  const choices: { name: string; input?: number; output?: number }[] = models?.map((name) => ({ name })) ?? v.ask.choices ?? [];
  const current = v.ask.model ?? v.ask.provider?.suggested ?? '';
  const known = choices.some((m) => m.name === current);
  const labels = { name: j.name, org: j.org, phone: j.phone, expiresOn: j.lastDay };
  const field = (key: keyof typeof EMPTY, type = 'text') => (
    <div className="field" style={{ flex: '1 1 180px', minWidth: 0 }}>
      <label htmlFor={`pf-${key}`}>{labels[key]}</label>
      <input id={`pf-${key}`} type={type} dir={key === 'phone' ? 'ltr' : 'auto'} value={form[key]} required={key === 'name' || key === 'phone'} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
    </div>
  );
  const limitKeys = ['perDay', ...(v.ask.provider ? ['otherDailyUsd' as const] : []), 'monthlyUsd'] as const;
  const limitLabel = (k: (typeof limitKeys)[number]) => (k === 'perDay' ? j.perDay : k === 'otherDailyUsd' ? j.otherDaily(v.ask.provider?.name ?? '') : j.monthly);

  return (
    <>
      {error && <div className="error" role="alert">{error}</div>}

      <section className="card" aria-label={t.pf.justice}>
        <div className="tm-switch-row">
          <span id="pf-open">
            <strong>{v.open ? t.pf.open : t.pf.closed}</strong>
            <span className="sub" style={{ display: 'block' }}>{j.openLabel}</span>
          </span>
          <button role="switch" className="switch" aria-checked={v.open} aria-labelledby="pf-open" disabled={busy} onClick={() => run(() => api.setJustice({ open: !v.open }))}><span /></button>
        </div>
        <span className="sub">{j.where(v.sessionHours)}</span>
        <span className="sub" style={{ overflowWrap: 'anywhere' }}>{j.address}: <a href="/justice/" target="_blank" rel="noreferrer" dir="ltr">{window.location.origin}/justice/</a></span>
        <div className={canSend ? undefined : 'error'} role={canSend ? undefined : 'alert'}>{channel}</div>
        {v.channel.lastFailure && <span className="sub">{j.lastFailure(when(v.channel.lastFailure.at), '')}<bdi dir="auto">{v.channel.lastFailure.why}</bdi></span>}
      </section>

      <Group id="pf-people" title={j.people} hint={j.peopleCount(allowedCount(v))} defaultOpen>
        <section className="card">
          <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="row wrap" style={{ gap: 12, alignItems: 'flex-end' }}>
              {field('name')}
              {field('org')}
              {field('phone', 'tel')}
              {field('expiresOn', 'date')}
            </div>
            <div className="row wrap" style={{ gap: 10 }}>
              <button className="btn primary" type="submit" disabled={busy}>{editing ? j.save : j.add}</button>
              {editing && <button className="btn secondary" type="button" onClick={() => { setEditing(''); setForm(EMPTY); }}>{j.cancel}</button>}
            </div>
          </form>
          {v.people.length === 0 && <p className="sub">{j.nobody}</p>}
          <ul className="pp-list">
            {v.people.map((p) => (
              <li key={p.id} className="pp-row pf-person">
                <div className="between" style={{ gap: 12 }}>
                  <div style={{ minWidth: 0 }}>
                    <strong><bdi>{p.name}</bdi>{p.org && <> · <bdi>{p.org}</bdi></>}</strong>
                    <div className="sub">
                      <bdi dir="ltr">+{p.phone}</bdi> · {p.logins ? j.logins(p.logins, when(p.lastLogin!)) : j.never}
                      {p.expiresOn && <> · {j.until} <bdi dir="ltr" style={{ whiteSpace: 'nowrap' }}>{p.expiresOn}</bdi></>}
                      {p.enabled && !p.active && <> ({j.ended})</>}
                    </div>
                    {!p.inContacts && <div className="sub">{j.notInContacts}</div>}
                  </div>
                  <button role="switch" className="switch" aria-checked={p.enabled} aria-label={j.allow(p.name)} disabled={busy} onClick={() => run(() => api.updateJusticePerson(p.id, { enabled: !p.enabled }))}><span /></button>
                </div>
                <div className="row wrap" style={{ gap: 8 }}>
                  <button className="btn secondary" type="button" onClick={() => edit(p)}>{j.edit}</button>
                  <button className="btn secondary" type="button" disabled={busy} onClick={() => run(() => api.endJusticeSessions(p.id))}>{j.endSessions}</button>
                  <button className="btn danger" type="button" disabled={busy} onClick={() => window.confirm(j.removeConfirm(p.name)) && void run(() => api.removeJusticePerson(p.id))}>{j.remove}</button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      </Group>

      <Group id="pf-budget" title={j.budget} hint={v.ask.ready ? j.budgetLine(v.ask.spent.toFixed(2), String(v.ask.monthlyUsd)) : j.noKey}>
        <section className="card">
          {v.ask.ready ? (
            <>
              <div>
                <strong>{j.budgetLine(v.ask.spent.toFixed(2), String(v.ask.monthlyUsd))}</strong>
                <span className="md-track" role="img" aria-label={j.budgetLine(v.ask.spent.toFixed(2), String(v.ask.monthlyUsd))} style={{ marginTop: 8 }}>
                  <span style={{ width: `${Math.min(100, Math.max(2, v.ask.monthlyUsd > 0 ? (v.ask.spent / v.ask.monthlyUsd) * 100 : 0))}%` }} />
                </span>
              </div>
              <span className="sub">{j.spentNote}</span>
            </>
          ) : (
            <span className="sub">{j.noKey}</span>
          )}
          {v.ask.model && v.ask.provider && <span className="sub">{j.otherSpent(v.ask.other.dayUsd.toFixed(2), String(v.ask.otherDailyUsd), v.ask.other.questions, v.ask.other.usd.toFixed(2))}</span>}
          <form className="row wrap" style={{ gap: 12, alignItems: 'flex-end' }} onSubmit={(e) => {
            e.preventDefault();
            if (limits) void run(() => api.setJustice({ perDay: Number(limits.perDay), monthlyUsd: Number(limits.monthlyUsd), otherDailyUsd: Number(limits.otherDailyUsd) })).then((ok) => ok && setLimits(null));
          }}>
            {limitKeys.map((k) => (
              <div key={k} className="field" style={{ flex: '1 1 150px', minWidth: 0 }}>
                <label htmlFor={`ask-${k}`}>{limitLabel(k)}</label>
                <input id={`ask-${k}`} type="number" inputMode="decimal" dir="ltr" min={0} step={k === 'perDay' ? 1 : 'any'} required value={limits?.[k] ?? String(v.ask[k])} onChange={(e) => setLimits({ perDay: String(v.ask.perDay), monthlyUsd: String(v.ask.monthlyUsd), otherDailyUsd: String(v.ask.otherDailyUsd), ...limits, [k]: e.target.value })} />
              </div>
            ))}
            <button className="btn primary" type="submit" disabled={busy || !limits}>{j.saveLimits}</button>
          </form>
        </section>
      </Group>

      <Group id="pf-assistant" title={j.assistant} hint={v.ask.model && v.ask.provider ? v.ask.model : 'Claude'}>
        <section className="card">
          <div className="between wrap" style={{ gap: 10 }}>
            <span>{j.answeredBy}: <strong>{v.ask.model && v.ask.provider ? <bdi dir="ltr">{v.ask.model}</bdi> : 'Claude'}</strong>{v.ask.model && v.ask.provider && <> (<bdi>{v.ask.provider.name}</bdi>)</>}</span>
            <div className="row wrap" style={{ gap: 8 }}>
              {v.ask.provider && !v.ask.provider.problem && !v.ask.provider.typed && !models && <button className="btn secondary" type="button" disabled={busy} onClick={() => void listModels()}>{j.chooseModel(v.ask.provider.name)}</button>}
              {v.ask.model && <button className="btn secondary" type="button" disabled={busy} onClick={() => run(() => api.setJusticeAnswerer(''))}>{j.backToClaude}</button>}
            </div>
          </div>
          {(models || (v.ask.provider?.typed && !v.ask.provider.problem)) && (
            <form key={v.ask.model ?? ''} className="row wrap" style={{ gap: 12, alignItems: 'flex-end' }} onSubmit={(e) => {
              e.preventDefault();
              const sent = new FormData(e.currentTarget);
              const model = sent.get('typed') ?? sent.get('model');
              if (typeof model === 'string' && model) void run(() => api.setJusticeAnswerer(model)).then((ok) => {
                if (!ok) return;
                setModels(null);
                setPicked(null);
              });
            }}>
              <div className="field" style={{ flex: '1 1 220px', minWidth: 0 }}>
                <label htmlFor="ask-model">{j.model}</label>
                <select id="ask-model" name="model" dir="ltr" required value={picked ?? (known || !current ? current : OTHER)} onChange={(e) => setPicked(e.target.value)}>
                  <option value="" disabled>{choices.length || v.ask.provider?.typed ? j.choose : j.none}</option>
                  {choices.map((m) => <option key={m.name} value={m.name}>{m.name}{m.input !== undefined && m.output !== undefined && ` · ${j.price(m.input, m.output)}`}</option>)}
                  {v.ask.provider?.typed && <option value={OTHER}>{j.another}</option>}
                </select>
                {(picked ?? (known || !current ? '' : OTHER)) === OTHER && <input name="typed" aria-label={j.typed} placeholder={j.typedHint} dir="ltr" required maxLength={120} autoCapitalize="none" autoCorrect="off" spellCheck={false} defaultValue={current} />}
              </div>
              <button className="btn primary" type="submit" disabled={busy}>{busy ? j.trying : j.tryIt}</button>
              {models && <button className="btn secondary" type="button" onClick={() => setModels(null)}>{j.cancel}</button>}
            </form>
          )}
          {!v.ask.provider && <span className="sub">{j.otherKey}</span>}
          {v.ask.provider?.problem && <div className="error" role="alert"><bdi dir="auto">{v.ask.provider.problem}</bdi></div>}
          {v.ask.otherFailure && <span className="sub">{j.lastFailure(when(v.ask.otherFailure.at), '')}<bdi dir="auto">{v.ask.otherFailure.why}</bdi></span>}
        </section>
      </Group>

      <Group id="pf-files" title={j.files}>
        <section className="card">
          <span className="sub">{v.files.ready ? j.filesReady(when(v.files.uploadedAt!), v.files.title ?? '', v.files.kb ?? 0) : j.filesNone}</span>
          <button className="btn secondary" type="button" disabled={busy} onClick={() => file.current?.click()}>{v.files.ready ? j.filesReplace : j.filesUpload}</button>
          <input ref={file} type="file" accept=".zip,application/zip" hidden aria-label={j.filesInput} onChange={(e) => {
            const chosen = e.target.files?.[0];
            e.target.value = '';
            if (chosen) void run(() => api.uploadJusticeFiles(chosen));
          }} />
          <span className="sub">{v.skill.ready ? j.kbReady(v.skill.version ?? '?', v.skill.count ?? 0, v.skill.uploadedAt ? when(v.skill.uploadedAt) : '') : j.kbNone}</span>
          <button className="btn secondary" type="button" disabled={busy} onClick={() => skill.current?.click()}>{v.skill.ready ? j.kbReplace : j.kbUpload}</button>
          <input ref={skill} type="file" accept=".skill,.zip,application/zip" hidden aria-label={j.kbInput} onChange={(e) => {
            const chosen = e.target.files?.[0];
            e.target.value = '';
            if (chosen) void run(() => api.uploadJusticeSkill(chosen));
          }} />
        </section>
      </Group>

      <Group id="pf-log" title={j.log} hint={j.logHint}>
        <section className="card">
          {v.log.length === 0 && <p className="sub">{j.logNone}</p>}
          <ul className="pp-list">
            {v.log.map((a, i) => (
              <li key={`${a.at}-${i}`} className="pp-row between wrap" style={{ padding: '10px 0', gap: 8 }}>
                <span>{a.name ? <bdi>{a.name}</bdi> : <bdi dir="ltr">+{a.phone}</bdi>}</span>
                <span className="sub">{j.what[a.what]} · {when(a.at)}</span>
              </li>
            ))}
          </ul>
        </section>
      </Group>
    </>
  );
}
