import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useBackCloses } from '../back';
import type { FeedItem, InboxFeed, InboxMessage, StatusInfo } from '../../shared/types';
import { api } from '../api';
import { cachedFeed, keepFeed, whenConfirmed, whenForgotten } from '../inboxCache';
import { isUnread, markSeen, seenChanged } from '../inboxSeen';
import { ago, dayTime } from '../format';
import { useOnRetap } from '../nav';
import { useSettings } from '../settings';
import { useOnRefresh } from '../refresh';
import { Bell, Chevron, Refresh, Search } from '../components/Icons';
import { CountBadge } from '../components/CountBadge';
import { SentMessages } from '../components/SentMessages';
import { stripBidi } from '../links';
import { ATTENTION_MAX, RELOAD_MS, UNDO_MS, attentionOrder, clashingNames, dayKey, dayLabel, type SourceFilter, type StatusFilter } from './inbox/feed';
import { Detail } from './inbox/Detail';
import { FeedRow } from './inbox/FeedRow';
import { Messages } from './inbox/Messages';
import { Reply } from './inbox/Reply';

/** Every message in one list: what needs attention on top, then search, filters, and the messages by day; a message opens beside the list on a computer. */
export function Inbox() {
  const { t, settings } = useSettings();
  const lang = settings.lang;
  const [status, setStatus] = useState<StatusInfo | null>(null);
  // The last Inbox shows at once; the fresh one replaces it when it arrives.
  const [feed, setFeed] = useState<InboxFeed | null>(() => cachedFeed(lang));
  // The saved copy appears only once the server has confirmed the session, and goes when it is wiped (lock, idle).
  useEffect(() => {
    const off = [whenConfirmed(() => setFeed((f) => f ?? cachedFeed(lang))), whenForgotten(() => setFeed(null))];
    setFeed((f) => f ?? cachedFeed(lang));
    return () => off.forEach((f) => f());
  }, [lang]);
  const feedRef = useRef(feed);
  useEffect(() => {
    feedRef.current = feed;
  }, [feed]);
  // Only the newest request may change the screen (a slow older one must not overwrite a newer answer).
  const latest = useRef(0);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // When Gmail could not be read, its last emails stay on screen, from this time.
  const [emailAsOf, setEmailAsOf] = useState<string | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [replying, setReplying] = useState<InboxMessage | null>(null);
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [sentOpen, setSentOpen] = useState(false);
  // Opened from a tile on «يومك» (email or WhatsApp): start on that source.
  const [source, setSource] = useState<SourceFilter>(() => {
    try {
      const view = sessionStorage.getItem('maai.inboxView');
      sessionStorage.removeItem('maai.inboxView');
      return view === 'email' || view === 'whatsapp' ? view : 'all';
    } catch {
      return 'all';
    }
  });
  const [showSummary, setShowSummary] = useState(false);
  // An email the user deleted: hidden at once, sent to Gmail's Trash after a few seconds unless they undo.
  const [deleting, setDeleting] = useState<{ item: FeedItem; timer: ReturnType<typeof setTimeout> } | null>(null);
  const [gone, setGone] = useState<Set<string>>(() => new Set());
  const [deleteError, setDeleteError] = useState(false);
  // Closing a message shows the list where it was, not at its top.
  const listY = useRef(0);
  useLayoutEffect(() => {
    if (!openKey && listY.current) window.scrollTo(0, listY.current);
  }, [openKey]);
  // The phone's Back closes what is open, the innermost first, instead of leaving «رسائلك».
  useBackCloses(Boolean(openKey), () => setOpenKey(null));
  useBackCloses(sentOpen, () => setSentOpen(false));
  useBackCloses(adding, () => setAdding(false));
  useBackCloses(Boolean(replying), () => setReplying(null));
  // Tapping «رسائلك» while a message is open goes back to the list.
  useOnRetap('inbox', () => {
    setOpenKey(null);
    setReplying(null);
    setAdding(false);
    setSentOpen(false);
  });
  const [now, setNow] = useState(() => Date.now());
  // Read and unread live on this device; this makes the list show a change at once.
  const [, setReadTick] = useState(0);

  // `background` marks the automatic refreshes: they must not count as the user being here (else the Face ID
  // lock would never close the app while the Inbox is open).
  const load = useCallback(
    (refresh: boolean, background = false) => {
      const mine = ++latest.current;
      setBusy(true);
      api
        .inboxFeed(lang, refresh, background)
        .then((fresh) => {
          if (mine !== latest.current) return;
          const prev = feedRef.current;
          const keptMail = fresh.sources.email === 'failed' && prev ? prev.items.filter((i) => i.source === 'gmail') : [];
          const shown = keptMail.length ? { ...fresh, items: [...fresh.items, ...keptMail].sort((a, b) => b.at.localeCompare(a.at)) } : fresh;
          setEmailAsOf((asOf) => (keptMail.length ? (asOf ?? prev!.fetchedAt) : null));
          setFeed(shown);
          setFailed(false);
          if (!keptMail.length) keepFeed(lang, fresh);
        })
        .catch(() => mine === latest.current && setFailed(true))
        .finally(() => {
          if (mine !== latest.current) return;
          setBusy(false);
          setNow(Date.now());
        });
    },
    [lang],
  );
  useEffect(() => {
    load(false);
    const timer = setInterval(() => document.hidden || load(false, true), RELOAD_MS);
    const clock = setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      clearInterval(timer);
      clearInterval(clock);
    };
  }, [load]);
  useOnRefresh(() => load(false));
  useEffect(() => {
    api.status().then(setStatus).catch(() => {});
  }, []);

  const gmail = Boolean(status?.mail?.configured);
  const whatsapp = Boolean(status?.whatsapp?.configured);
  if (replying) return <Reply message={replying} ready={feed?.items.find((i) => i.message?.id === replying.id)?.readyDraft} clash={clashingNames(feed?.items ?? []).has(stripBidi(replying.from).trim().toLowerCase())} gmail={gmail} whatsapp={whatsapp} device={Boolean(feed?.bot.connected)} onBack={() => setReplying(null)} onChanged={() => load(false)} />;
  if (sentOpen) return <SentMessages onBack={() => setSentOpen(false)} />;
  if (adding) return <Messages onBack={() => { setAdding(false); load(false); }} gmail={gmail} whatsapp={whatsapp} device={Boolean(feed?.bot.connected)} />;

  const items = (feed?.items ?? []).filter((i) => !gone.has(i.key) && i.key !== deleting?.item.key);
  const has = { email: items.some((i) => i.channel === 'email') || feed?.sources.email === 'ok', whatsapp: items.some((i) => i.channel === 'whatsapp') || feed?.sources.whatsapp === 'ok' };
  const nothingConnected = feed !== null && feed.sources.email === 'off' && feed.sources.whatsapp === 'off' && items.length === 0;
  const q = query.trim().toLowerCase();
  // The source choice only counts when there is more than one source to choose from.
  const activeSource = has.email && has.whatsapp ? source : 'all';
  const filtering = q !== '' || filter !== 'all' || activeSource !== 'all';
  const shown = items.filter(
    (i) =>
      (activeSource === 'all' || i.channel === activeSource) &&
      (filter === 'all' || (filter === 'reply' ? i.needsReply !== 'no' : isUnread(i))) &&
      (!q || [i.from, i.subject, i.text, i.body].some((x) => x?.toLowerCase().includes(q))),
  );
  const attention = items.filter((i) => i.needsReply !== 'no').sort(attentionOrder);
  const clashes = clashingNames(items);
  const opened = items.find((i) => i.key === openKey) ?? null;

  function open(item: FeedItem) {
    setOpenKey(item.key);
    markSeen(item, true);
    setReadTick((x) => x + 1);
    if (document.documentElement.dataset.layout !== 'desktop') {
      listY.current = window.scrollY;
      window.scrollTo(0, 0);
    }
  }

  function setRead(item: FeedItem, read: boolean) {
    markSeen(item, read);
    setReadTick((x) => x + 1);
  }

  /** Sends the email waiting to be deleted to Gmail's Trash now. */
  function trashNow(item: FeedItem) {
    setDeleting((d) => (d?.item.key === item.key ? null : d));
    if (item.uid === undefined) return;
    setGone((g) => new Set(g).add(item.key));
    api
      .trashMail(item.uid)
      .then(() => {
        seenChanged();
        load(false);
      })
      .catch(() => {
        setGone((g) => {
          const next = new Set(g);
          next.delete(item.key);
          return next;
        });
        setDeleteError(true);
      });
  }

  function remove(item: FeedItem) {
    if (item.uid === undefined) return;
    // Only one waits at a time: the one before goes now.
    if (deleting) {
      clearTimeout(deleting.timer);
      trashNow(deleting.item);
    }
    setDeleteError(false);
    if (openKey === item.key) setOpenKey(null);
    setDeleting({ item, timer: setTimeout(() => trashNow(item), UNDO_MS) });
  }

  function undoRemove() {
    if (deleting) clearTimeout(deleting.timer);
    setDeleting(null);
  }

  async function label(item: FeedItem, needsReply: 'yes' | 'no' | null) {
    await api.labelFeedItem(item.key, needsReply);
    load(false);
  }

  const groups: { key: string; label: string; items: FeedItem[] }[] = [];
  for (const item of shown) {
    const key = dayKey(item.at);
    const last = groups[groups.length - 1];
    if (last?.key === key) last.items.push(item);
    else groups.push({ key, label: dayLabel(item.at, new Date(now), t, lang), items: [item] });
  }

  const sourcesIn = [has.email && t.sources.email, has.whatsapp && t.sources.whatsapp].filter(Boolean).join(lang === 'ar' ? ' و' : ' and ');

  return (
    <div className={`screen inbox${opened ? ' has-detail' : ''}`}>
      <div className="inbox-list">
        <div className="inbox-head">
          <div>
            <h1 className="title">{t.inboxTitle}</h1>
            <div className="sub" aria-live="polite">{busy ? t.refreshingMessages : feed ? t.updatedAgo(ago(feed.fetchedAt, lang, now)) : ''}</div>
          </div>
          <button className="icon-btn refresh-btn" onClick={() => load(true)} disabled={busy} aria-label={t.refreshMessages} aria-busy={busy}>
            <span className={busy ? 'spinning' : undefined} style={{ display: 'inline-flex' }}><Refresh size={22} /></span>
          </button>
        </div>

        {failed && feed && <div className="banner" role="status">{t.refreshFailed(dayTime(feed.fetchedAt, lang))}</div>}
        {failed && !feed && (
          <div className="error row between" role="alert">
            <span>{t.loadFailed}</span>
            <button className="btn secondary" onClick={() => load(true)}>{t.tryAgain}</button>
          </div>
        )}
        {emailAsOf && <div className="banner" role="status">{t.sourceFailed(t.sources.email, dayTime(emailAsOf, lang))}</div>}
        {feed?.sources.whatsapp === 'stale' && <div className="banner" role="status">{t.whatsappStale}</div>}
        {feed?.bot.link && <div className="banner" role="status">{t.whatsappNeedsLink}</div>}

        {nothingConnected ? (
          <section className="card inbox-empty">
            <p>{t.notConnected}</p>
            <a className="btn primary" href="#/settings" style={{ alignSelf: 'flex-start', textDecoration: 'none' }}>{t.openConnections}</a>
          </section>
        ) : (
          <>
            <div className="search">
              <Search size={20} />
              <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t.searchMessages} aria-label={t.searchMessages} dir="auto" />
            </div>
            <div className="inbox-filters">
              <div className="seg" role="radiogroup" aria-label={t.filterLabel}>
                {(['all', 'reply', 'unread'] as const).map((f) => (
                  <button key={f} role="radio" aria-checked={filter === f} onClick={() => setFilter(f)}>{t.filters[f]}</button>
                ))}
              </div>
              {has.whatsapp && <button type="button" className="btn ghost" onClick={() => setSentOpen(true)}>{t.sent.open}</button>}
              {has.email && has.whatsapp && (
                <select className="source-select" value={source} onChange={(e) => setSource(e.target.value as SourceFilter)} aria-label={t.sourceLabel}>
                  {(['all', 'email', 'whatsapp'] as const).map((s) => <option key={s} value={s}>{t.sources[s]}</option>)}
                </select>
              )}
            </div>
            {filtering && feed && (
              <div className="sub" role="status">
                {t.resultsCount(shown.length)}
                {q && <> · {t.searchScope(feed.window.emailDays, feed.window.whatsappDays)}</>}
              </div>
            )}

            {feed && !filtering && (
              <details className="attention" open>
                <summary>
                  <span className="row" style={{ gap: 8 }}><Bell size={20} />{t.needsAttention}</span>
                  {attention.length > 0 && <CountBadge kind="chat" n={attention.length} />}
                </summary>
                {attention.length > 0 ? (
                  <ul className="attention-list">
                    {attention.slice(0, ATTENTION_MAX).map((i) => (
                      <li key={i.key}>
                        <button type="button" onClick={() => open(i)}>
                          <span style={{ flex: 1, minWidth: 0 }}>
                            <strong><bdi>{stripBidi(i.from)}</bdi>:</strong> <bdi>{i.text}</bdi>
                            <span className="attention-tags">
                              {i.needsReply === 'maybe' && <span className="tag maybe">{t.maybeReplyTag}</span>}
                              {i.urgentSaid && <span className="tag urgent">{t.saidUrgent}</span>}
                              {i.priority === 'high' && <span className="tag">{t.maaiPriority}</span>}
                            </span>
                          </span>
                          <Chevron size={18} />
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="sub">{feed.analysis === 'failed' ? t.attentionFailed : feed.analysis === 'off' ? t.attentionOff : failed ? t.attentionFailed : t.attentionNone}</p>
                )}
                {attention.length > 0 && feed.analysis === 'failed' && <p className="sub">{t.attentionFailed}</p>}
                <button type="button" className="link-btn" onClick={() => setShowSummary((v) => !v)} aria-expanded={showSummary}>{showSummary ? t.hideSummary : t.fullSummary}</button>
                {showSummary && (
                  <div className="full-summary">
                    <p dir="auto">{feed.summary}</p>
                    {sourcesIn && <p className="sub">{t.summaryCovers(sourcesIn, feed.window.emailDays, feed.window.whatsappDays)}</p>}
                    {attention.length > ATTENTION_MAX && (
                      <ul className="attention-list">
                        {attention.slice(ATTENTION_MAX).map((i) => (
                          <li key={i.key}><button type="button" onClick={() => open(i)}><span style={{ flex: 1, minWidth: 0 }}><strong><bdi>{stripBidi(i.from)}</bdi>:</strong> <bdi>{i.text}</bdi></span><Chevron size={18} /></button></li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </details>
            )}

            {!feed && busy && <div className="skeleton" aria-label={t.loading}><span /><span /><span /></div>}
            {feed && items.length === 0 && <p className="sub inbox-none">{t.emptyConnected}</p>}
            {feed && items.length > 0 && shown.length === 0 && (
              <div className="inbox-none">
                <p className="sub">{t.noResults}</p>
                <button className="btn secondary" onClick={() => { setQuery(''); setFilter('all'); setSource('all'); }}>{t.clearFilters}</button>
              </div>
            )}

            {deleting && (
              <div className="undo-bar" role="status">
                <span>✓ {t.emailDeleted}</span>
                <button className="link-btn" onClick={undoRemove}>{t.undo}</button>
              </div>
            )}
            {deleteError && <div className="error" role="alert">{t.emailDeleteFailed}</div>}

            {groups.map((g) => (
              <section key={g.key} aria-label={g.label}>
                <h2 className="day-head">{g.label}</h2>
                <ul className="inbox-rows">
                  {g.items.map((item) => (
                    <li key={item.key}>
                      <FeedRow item={item} selected={item.key === openKey} clash={clashes.has(stripBidi(item.from).trim().toLowerCase())} onOpen={() => open(item)} onDelete={item.uid !== undefined && item.channel === 'email' ? () => remove(item) : undefined} />
                    </li>
                  ))}
                </ul>
              </section>
            ))}

            <button className="btn ghost" onClick={() => setAdding(true)} style={{ alignSelf: 'center' }}>{t.addByHand}</button>
          </>
        )}
      </div>

      <div className="inbox-detail">
        {opened ? (
          <Detail
            key={opened.key}
            item={opened}
            clash={clashes.has(stripBidi(opened.from).trim().toLowerCase())}
            unread={isUnread(opened)}
            onBack={() => setOpenKey(null)}
            onReply={setReplying}
            onRead={(read) => setRead(opened, read)}
            onLabel={(v) => label(opened, v)}
            onDelete={opened.uid !== undefined && opened.channel === 'email' ? () => remove(opened) : undefined}
          />
        ) : (
          <p className="sub inbox-pick">{t.pickMessage}</p>
        )}
      </div>
    </div>
  );
}
