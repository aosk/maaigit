import { openQuickAdd } from '../../quickAdd';
import { useState, type FormEvent } from 'react';
import type { FeedItem, InboxMessage, Proposal } from '../../../shared/types';
import { api } from '../../api';
import { dayHeading, time } from '../../format';
import { askAssistant } from '../../nav';
import { useSettings } from '../../settings';
import { useAction } from '../../useAction';
import { Back, Bell, Chat, Check, Trash } from '../../components/Icons';
import { Exchange } from '../../components/SentMessages';
import { WhatsAppCard } from '../../components/WhatsAppCard';
import { stripBidi } from '../../links';
import { initials, senderPhone, sourceLink } from './feed';
import { Phone } from './Phone';

/** A number that is not in the contacts: saved from here, under the name they go by unless the user changes it. */
function SaveNumber({ message }: { message: InboxMessage }) {
  const { t } = useSettings();
  const [name, setName] = useState(() => (/\p{L}/u.test(message.from) ? stripBidi(message.from) : ''));
  const [done, setDone] = useState('');
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const saved = await api.saveContact(message.id, name);
      setDone(t.saveNumberDone(saved.name, saved.onPhone));
    });
  };
  if (done) return <div className="card soft" role="status">✓ {done}</div>;
  return (
    <form className="card soft" onSubmit={submit}>
      <div className="field">
        <label htmlFor="save-number-name">{t.saveNumberTitle}</label>
        <div className="row">
          <input id="save-number-name" className="grow" style={{ minWidth: 0 }} dir="auto" maxLength={60} value={name} placeholder={t.saveNumberName} onChange={(e) => setName(e.target.value)} />
          <button className="btn primary" type="submit" disabled={busy || !name.trim()}>{t.saveNumber}</button>
        </div>
      </div>
      {error && <div className="error" role="alert">{error}</div>}
    </form>
  );
}

