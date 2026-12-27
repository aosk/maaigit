import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { JusticeAttempt, JusticeView } from '../../shared/types';
import { api } from '../api';

const when = (iso: string) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
const WHAT: Record<JusticeAttempt['what'], string> = {
  sent: 'Code sent',
  'not-allowed': 'Not on the list: nothing sent',
  limited: 'Hourly limit reached: nothing sent',
  'send-failed': 'Code could not be sent',
  'signed-in': 'Signed in',
  'wrong-code': 'Wrong or expired code',
};
type Person = JusticeView['people'][number];
/** The list's last line: a name typed by hand. */
const OTHER = '(other)';
const EMPTY = { name: '', org: '', phone: '', expiresOn: '' };
const line = { gap: 12, padding: '10px 0', borderBottom: '1px solid var(--sep)' };

/** Admin → Platform: who may enter the justice platform at /justice/, and how it is doing. */
export function PlatformAccess() {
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
      setError(e instanceof Error ? e.message : 'That did not work.');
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
      setError(e instanceof Error ? e.message : 'That did not work.');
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

  if (!v) return <p className={error ? 'error' : 'sub'} role={error ? 'alert' : undefined}>{error || 'Loading…'}</p>;
  const channel = v.channel.botOnline ? 'Codes go out through your WhatsApp bot' : v.channel.twilio ? 'The bot is offline: codes go out through Twilio' : 'The bot is offline: no codes can be sent';
  const choices: { name: string; input?: number; output?: number }[] = models?.map((name) => ({ name })) ?? v.ask.choices ?? [];
  const current = v.ask.model ?? v.ask.provider?.suggested ?? '';
  const known = choices.some((m) => m.name === current);
  const field = (key: keyof typeof EMPTY, label: string, type = 'text') => (
    <div className="field" style={{ flex: '1 1 180px', minWidth: 0 }}>
      <label htmlFor={`pf-${key}`}>{label}</label>
      <input id={`pf-${key}`} type={type} dir={key === 'phone' ? 'ltr' : 'auto'} value={form[key]} required={key === 'name' || key === 'phone'} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
    </div>
  );

  return (
    <>
      {error && <div className="error" role="alert">{error}</div>}
      <section aria-label="Justice platform" className="admin-card">
        <div className="between wrap">
          <h2 className="h2" style={{ fontSize: 18 }}>Justice platform</h2>
          <div className="row" style={{ gap: 10 }}>
            <span className="sub">{v.open ? 'Open' : 'Closed'}</span>
            <button role="switch" className="switch" aria-checked={v.open} aria-label="Open the platform to the people below" disabled={busy} onClick={() => run(() => api.setJustice({ open: !v.open }))}><span /></button>
          </div>
        </div>
        <span className="sub" style={{ overflowWrap: 'anywhere' }}>Visitors sign in at <a href="/justice/" target="_blank" rel="noreferrer">{window.location.origin}/justice/</a> with a code on WhatsApp, and stay in for {v.sessionHours} hours. Closing it stops everyone at once.</span>
        <div style={{ color: v.channel.botOnline || v.channel.twilio ? undefined : 'var(--danger)' }}>{channel}</div>
        {v.channel.lastFailure && <span className="sub">Last failure {when(v.channel.lastFailure.at)}: {v.channel.lastFailure.why}</span>}
        <div className="between wrap" style={{ gap: 10 }}>
          <span className="sub">{v.files.ready ? <>Platform files uploaded {when(v.files.uploadedAt!)}: <bdi>{v.files.title}</bdi> ({v.files.kb} KB)</> : 'The platform files are not uploaded yet'}</span>
          <button className="btn" type="button" disabled={busy} onClick={() => file.current?.click()}>{v.files.ready ? 'Replace files (zip)' : 'Upload files (zip)'}</button>
          <input ref={file} type="file" accept=".zip,application/zip" hidden aria-label="Platform zip file" onChange={(e) => {
            const chosen = e.target.files?.[0];
            e.target.value = '';
            if (chosen) void run(() => api.uploadJusticeFiles(chosen));
          }} />
        </div>
        <div className="between wrap" style={{ gap: 10 }}>
          <span className="sub">{v.skill.ready ? <>Consultant knowledge base v{v.skill.version ?? '?'} ({v.skill.count} sections){v.skill.uploadedAt ? <>, uploaded {when(v.skill.uploadedAt)}</> : null}. The consultant answers from it.</> : 'No knowledge base yet — the consultant uses the content the page sends.'}</span>
          <button className="btn" type="button" disabled={busy} onClick={() => skill.current?.click()}>{v.skill.ready ? 'Replace knowledge base (.skill)' : 'Upload knowledge base (.skill)'}</button>
          <input ref={skill} type="file" accept=".skill,.zip,application/zip" hidden aria-label="Consultant skill file" onChange={(e) => {
            const chosen = e.target.files?.[0];
            e.target.value = '';
            if (chosen) void run(() => api.uploadJusticeSkill(chosen));
          }} />
        </div>
      </section>

      <section aria-label="Allowed people" className="admin-card">
        <h2 className="h2" style={{ fontSize: 18 }}>Allowed people ({v.people.length})</h2>
        <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="row wrap" style={{ gap: 12, alignItems: 'flex-end' }}>
            {field('name', 'Name')}
            {field('org', 'Organization')}
            {field('phone', 'Mobile', 'tel')}
            {field('expiresOn', 'Last day (optional)', 'date')}
          </div>
          <div className="row wrap" style={{ gap: 10 }}>
            <button className="btn primary" type="submit" disabled={busy}>{editing ? 'Save' : 'Add person'}</button>
            {editing && <button className="btn" type="button" onClick={() => { setEditing(''); setForm(EMPTY); }}>Cancel</button>}
          </div>
        </form>
        {v.people.length === 0 && <p className="sub">Nobody yet. Only people you add here can get a code.</p>}
        {v.people.map((p) => (
          <div key={p.id} style={line}>
            <div className="between" style={{ gap: 12 }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600 }}><bdi>{p.name}</bdi>{p.org && <> · <bdi>{p.org}</bdi></>}</div>
                <div className="sub">+{p.phone} · {p.logins ? `${p.logins} sign-ins, last ${when(p.lastLogin!)}` : 'never signed in'}{p.expiresOn && ` · until ${p.expiresOn}`}{p.enabled && !p.active && ' (ended)'}</div>
                {!p.inContacts && <div className="sub">Not in your phone&apos;s contacts. Save the number there: WhatsApp trusts messages to contacts more.</div>}
              </div>
              <button role="switch" className="switch" aria-checked={p.enabled} aria-label={`Allow ${p.name}`} disabled={busy} onClick={() => run(() => api.updateJusticePerson(p.id, { enabled: !p.enabled }))}><span /></button>
            </div>
            <div className="row wrap" style={{ gap: 8, marginTop: 8 }}>
              <button className="btn" type="button" onClick={() => edit(p)}>Edit</button>
              <button className="btn" type="button" disabled={busy} onClick={() => run(() => api.endJusticeSessions(p.id))}>End sessions now</button>
              <button className="btn" type="button" disabled={busy} onClick={() => window.confirm(`Remove ${p.name}?`) && void run(() => api.removeJusticePerson(p.id))}>Remove</button>
            </div>
          </div>
        ))}
      </section>

      <section aria-label="Platform assistant" className="admin-card">
        <h2 className="h2" style={{ fontSize: 18 }}>Assistant «مستشار المرفق العدلي»</h2>
        <span className="sub">{v.ask.ready ? `Claude this month: $${v.ask.spent.toFixed(2)} of $${v.ask.monthlyUsd}, by MAAI's estimate.` : 'No Claude key: the assistant is off.'}</span>
        <div className="between wrap" style={{ gap: 10 }}>
          <span>Answered by <b>{v.ask.model && v.ask.provider ? <bdi>{v.ask.model}</bdi> : 'Claude'}</b>{v.ask.model && v.ask.provider && ` (${v.ask.provider.name})`}</span>
          <div className="row wrap" style={{ gap: 8 }}>
            {v.ask.provider && !v.ask.provider.problem && !v.ask.provider.typed && !models && <button className="btn" type="button" disabled={busy} onClick={() => void listModels()}>Choose the model ({v.ask.provider.name})</button>}
            {v.ask.model && <button className="btn" type="button" disabled={busy} onClick={() => run(() => api.setJusticeAnswerer(''))}>Back to Claude</button>}
          </div>
        </div>
        {(models || (v.ask.provider?.typed && !v.ask.provider.problem)) && (
          <form key={v.ask.model ?? ''} className="row wrap" style={{ gap: 12, alignItems: 'flex-end' }} onSubmit={(e) => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            const model = form.get('typed') ?? form.get('model');
            if (typeof model === 'string' && model) void run(() => api.setJusticeAnswerer(model)).then((ok) => {
              if (!ok) return;
              setModels(null);
              setPicked(null);
            });
          }}>
            <div className="field" style={{ flex: '1 1 220px', minWidth: 0 }}>
              <label htmlFor="ask-model">Model</label>
              <select id="ask-model" name="model" dir="ltr" required value={picked ?? (known || !current ? current : OTHER)} onChange={(e) => setPicked(e.target.value)}>
                <option value="" disabled>{choices.length || v.ask.provider?.typed ? 'Choose…' : 'This key offers none'}</option>
                {choices.map((m) => <option key={m.name} value={m.name}>{m.name}{m.input !== undefined && ` · $${m.input} in, $${m.output} out`}</option>)}
                {v.ask.provider?.typed && <option value={OTHER}>Another name…</option>}
              </select>
              {(picked ?? (known || !current ? '' : OTHER)) === OTHER && <input name="typed" aria-label="Model name, as the service has it" placeholder="Name of the deployment" dir="ltr" required maxLength={120} autoCapitalize="none" autoCorrect="off" spellCheck={false} defaultValue={current} />}
            </div>
            <button className="btn primary" type="submit" disabled={busy}>{busy ? 'Trying it…' : 'Try it and use it'}</button>
            {models && <button className="btn" type="button" onClick={() => setModels(null)}>Cancel</button>}
          </form>
        )}
        {!v.ask.provider && <span className="sub">To use another company&apos;s model, add its key on Render as JUSTICE_AI_KEY, then choose the model here.</span>}
        {v.ask.provider?.problem && <span style={{ color: 'var(--danger)' }}>{v.ask.provider.problem}</span>}
        {v.ask.model && v.ask.provider && <span className="sub">Today about ${v.ask.other.dayUsd.toFixed(2)} of ${v.ask.otherDailyUsd}; this month {v.ask.other.questions} answers, about ${v.ask.other.usd.toFixed(2)}, by MAAI&apos;s estimate. At the limit, or if it fails, Claude answers.</span>}
        {v.ask.otherFailure && <span className="sub">Last failure {when(v.ask.otherFailure.at)}: {v.ask.otherFailure.why}</span>}
        <form className="row wrap" style={{ gap: 12, alignItems: 'flex-end' }} onSubmit={(e) => {
          e.preventDefault();
          if (limits) void run(() => api.setJustice({ perDay: Number(limits.perDay), monthlyUsd: Number(limits.monthlyUsd), otherDailyUsd: Number(limits.otherDailyUsd) })).then((ok) => ok && setLimits(null));
        }}>
          {(['perDay', ...(v.ask.provider ? ['otherDailyUsd' as const] : []), 'monthlyUsd'] as const).map((k) => (
            <div key={k} className="field" style={{ flex: '1 1 150px' }}>
              <label htmlFor={`ask-${k}`}>{k === 'perDay' ? 'Questions a day, each' : k === 'otherDailyUsd' ? `Dollars a day, ${v.ask.provider?.name}` : 'Dollars a month, Claude'}</label>
              <input id={`ask-${k}`} type="number" min={0} step={k === 'perDay' ? 1 : 'any'} required value={limits?.[k] ?? String(v.ask[k])} onChange={(e) => setLimits({ perDay: String(v.ask.perDay), monthlyUsd: String(v.ask.monthlyUsd), otherDailyUsd: String(v.ask.otherDailyUsd), ...limits, [k]: e.target.value })} />
            </div>
          ))}
          <button className="btn" type="submit" disabled={busy || !limits}>Save limits</button>
        </form>
      </section>

      <section aria-label="Sign-in attempts" className="admin-card">
        <h2 className="h2" style={{ fontSize: 18 }}>Last attempts</h2>
        {v.log.length === 0 && <p className="sub">None yet.</p>}
        {v.log.map((a, i) => (
          <div key={`${a.at}-${i}`} className="between wrap" style={line}>
            <span dir="auto">{a.name ?? `+${a.phone}`}</span>
            <span className="sub">{WHAT[a.what]} · {when(a.at)}</span>
          </div>
        ))}
      </section>
    </>
  );
}
