import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { ApiKeyView, KeyService } from '../../../../shared/types';
import { api } from '../../../api';
import { Group } from '../../../components/Group';
import { useOnRefresh } from '../../../refresh';
import { useSettings } from '../../../settings';
import { KEY_SERVICES, keyLevel, keysDue, keyWhen, pillOf, serviceName } from './summary';

const EMPTY = { name: '', service: 'anthropic' as KeyService, expiresOn: '', envVar: '' };

/** One key: its name, service, where it is used, how long it has, and the actions. */
function KeyRow({ entry, onChange }: { entry: ApiKeyView; onChange: (list: ApiKeyView[]) => void }) {
  const { t } = useSettings();
  const k = t.bt.keys;
  const [editing, setEditing] = useState<'date' | 'renew' | null>(null);
  const [date, setDate] = useState(entry.expiresOn ?? '');
  const [error, setError] = useState('');

  async function run(work: Promise<ApiKeyView[]>) {
    try {
      onChange(await work);
      setEditing(null);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : t.bt.failed);
    }
  }

  return (
    <li className="pp-row bt-row">
      <div className="between" style={{ alignItems: 'flex-start' }}>
        <div style={{ minWidth: 0 }}>
          <div className="row wrap" style={{ gap: 6 }}>
            <strong className="wrap-anywhere"><bdi dir="auto">{entry.name}</bdi></strong>
            {entry.source === 'email' && <span className="bt-chip">{k.fromEmail}</span>}
            {entry.inUse && <span className="bt-chip">{k.inUse}</span>}
          </div>
          <div className="sub wrap-anywhere">
            <bdi>{serviceName(entry.service, k.other)}</bdi>
            {entry.envVar && <> · <code className="bt-cmd" dir="ltr">{entry.envVar}</code></>}
            {entry.expiresOn && <> · <bdi dir="ltr">{entry.expiresOn}</bdi></>}
            {entry.renewedAt && <> · {k.renewed} <bdi dir="ltr">{entry.renewedAt.slice(0, 10)}</bdi></>}
          </div>
          {entry.note && <div className="sub wrap-anywhere"><bdi dir="auto">{entry.note}</bdi></div>}
        </div>
        <span className={`md-pill ${pillOf(keyLevel(entry))}`}>{keyWhen(entry, k.when)}</span>
      </div>

      {editing ? (
        <form
          className="bt-form"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void run(api.adminUpdateKey(entry.id, { expiresOn: date, renewed: editing === 'renew' }));
          }}
        >
          <div className="field">
            <label htmlFor={`bt-date-${entry.id}`}>{editing === 'renew' ? k.newExpiry : k.expiresOn}</label>
            <input id={`bt-date-${entry.id}`} type="date" dir="ltr" value={date} onChange={(e) => setDate(e.target.value)} />
            {editing === 'renew' && <span className="sub">{k.leaveEmpty}</span>}
          </div>
          <div className="row wrap">
            <button className="btn primary" type="submit">{editing === 'renew' ? k.markRenewed : k.save}</button>
            <button className="btn secondary" type="button" onClick={() => setEditing(null)}>{k.cancel}</button>
          </div>
        </form>
      ) : (
        <div className="row wrap">
          {entry.renewUrl && <a className="btn secondary bt-go" href={entry.renewUrl} target="_blank" rel="noreferrer">{k.makeNew}</a>}
          <button className="btn secondary" type="button" onClick={() => { setDate(''); setEditing('renew'); }}>{k.iRenewed}</button>
          <button className="btn secondary" type="button" onClick={() => { setDate(entry.expiresOn ?? ''); setEditing('date'); }}>{entry.expiresOn ? k.changeDate : k.addDate}</button>
          {!entry.id.startsWith('env:') && (
            <button className="btn danger" type="button" onClick={() => window.confirm(k.removeConfirm(entry.name)) && void run(api.adminRemoveKey(entry.id))}>{k.remove}</button>
          )}
        </div>
      )}
      {error && <div className="error" role="alert"><bdi dir="auto">{error}</bdi></div>}
    </li>
  );
}

/**
 * The keys MAAI and the user's services run on, and the reminders to renew them before they expire: only names and
 * dates, never a key. Everything the admin portal's API keys card did, in the app's language; it reads its own list.
 */
export function KeysList({ open }: { open?: string }) {
  const { t } = useSettings();
  const k = t.bt.keys;
  const [list, setList] = useState<ApiKeyView[] | null>(null);
  /** Why the list could not be read; shown only while there is no list to show. */
  const [unread, setUnread] = useState('');
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    // A reading that fails keeps the last list: emptying it would hide the keys that are due and say there are none.
    api.adminKeys().then(
      (keys) => {
        setList(keys);
        setUnread('');
      },
      (e: Error) => setUnread(e.message),
    );
  }, []);
  useEffect(load, [load]);
  useOnRefresh(load);

  async function add(e: FormEvent) {
    e.preventDefault();
    try {
      setList(await api.adminAddKey(form));
      setForm(EMPTY);
      setAdding(false);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : t.bt.failed);
    }
  }

  const due = keysDue(list);
  return (
    <Group id="keys" title={k.title} hint={due > 0 ? k.due(due) : list ? k.count(list.length) : undefined} defaultOpen openNow={open === 'keys'}>
      <section className="card" aria-label={k.title}>
        <span className="sub">{k.about}</span>
        {due > 0 && <div className="banner" role="status"><strong>{k.due(due)}</strong> {k.dueNote}</div>}

        <div className="row wrap">
          <button className="btn primary" type="button" aria-expanded={adding} onClick={() => { setError(''); setAdding(!adding); }}>{adding ? k.close : k.add}</button>
        </div>
        {adding && (
          <form className="bt-form" onSubmit={add}>
            <div className="field">
              <label htmlFor="bt-key-name">{k.name}</label>
              <input id="bt-key-name" dir="auto" placeholder="my-server-key" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required maxLength={80} autoComplete="off" />
            </div>
            <div className="field">
              <label htmlFor="bt-key-service">{k.service}</label>
              <select id="bt-key-service" value={form.service} onChange={(e) => setForm({ ...form, service: e.target.value as KeyService })}>
                {KEY_SERVICES.map((service) => <option key={service} value={service}>{serviceName(service, k.other)}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="bt-key-expires">{k.expiresOn}</label>
              <input id="bt-key-expires" type="date" dir="ltr" value={form.expiresOn} onChange={(e) => setForm({ ...form, expiresOn: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="bt-key-env">{k.usedIn}</label>
              <input id="bt-key-env" dir="ltr" placeholder="ANTHROPIC_API_KEY" value={form.envVar} onChange={(e) => setForm({ ...form, envVar: e.target.value.toUpperCase() })} maxLength={60} autoComplete="off" autoCapitalize="characters" spellCheck={false} />
            </div>
            <div className="row wrap">
              <button className="btn primary" type="submit">{k.addReminder}</button>
              <span className="sub">{k.neverPaste}</span>
            </div>
            {error && <div className="error" role="alert"><bdi dir="auto">{error}</bdi></div>}
          </form>
        )}

        {list === null ? (
          unread ? <div className="error" role="alert"><bdi dir="auto">{unread}</bdi></div> : <div className="skeleton"><span /><span /></div>
        ) : list.length === 0 ? (
          <p className="sub">{k.empty}</p>
        ) : (
          <ul className="pp-list">{list.map((entry) => <KeyRow key={entry.id} entry={entry} onChange={setList} />)}</ul>
        )}
        <span className="sub">{k.footer}</span>
      </section>
    </Group>
  );
}