/** One message opened: all of it, maai's read, and what can be done with it. */
export function Detail({ item, clash, unread, onBack, onReply, onRead, onLabel, onDelete }: { item: FeedItem; clash: boolean; unread: boolean; onBack: () => void; onReply: (m: InboxMessage) => void; onRead: (read: boolean) => void; onLabel: (v: 'yes' | 'no' | null) => Promise<void>; onDelete?: () => void }) {
  const { t, settings } = useSettings();
  const lang = settings.lang;
  const { busy, error, run } = useAction();
  const link = sourceLink(item);
  const phone = senderPhone(item);
  const email = item.channel === 'email';
  const what = item.subject || item.text;
  // An approved or cancelled card stays in view after the list is refreshed, unless a newer one came.
  const [settled, setSettled] = useState<Proposal>();
  const card = settled && (!item.card || item.card.id === settled.id) ? settled : item.card;
  const decide = (choice: string) =>
    askAssistant(item.uid !== undefined ? t.decidePrompt(item.uid, item.from, item.subject ?? '', choice) : t.msgDecidePrompt(item.from, choice));
  const reply = item.message
    ? () => onReply(item.message!)
    : item.uid !== undefined
      ? () => askAssistant(t.replyPrompt(item.uid!, item.from, item.subject ?? ''))
      : null;

  return (
    <article className="detail" aria-label={stripBidi(item.from)}>
      <button className="btn ghost detail-back" onClick={onBack} style={{ paddingInline: 0, alignSelf: 'flex-start' }}>
        <span style={{ display: 'inline-flex', transform: lang === 'ar' ? 'scaleX(-1)' : undefined }}><Back size={20} /></span>{t.inboxTitle}
      </button>
      <header className="detail-head">
        <span className="avatar" aria-hidden="true">{initials(item.from)}</span>
        <div style={{ minWidth: 0 }}>
          <h2 className="h2"><bdi>{stripBidi(item.from)}</bdi></h2>
          {phone && <div className="sub" aria-label={t.senderNumber}><Phone phone={phone} /></div>}
          {phone && !email && <button type="button" className="link-btn add-person" onClick={() => openQuickAdd({ name: item.unsaved ? '' : stripBidi(item.from), phone })}>+ {t.cc.inboxAdd}</button>}
          {clash && phone && <div className="error" role="alert">{t.sameNameOtherNumber}</div>}
          <div className="sub">
            {email ? t.tagEmail : t.tagWhatsApp}{item.address ? <> · <span dir="ltr">{item.address}</span></> : null} · {t.receivedOn(`${dayHeading(item.at, lang)} ${time(item.at, lang)}`)}
          </div>
        </div>
      </header>
      {item.unsaved && item.message && <SaveNumber key={item.key} message={item.message} />}
      {item.subject && <h3 className="detail-subject" dir="auto"><bdi>{stripBidi(item.subject)}</bdi></h3>}
      <div className="row wrap" style={{ gap: 6 }}>
        {item.needsReply !== 'no' && <span className={`tag${item.needsReply === 'maybe' ? ' maybe' : ' reply'}`}>{item.needsReply === 'maybe' ? t.maybeReplyTag : t.needsReplyTag}{item.labelled ? ` · ${t.classifiedByYou}` : ''}</span>}
        {item.urgentSaid && <span className="tag urgent">{t.saidUrgent}</span>}
        {item.priority === 'high' && <span className="tag">{t.maaiPriority}</span>}
      </div>

      {item.exchange?.some((line) => line.who === 'sent') ? <Exchange lines={item.exchange} /> : <div className="mail-body detail-body" dir="auto">{item.body || t.noText}</div>}

      {card?.kind === 'whatsapp' && <WhatsAppCard key={card.id} proposal={card} onChange={setSettled} />}

      {(item.intake || item.suggestion) && (
        <div className="card soft">
          {item.intake && <div className="sub" dir="auto"><strong>{t.maaiFoundOut}</strong> {item.intake}</div>}
          {item.suggestion && <div className="sub" dir="auto"><strong>{t.maaiSuggests}</strong> {item.suggestion}</div>}
          {item.options && (
            <div className="row wrap">
              {item.options.map((o, i) => (
                <button key={o} className={`btn ${i === 0 ? 'primary' : 'secondary'}`} onClick={() => decide(o)}>{i === 0 ? `✓ ${o}` : o}</button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="detail-actions">
        {reply && <button className="btn primary" onClick={reply}><Chat size={18} />{t.prepareReply}</button>}
        {link && <a className="btn secondary" href={link.href} target="_blank" rel="noreferrer" style={{ textDecoration: 'none' }}>{t[link.label]}</a>}
        <button className="btn secondary" onClick={() => askAssistant(t.taskFromMessage(item.from, what))}><Check size={18} />{t.addTask}</button>
        <button className="btn secondary" onClick={() => askAssistant(t.reminderFromMessage(item.from, what))}><Bell size={18} />{t.addReminder}</button>
      </div>

      <div className="detail-meta">
        <div className="between wrap">
          <span className="sub">{t.classifyLabel}</span>
          <div className="seg mini-seg" role="radiogroup" aria-label={t.classifyLabel}>
            <button role="radio" aria-checked={item.needsReply === 'yes'} disabled={busy} onClick={() => void run(() => onLabel('yes'))}>{t.classifyYes}</button>
            <button role="radio" aria-checked={item.needsReply === 'no'} disabled={busy} onClick={() => void run(() => onLabel('no'))}>{t.classifyNo}</button>
          </div>
        </div>
        {item.labelled && <button className="link-btn" disabled={busy} onClick={() => void run(() => onLabel(null))}>{t.classifyReset}</button>}
        {error && <div className="error" role="alert">{error}</div>}
        <div className="between wrap">
          <button className="btn ghost" style={{ paddingInline: 0 }} onClick={() => onRead(unread)}>{unread ? t.markRead : t.markUnread}</button>
          {onDelete && <button className="btn ghost danger-text" style={{ paddingInline: 0 }} onClick={onDelete}><Trash size={18} />{t.delete}</button>}
          <span className="sub">{t.readHereOnly}</span>
        </div>
      </div>
    </article>
  );
}
