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
  const [limits, setLimits] = useState<{ perDay: string; monthlyUsd: string } | null>(null);
  /** The models the other company's key offers, once asked for. */
  const [models, setModels] = useState<string[] | null>(null);
  const file = useRef<HTMLInputElement>(null);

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
        <h2 className="h2" style={{ fontSize: 18 }}>Assistant «افهم العدل»</h2>
        <span className="sub">{v.ask.ready ? `This month $${v.ask.spent.toFixed(2)} of $${v.ask.monthlyUsd}, by MAAI's estimate. At the limit only the assistant stops.` : 'No Claude key: the assistant is off.'}</span>
        <div className="between wrap" style={{ gap: 10 }}>
          <span>Answered by <b>{v.ask.model && v.ask.provider ? <bdi>{v.ask.model}</bdi> : 'Claude'}</b>{v.ask.model && v.ask.provider && ` (${v.ask.provider.name})`}</span>
          <div className="row wrap" style={{ gap: 8 }}>
            {v.ask.provider && !v.ask.provider.problem && !models && <button className="btn" type="button" disabled={busy} onClick={() => (v.ask.provider?.typed ? setModels([]) : void listModels())}>Choose the model ({v.ask.provider.name})</button>}
            {v.ask.model && <button className="btn" type="button" disabled={busy} onClick={() => run(() => api.setJusticeAnswerer(''))}>Back to Claude</button>}
          </div>
        </div>
        {models && (
          <form className="row wrap" style={{ gap: 12, alignItems: 'flex-end' }} onSubmit={(e) => {
            e.preventDefault();
            const model = new FormData(e.currentTarget).get('model');
            if (typeof model === 'string' && model) void run(() => api.setJusticeAnswerer(model)).then((ok) => ok && setModels(null));
          }}>
            <div className="field" style={{ flex: '1 1 220px', minWidth: 0 }}>
              <label htmlFor="ask-model">{v.ask.provider?.name === 'Azure' ? 'Deployment name, as in Azure' : 'Model'}</label>
              {v.ask.provider?.typed ? <input id="ask-model" name="model" dir="ltr" required maxLength={120} autoCapitalize="none" autoCorrect="off" spellCheck={false} defaultValue={v.ask.model ?? v.ask.provider.suggested ?? ''} /> : <select id="ask-model" name="model" dir="ltr" required defaultValue={v.ask.model ?? ''}>
                <option value="" disabled>{models.length ? 'Choose…' : 'This key offers none'}</option>
                {models.map((m) => <option key={m}>{m}</option>)}
              </select>}
            </div>
            <button className="btn primary" type="submit" disabled={busy}>{busy ? 'Trying it…' : 'Try it and use it'}</button>
            <button className="btn" type="button" onClick={() => setModels(null)}>Cancel</button>
          </form>
        )}
        {!v.ask.provider && <span className="sub">To use another company&apos;s model, add its key on Render as JUSTICE_AI_KEY, then choose the model here.</span>}
        {v.ask.provider?.problem && <span style={{ color: 'var(--danger)' }}>{v.ask.provider.problem}</span>}
        {v.ask.model && v.ask.provider && <span className="sub">{v.ask.other ? `Answers this month: ${v.ask.other.questions} (${v.ask.other.tokens.toLocaleString('en')} tokens). ` : ''}MAAI does not know its price: set a spending limit with {v.ask.provider.name}. If it fails, Claude answers.</span>}
        {v.ask.otherFailure && <span className="sub">Last failure {when(v.ask.otherFailure.at)}: {v.ask.otherFailure.why}</span>}
        <form className="row wrap" style={{ gap: 12, alignItems: 'flex-end' }} onSubmit={(e) => {
          e.preventDefault();
          if (limits) void run(() => api.setJustice({ perDay: Number(limits.perDay), monthlyUsd: Number(limits.monthlyUsd) })).then((ok) => ok && setLimits(null));
        }}>
          {(['perDay', 'monthlyUsd'] as const).map((k) => (
            <div key={k} className="field" style={{ flex: '1 1 150px' }}>
              <label htmlFor={`ask-${k}`}>{k === 'perDay' ? 'Questions a day, each' : 'Dollars a month, in all'}</label>
              <input id={`ask-${k}`} type="number" min={0} required value={limits?.[k] ?? String(v.ask[k])} onChange={(e) => setLimits({ perDay: String(v.ask.perDay), monthlyUsd: String(v.ask.monthlyUsd), ...limits, [k]: e.target.value })} />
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
