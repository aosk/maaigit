import { PlaceSettings } from '../components/PlaceSettings';
import type { ReactNode } from 'react';
import { useCallback, useEffect, useState } from 'react';
import type { Lang, ReplyMode, ReplyRules, StatusInfo } from '../../shared/types';
import type { TradingSummary } from '../../shared/trading';
import { api } from '../api';
import { latinDigits } from '../digits';
import { forgetFeeds } from '../inboxCache';
import { dayTime } from '../format';
import { useSettings, type Look, type ToggleId } from '../settings';
import type { LayoutChoice } from '../layout';
import { useOnRefresh } from '../refresh';
import { CalendarFeed } from '../components/CalendarFeed';
import { NotificationSettings } from '../components/NotificationSettings';
import { FaceId } from '../components/FaceId';
import { VoiceSettings } from '../components/VoiceSettings';
import { Back, Chevron } from '../components/Icons';
import { Group } from '../components/Group';
import { CourierSettings } from '../components/CourierSettings';
import { useOnRetap } from '../nav';
import { Home } from './settings/Home';
import { MonitorDoor } from './settings/MonitorDoor';
import { People } from './settings/People';
import { BotSetup } from './settings/bots/BotSetup';
import { KeysList } from './settings/bots/KeysList';
import { TradingBot } from './settings/bots/TradingBot';
import { Platforms, platformAt } from './settings/platforms/Platforms';
import { hrefOf, inAdmin, itemAt, readDoor } from './settings/doors';
import { noteRecent } from './settings/recent';

