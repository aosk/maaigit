import { useCallback, useEffect, useState } from 'react';
import type { BotOverview } from '../../../../shared/types';
import { api } from '../../../api';
import { Group } from '../../../components/Group';
import { dayTime } from '../../../format';
import { useSettings } from '../../../settings';
import { Ultron } from './Ultron';
import { botState, commandLevel, digitsOf, linkCode, pillOf } from './summary';

/** The section an error belongs to, so it shows beside the button that caused it. */
type Where = 'load' | 'status' | 'key' | 'order' | 'pin';

/** A sentence with its commands and file names set apart: every second part is one, shown as written. */
export function Coded({ parts }: { parts: string[] }) {
  return <>{parts.map((part, i) => (i % 2 ? <code key={i} className="bt-cmd" dir="auto">{part}</code> : part))}</>;
}

/**
 * The WhatsApp bot on the user's own device: whether it is checking in, linking WhatsApp to it, its key (shown once
 * when made), the number whose messages are orders, the PIN that approves cards from that number, and what MAAI
 * asked the bot to do. Everything the admin portal's Device bot card did, in the app's language.
 */
export function BotSetup({ open }: { open?: string }) {
  const { t, settings } = useSettings();
  const { bot: b, link: l, key: k, order: o, pin: p, log: g } = t.bt;
  const [data, setData] = useState<BotOverview | null>(null);
  /** The key just made: shown once. */
  const [key, setKey] = useState('');
  const [error, setError] = useState<{ at: Where; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  /** The order number as it is being typed; null while it shows the saved one. */
  const [orderPhone, setOrderPhone] = useState<string | null>(null);
  const [pin, setPin] = useState('');

  const load = useCallback((background = false) => {
    // A background refresh keeps an error the user has not read yet (from saving the PIN or the number).
    api.bot(background).then(
      (d) => {
        setData(d);
        setError((was) => (!background || was?.at === 'load' ? null : was));
      },
      (e: Error) => setError({ at: 'load', text: e.message }),
    );
  }, []);
  useEffect(() => {
    load();
    // Often, so a new linking code appears soon after WhatsApp makes it.
    const timer = setInterval(() => document.hidden || load(true), 10_000);
    return () => clearInterval(timer);
  }, [load]);

  // The new key is shown once, then hidden after 2 minutes: a page left open must not keep it on screen.
  useEffect(() => {
    if (!key) return;
    const timer = setTimeout(() => setKey(''), 2 * 60_000);
    return () => clearTimeout(timer);
  }, [key]);

  /** Runs an action and shows its result, or its error in the section it came from. */
  async function run(at: Where, work: () => Promise<BotOverview>): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      setData(await work());
      return true;
    } catch (e) {
      setError({ at, text: e instanceof Error ? e.message : t.bt.failed });
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (!data) return error ? <div className="error" role="alert"><bdi dir="auto">{error.text}</bdi></div> : <section className="card"><div className="skeleton"><span /><span /></div></section>;

  const s = data.status;
  const state = botState(s);
  /** Ultron's orders have their own section. */
  const asked = data.commands.filter((c) => c.kind !== 'ultron');
  const when = (iso?: string) => (iso ? dayTime(iso, settings.lang) : '—');
  const problem = (at: Where) => error?.at === at && <div className="error" role="alert"><bdi dir="auto">{error.text}</bdi></div>;

  async function makeKey() {
    if (!window.confirm(s.connected ? k.renewConfirm : k.makeConfirm)) return;
    await run('key', async () => {
      const made = await api.botKey();
      setKey(made.key);
      return made;
    });
  }
  async function disconnect() {
    if (!window.confirm(k.disconnectConfirm)) return;
    setKey('');
    await run('key', () => api.botDisconnect());
  }
  async function restart() {
    if (!window.confirm(b.restartConfirm)) return;
    await run('status', () => api.restartBot());
  }
  async function saveOrderPhone(phone: string) {
    if (phone && !window.confirm(o.confirm(digitsOf(phone)))) return;
    if (await run('order', () => api.setOrderPhone(phone))) setOrderPhone(null);
  }
  async function savePin(value: string) {
    if (!value && !window.confirm(p.removeConfirm)) return;
    if (await run('pin', () => api.setOrderPin(value))) setPin('');
  }

  return (
    <>
      {problem('load')}

      <Group id="bot-status" title={b.title} hint={b.state[state.word]} defaultOpen openNow={open === 'bot-status'}>
        <section className="card" aria-label={b.title}>
          <div className="between wrap">
            <strong>{b.status}</strong>
            <span className={`md-pill ${pillOf(state.level)}`}>{b.state[state.word]}</span>
          </div>
          <span className="sub">{b.about}</span>
          <dl className="bt-facts">
            {s.connected && <div><dt>{b.key}</dt><dd><bdi dir="ltr">{s.keyHint}…</bdi></dd></div>}
            {s.device && <div><dt>{b.device}</dt><dd><bdi dir="auto">{s.device}</bdi></dd></div>}
            <div><dt>{b.lastSeen}</dt><dd>{when(s.lastSeen)}</dd></div>
            <div><dt>{b.lastSync}</dt><dd>{when(s.lastSync)}</dd></div>
            <div><dt>{b.kept}</dt><dd>{s.messages}</dd></div>
            <div><dt>{b.waiting}</dt><dd>{s.waiting}</dd></div>
          </dl>
          {s.connected && (
            <div className="row wrap">
              <button className="btn secondary" type="button" disabled={busy} onClick={() => void restart()}>{b.restart}</button>
            </div>
          )}
          {problem('status')}
        </section>
      </Group>

      <Group id="bot-link" title={l.title} hint={s.link ? l.hintNeeded : l.hintFine} defaultOpen openNow={open === 'bot-link'}>
        <section className="card">
          {s.link ? (
            <div className="banner" role="status">
              <strong>{l.needed}</strong>
              {s.link.code ? (
                <>
                  <div className="bt-link-code" dir="ltr">{linkCode(s.link.code)}</div>
                  <div className="sub">{l.onPhone}<strong>{l.withNumber}</strong>{l.typeIt}</div>
                </>
              ) : (
                <div className="sub">{l.qr} <Coded parts={l.qrByCode} /></div>
              )}
            </div>
          ) : (
            <span className="sub">{l.fine}</span>
          )}
        </section>
      </Group>

      <Group id="bot-key" title={k.title} hint={s.connected ? k.has : k.none} defaultOpen={!s.connected} openNow={open === 'bot-key'}>
        <section className="card">
          <span className="sub">{k.address} <code className="bt-cmd" dir="ltr">{window.location.origin}/bot/v1</code></span>
          <span className="sub"><Coded parts={k.docs} /></span>
          {key && (
            <div className="banner" role="status">
              <strong>{k.once}</strong>
              <div className="bt-secret" dir="ltr">{key}</div>
              <button className="btn secondary" type="button" style={{ marginTop: 8 }} onClick={() => void navigator.clipboard?.writeText(key).catch(() => {})}>{k.copy}</button>
            </div>
          )}
          <div className="row wrap">
            <button className="btn primary" type="button" disabled={busy} onClick={() => void makeKey()}>{s.connected ? k.renew : k.make}</button>
            {s.connected && <button className="btn danger" type="button" disabled={busy} onClick={() => void disconnect()}>{k.disconnect}</button>}
          </div>
          {problem('key')}
        </section>
      </Group>

      <Group id="bot-order" title={o.title} hint={s.orderPhone ? `\u200E+${s.orderPhone}` : o.none} openNow={open === 'bot-order'}>
        <section className="card">
          {s.connected ? (
            <>
              <div className="field">
                <label htmlFor="bt-order-phone">{o.label}</label>
                <span className="sub">{o.about}</span>
                <input id="bt-order-phone" dir="ltr" inputMode="tel" placeholder="9665XXXXXXXX" value={orderPhone ?? s.orderPhone ?? ''} onChange={(e) => setOrderPhone(e.target.value)} disabled={busy} />
              </div>
              <div className="row wrap">
                <button className="btn primary" type="button" disabled={busy || orderPhone === null || !orderPhone.trim()} onClick={() => void saveOrderPhone(orderPhone ?? '')}>{o.save}</button>
                {s.orderPhone && <button className="btn secondary" type="button" disabled={busy} onClick={() => void saveOrderPhone('')}>{o.stop}</button>}
              </div>
              {s.orderPhone && <span className="sub">{o.from} <bdi dir="ltr">+{s.orderPhone}</bdi></span>}
            </>
          ) : (
            <span className="sub">{o.needKey}</span>
          )}
          {problem('order')}
        </section>
      </Group>

      <Group id="bot-pin" title={p.title} hint={s.connected && s.orderPhone ? (s.orderPin ? p.hintSet : p.hintNone) : undefined} openNow={open === 'bot-pin'}>
        <section className="card">
          {s.connected && s.orderPhone ? (
            <>
              <div className="field">
                <label htmlFor="bt-order-pin">{p.label}</label>
                <span className="sub"><Coded parts={p.how} /> {p.rules}</span>
                <input id="bt-order-pin" type="password" inputMode="numeric" autoComplete="off" placeholder={s.orderPin ? p.placeholderNew : p.placeholder} value={pin} maxLength={8} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} disabled={busy} />
              </div>
              <div className="row wrap">
                <button className="btn primary" type="button" disabled={busy || pin.length < 6} onClick={() => void savePin(pin)}>{s.orderPin ? p.change : p.set}</button>
                {s.orderPin && <button className="btn danger" type="button" disabled={busy} onClick={() => void savePin('')}>{p.remove}</button>}
              </div>
              <span className="sub">{s.orderPin ? p.isSet : p.notSet}</span>
              <span className="sub"><Coded parts={p.unlock} /></span>
              <div className="between wrap">
                <span className={`md-pill ${s.orderUnlockedUntil ? 'warn' : 'off'}`}>{s.orderUnlockedUntil ? p.unlockedUntil(when(s.orderUnlockedUntil)) : p.locked}</span>
                {s.orderUnlockedUntil && <button className="btn secondary" type="button" disabled={busy} onClick={() => void run('pin', () => api.lockOrders())}>{p.lockNow}</button>}
              </div>
            </>
          ) : (
            <span className="sub">{s.connected ? p.needOrder : o.needKey}</span>
          )}
          {problem('pin')}
        </section>
      </Group>

      {s.connected && <Ultron data={data} open={open} onData={setData} />}

      {asked.length > 0 && (
        <Group id="bot-log" title={g.title} hint={g.count(asked.length)} openNow={open === 'bot-log'}>
          <section className="card">
            <ul className="pp-list">
              {asked.map((c) => (
                <li key={c.id} className="pp-row bt-row">
                  <div className="between" style={{ alignItems: 'flex-start' }}>
                    <span className="wrap-anywhere">
                      {c.kind === 'reply' ? (
                        <>{c.automatic ? g.autoReplyTo : g.replyTo} {c.toName ? <bdi>{c.toName}</bdi> : <bdi dir="ltr">+{c.phone}</bdi>}</>
                      ) : (
                        <bdi dir="auto">{c.text}</bdi>
                      )}
                    </span>
                    <span className={`md-pill ${pillOf(commandLevel(c.status))}`}>{g.status[c.status]}</span>
                  </div>
                  <span className="sub">{when(c.createdAt)}</span>
                  {c.result && <span className="sub wrap-anywhere"><bdi dir="auto">{c.result}</bdi></span>}
                </li>
              ))}
            </ul>
          </section>
        </Group>
      )}
    </>
  );
}