export function SettingsScreen() {
  const { t, settings, update, toggle, detected, width } = useSettings();
  const [status, setStatus] = useState<StatusInfo | null>(null);
  const [known, setKnown] = useState<number | null>(null);

  const loadStatus = useCallback(() => {
    api.profile().then((p) => setKnown(p.facts.length)).catch(() => {});
    return api.status().then(setStatus).catch(() => {});
  }, []);
  useOnRefresh(() => void loadStatus());
  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  // Which door of the control centre the address names (#/settings/people/teams-list); none is the home.
  const [at, setAt] = useState(() => readDoor(window.location.hash));
  useEffect(() => {
    const onHash = () => setAt(readDoor(window.location.hash));
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  // A door opens at its top (a section asked for by name scrolls to itself), and is remembered as opened lately.
  useEffect(() => {
    if (!at.open) window.scrollTo(0, 0);
    const item = at.door ? itemAt(at.door, at.open) ?? itemAt(at.door, '') : undefined;
    if (item) noteRecent(item.id);
  }, [at.door, at.open]);
  // The Settings tab tapped again: back to the control centre.
  useOnRetap('settings', () => {
    if (at.door) window.location.hash = '/settings';
  });

  const langs: { id: Lang; label: string }[] = [
    { id: 'en', label: 'English' },
    { id: 'ar', label: 'العربية' },
  ];
  const looks: Look[] = ['system', 'light', 'dark'];
  const layouts: LayoutChoice[] = ['auto', 'phone', 'tablet', 'desktop'];
  const toggles = Object.keys(t.toggles) as ToggleId[];

  if (!at.door) return <Home status={status} />;
  // A platform's own page, inside «منصاتي».
  const platform = at.door === 'platforms' ? platformAt(at.open) : '';
  // That, or a platform the user added (its page shows its own name).
  const inPlatform = at.door === 'platforms' && at.open !== '' && at.open !== 'add';

  return (
    <div className="screen cols">
      {inPlatform ? (
        <a className="cc-back top" href="#/settings/platforms"><Back size={20} /> {t.pf.title}</a>
      ) : (
        <a className="cc-back top" href="#/settings"><Back size={20} /> {t.cc.back}</a>
      )}
      {/* A platform the user added shows its own name on its page. */}
      {(platform || !inPlatform) && <h1 className="title">{platform ? t.pf[platform] : t.cc.doors[at.door]}</h1>}

      {at.door === 'platforms' && <Platforms open={at.open} siteConfigured={Boolean(status?.monitor)} />}

      {at.door === 'people' && <People open={at.open} />}

      {at.door === 'whatsapp' && (
        <>
      <Group id="whatsapp" title={t.groupWhatsApp} hint={t.groupWhatsAppHint} defaultOpen openNow={at.open === 'whatsapp'}>
        {status?.bot?.connected && <ReplyModeCard mode={status.bot.replyMode} wait={status.bot.replyWait} rules={status.bot.replyRules} onChanged={() => void loadStatus()} />}
      </Group>

      <Group id="courier" title={t.groupCourier} hint={t.groupCourierHint} openNow={at.open === 'courier'}>
        <CourierSettings />
      </Group>

      <BotSetup open={at.open} />
        </>
      )}

      {at.door === 'links' && (
        <>
      <Group id="connections" title={t.connections} hint={t.groupConnectionsHint} defaultOpen openNow={at.open === 'connections'}>
        <section className="card" aria-label={t.connections}>
          {status ? (
            <>
              <Conn state={status.aiConfigured ? (status.standIn?.active ? 'bad' : 'on') : 'off'} name="Claude AI">{status.aiConfigured ? t.aiConnected(status.model) : t.aiDemo}</Conn>
              {status.aiConfigured && <Conn state={status.standIn?.active ? 'on' : status.standIn?.configured ? 'on' : 'off'} name="Grok">{status.standIn?.active ? t.standInActive(status.standIn.why ?? '', status.standIn.model ?? '') : status.standIn?.configured ? t.standInReady : t.standInOff}</Conn>}
              <Conn state={status.mail?.configured ? 'on' : 'off'} name={t.gmail}>{status.mail?.configured ? t.gmailConnected(status.mail.from) : t.gmailOff}</Conn>
              <Conn state={status.calendar?.error ? 'bad' : status.calendar?.configured ? 'on' : 'off'} name={t.calendars}>
                {status.calendar?.configured ? (
                  <>
                    {status.calendar.sources?.map((c) => (
                      <span key={c.name} style={{ display: 'block' }}>
                        {c.error ? '✗' : '✓'} {t.calendarSource(c.name, c.events)}
                        {c.error && <span className="sub" style={{ display: 'block' }}>{t.calendarError(c.error)}</span>}
                      </span>
                    ))}
                    {status.calendar.merged ? <span className="sub" style={{ display: 'block' }}>{t.calendarMerged(status.calendar.merged)}</span> : null}
                  </>
                ) : (
                  t.calendarOff
                )}
                            {status.calendar?.write && (
                  <span style={{ display: 'block', marginTop: 4 }}>
                    {status.calendar.write.configured ? (status.calendar.write.error ? `✗ ${t.googleWriteError(status.calendar.write.error)}` : `✓ ${t.googleWriteOn(status.calendar.write.calendar ?? 'Google Calendar')}`) : <span className="sub">{t.googleWriteOff}</span>}
                  </span>
                )}
              </Conn>
              <Conn state={status.asana?.error ? 'bad' : status.asana?.configured ? 'on' : 'off'} name={t.asana}>
                {status.asana?.error
                  ? t.asanaError(status.asana.error)
                  : status.asana?.configured
                    ? t.asanaConnected(status.asana.open, status.asana.overdue)
                    : t.asanaOff}
              </Conn>
              {status.storage && (
                <Conn state={status.storage.persistent ? 'on' : 'bad'} name={t.storageName}>
                  {status.storage.persistent ? t.storageOk : t.storageLost}
                </Conn>
              )}
              <Conn state={status.bot?.stale ? 'bad' : status.bot?.connected ? 'on' : 'off'} name={t.botConn}>
                {status.bot?.connected ? (status.bot.stale ? t.botStale : t.botConnected(status.bot.device ?? '', status.bot.lastSync ? dayTime(status.bot.lastSync, settings.lang) : '')) : t.botOff}
              </Conn>
              {status.trading && <TradingConns s={status.trading} />}
              <Conn state={status.whatsapp?.configured ? 'on' : 'off'} name={t.whatsappConn}>
                {status.whatsapp?.configured ? t.whatsappConnected(status.whatsapp.number ?? '', status.whatsapp.keepDays) : t.whatsappOff}
              </Conn>
            </>
          ) : (
            <div className="skeleton"><span /><span /></div>
          )}
        </section>
      </Group>

      <KeysList open={at.open} />

      {status?.trading && <TradingBot s={status.trading} open={at.open} />}

      <Group id="calendar" title={t.groupCalendar} openNow={at.open === 'calendar'}>
        <CalendarFeed googleDirect={Boolean(status?.calendar?.write?.working)} />
      </Group>

      <Group id="place" title={t.place.group} hint={t.place.hint} openNow={at.open === 'place'}>
        <PlaceSettings where={status?.location} onChanged={loadStatus} />
      </Group>
        </>
      )}

      {at.door === 'alerts' && (
        <>
      <Group id="notifications" title={t.groupNotifications} defaultOpen openNow={at.open === 'notifications'}>
        <NotificationSettings />
      </Group>

      <Group id="security" title={t.groupSecurity} hint={t.groupSecurityHint} openNow={at.open === 'security'}>
        <FaceId />
      </Group>

          <Group id="session" title={t.cc.items.signOut} openNow={at.open === 'session'}>
      <section className="card">
          <div className="row wrap">
            {status?.auth && status.auth !== 'none' && (
              <>
                <button className="btn danger" onClick={() => { forgetFeeds(); void api.logout().finally(() => window.location.reload()); }}>{t.signOut}</button>
                <button className="btn ghost" onClick={() => { if (!window.confirm(t.signOutEverywhereConfirm)) return; forgetFeeds(); void api.logout(true).finally(() => window.location.reload()); }}>{t.signOutEverywhere}</button>
              </>
            )}
          </div>
        </section>
          </Group>
        </>
      )}

      {at.door === 'monitor' && <MonitorDoor open={at.open} />}

      {at.door === 'look' && (
        <>
      <Group id="look" title={t.groupLook} defaultOpen openNow={at.open === 'look'}>
        <section className="card">
          <div className="field">
            <span className="section-label" id="lang-label" style={{ padding: 0 }}>{t.language}</span>
            <div className="seg" role="radiogroup" aria-labelledby="lang-label">
              {langs.map((l) => (
                <button key={l.id} role="radio" aria-checked={settings.lang === l.id} onClick={() => update({ lang: l.id })}>{l.label}</button>
              ))}
            </div>
          </div>
          <div className="field">
            <span className="section-label" id="look-label" style={{ padding: 0 }}>{t.appearance}</span>
            <div className="seg" role="radiogroup" aria-labelledby="look-label">
              {looks.map((l) => (
                <button key={l} role="radio" aria-checked={settings.look === l} onClick={() => update({ look: l })}>{t.looks[l]}</button>
              ))}
            </div>
          </div>
          <div className="field">
            <span className="section-label" id="layout-label" style={{ padding: 0 }}>{t.layoutTitle}</span>
            <div className="seg wrap" role="radiogroup" aria-labelledby="layout-label">
              {layouts.map((l) => (
                <button key={l} role="radio" aria-checked={settings.layout === l} onClick={() => update({ layout: l })}>{t.layoutChoices[l]}</button>
              ))}
            </div>
            <span className="sub">{t.layoutNow(t.layoutNames[detected], width)}. {t.layoutHint}</span>
          </div>
        </section>
      </Group>

      <Group id="access" title={t.accessibility} hint={t.howYouUse} openNow={at.open === 'access'}>
        <section className="card flush">
          {toggles.map((id) => {
            const [label, hint] = t.toggles[id];
            return (
              <div key={id} className="toggle-row">
                <div>
                  <div>{label}</div>
                  <div className="sub">{hint}</div>
                </div>
                <button role="switch" className="switch" aria-checked={settings.toggles[id]} aria-label={label} onClick={() => toggle(id)}>
                  <span />
                </button>
              </div>
            );
          })}
        </section>
        <p className="sub">{t.followsDevice}</p>

      </Group>

      <Group id="voice" title={t.dictationTitle} openNow={at.open === 'voice'}>
        <VoiceSettings />
      </Group>

      <a className="card link-row" href="#/profile">
        <span>
          <strong>{t.profileTitle}</strong>
          <span className="sub" style={{ display: 'block' }}>{known === null ? t.profileRowHint : `${t.profileRow(known)} · ${t.profileRowHint}`}</span>
        </span>
        <Chevron size={20} />
      </a>
        </>
      )}
      {!inPlatform && inAdmin(at.door).length > 0 && (
        <section className="cc-old" aria-label={t.cc.mo.details}>
          <span className="sub">{t.cc.mo.details}</span>
          {inAdmin(at.door).map((item) => (
            <a key={item.id} className="card link-row" href={hrefOf(item)}>
              <span>{t.cc.items[item.id]}</span>
              <Chevron size={18} />
            </a>
          ))}
        </section>
      )}
    </div>
  );
}

/** How MAAI answers new WhatsApp messages by itself, chosen here. */
function ReplyModeCard({ mode, wait, rules, onChanged }: { mode: ReplyMode; wait: number; rules: ReplyRules; onChanged: () => void }) {
  const { t } = useSettings();
  const [current, setCurrent] = useState(mode);
  const [seconds, setSeconds] = useState(wait);
  const [error, setError] = useState('');
  const [mine, setMine] = useState(rules);
  const [number, setNumber] = useState('');
  const modes: ReplyMode[] = ['smart', 'fixed', 'off'];
  // Shown at once, saved behind it; a refusal puts the old rules back and says why.
  const change = (next: ReplyRules) => {
    const before = mine;
    setMine(next);
    setError('');
    api.setReplyRules(next).then((o) => { setMine(o.status.replyRules); onChanged(); }).catch((e: Error) => {
      setMine(before);
      setError(e.message);
    });
  };
  const addQuiet = () => {
    const digits = latinDigits(number).replace(/\D/g, '');
    if (digits.length < 8 || digits.length > 15) return setError(t.replyQuietBad);
    setNumber('');
    change({ ...mine, quiet: [...mine.quiet, digits] });
  };
  const pick = (next: ReplyMode) => {
    setCurrent(next);
    setError('');
    api.setReplyMode(next).then(onChanged).catch((e: Error) => {
      setCurrent(mode);
      setError(e.message);
    });
  };
  return (
    <section className="card" aria-labelledby="reply-mode-label">
      <span className="section-label" id="reply-mode-label" style={{ padding: 0 }}>{t.replyModeTitle}</span>
      <div className="seg" role="radiogroup" aria-labelledby="reply-mode-label">
        {modes.map((m) => (
          <button key={m} role="radio" aria-checked={current === m} onClick={() => pick(m)}>{t.replyModes[m]}</button>
        ))}
      </div>
      <p className="sub">{t.replyModeHint[current]}</p>
      {current !== 'off' && (
        <>
          <span className="section-label" id="reply-wait-label" style={{ padding: 0 }}>{t.replyWaitTitle}</span>
          <div className="seg" role="radiogroup" aria-labelledby="reply-wait-label">
            {[0, 30, 45, 60].map((s) => (
              <button
                key={s}
                role="radio"
                aria-checked={seconds === s}
                onClick={() => {
                  const before = seconds;
                  setSeconds(s);
                  setError('');
                  api.setReplyWait(s).then(onChanged).catch((e: Error) => {
                    setSeconds(before);
                    setError(e.message);
                  });
                }}
              >
                {s === 0 ? t.replyWaitNone : t.replyWaitSeconds(s)}
              </button>
            ))}
          </div>
          <p className="sub">{t.replyWaitHint}</p>
          {current === 'smart' && (
            <>
              <span className="section-label" style={{ padding: 0 }}>{t.replyRulesTitle}</span>
              <label className="row" style={{ gap: 8 }}>
                <input type="checkbox" checked={mine.knowContacts} onChange={(e) => change({ ...mine, knowContacts: e.target.checked })} />
                <span>{t.replyKnowContacts}<span className="sub" style={{ display: 'block' }}>{t.replyKnowContactsHint}</span></span>
              </label>
              <label className="row" style={{ gap: 8 }}>
                <input type="checkbox" checked={mine.shareBusy} disabled={!mine.knowContacts} onChange={(e) => change({ ...mine, shareBusy: e.target.checked })} />
                <span>{t.replyShareBusy}<span className="sub" style={{ display: 'block' }}>{t.replyShareBusyHint}</span></span>
              </label>
            </>
          )}
          <label className="row" style={{ gap: 8 }}>
            <input type="checkbox" checked={mine.answerNew} onChange={(e) => change({ ...mine, answerNew: e.target.checked })} />
            <span>{t.replyAnswerNew}<span className="sub" style={{ display: 'block' }}>{t.replyAnswerNewHint}</span></span>
          </label>
          <span className="section-label" id="booking-label" style={{ padding: 0 }}>{t.bookingTitle}</span>
          <div role="radiogroup" aria-labelledby="booking-label">
            {(['ask', 'hours', 'any'] as const).map((m) => (
              <label key={m} className="row" style={{ gap: 8 }}>
                <input type="radio" name="booking" checked={mine.booking === m} onChange={() => change({ ...mine, booking: m })} />
                <span>{t.bookingModes[m]}<span className="sub" style={{ display: 'block' }}>{t.bookingHints[m]}</span></span>
              </label>
            ))}
          </div>
          <span className="section-label" id="reply-quiet-label" style={{ padding: 0 }}>{t.replyQuietTitle}</span>
          <p className="sub">{t.replyQuietHint}</p>
          <ul className="tm-list" aria-labelledby="reply-quiet-label">
            {mine.quiet.map((n) => (
              <li key={n} className="between">
                <bdi dir="ltr">+{n}</bdi>
                <button className="btn ghost" type="button" aria-label={t.replyQuietRemove(`+${n}`)} onClick={() => change({ ...mine, quiet: mine.quiet.filter((x) => x !== n) })}>✕</button>
              </li>
            ))}
          </ul>
          <form className="row" onSubmit={(e) => { e.preventDefault(); addQuiet(); }}>
            <input className="grow" inputMode="tel" dir="ltr" value={number} placeholder={t.replyQuietPlaceholder} aria-labelledby="reply-quiet-label" onChange={(e) => setNumber(e.target.value)} />
            <button className="btn secondary" type="submit">{t.replyQuietAdd}</button>
          </form>
        </>
      )}
      {error && <div className="error" role="alert">{error}</div>}
    </section>
  );
}

/** StockSmart and its SNB desktop bot: whether the desk runs, on what prices, and what (if anything) needs connecting. */
function TradingConns({ s }: { s: TradingSummary }) {
  const { t, settings } = useSettings();
  const stalePrices = s.marketOpen && !s.quotesFresh;
  const bot = s.bot;
  const live = s.mode === 'live';
  const seen = bot.lastSeen ? dayTime(bot.lastSeen, settings.lang) : '';
  return (
    <>
      <Conn state={s.halted || stalePrices ? 'bad' : 'on'} name={t.ssConn}>
        {s.halted ? t.ssConnHalted(s.haltReason ?? '') : `${t.ssConnState(live, s.marketOpen)} · ${stalePrices ? t.ssConnStale : t.ssConnPrices[s.quotesSource ?? 'none']} · ${t.ssConnAgents(!s.agentsCanDecide ? 'none' : s.decider)}. `}
        {!s.halted && t.ssConnKeys} <a href="#/stocks">{t.ss.open}</a>
      </Conn>
      <Conn state={!bot.connected ? (live ? 'bad' : 'off') : bot.stale || !bot.brokerSession ? 'bad' : 'on'} name={t.snbConn}>
        {!bot.connected ? t.snbOff : bot.stale ? t.snbStale : !bot.brokerSession ? t.snbLoggedOut : bot.practice ? t.snbPractice : t.snbOn(seen)}
      </Conn>
    </>
  );
}

/** One line in the Connections card: a dot (green working, red failing, grey off), the service, and its status. */
function Conn({ state, name, children }: { state: 'on' | 'off' | 'bad'; name: string; children: ReactNode }) {
  return (
    <div className="conn">
      <span className={`conn-dot ${state}`} aria-hidden="true" />
      <span><strong>{name}: </strong>{children}</span>
    </div>
  );
}
