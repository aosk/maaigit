import { useEffect, useState } from 'react';
import type { InboxMessage, Tone } from '../../../shared/types';
import { api } from '../../api';
import { time } from '../../format';
import { useSettings } from '../../settings';
import { useAction } from '../../useAction';
import { Back, Chat, Send } from '../../components/Icons';
import { mailtoLink } from '../../components/EmailCard';
import { stripBidi } from '../../links';
import { Phone } from './Phone';

const TONES: Tone[] = ['short', 'friendly', 'formal', 'arabic'];

export function Reply({ message, ready, gmail, whatsapp, device, clash, onBack, onChanged }: { message: InboxMessage; /** A reply MAAI already wrote for this message: shown at once, no waiting. */ ready?: string; clash?: boolean; gmail: boolean; whatsapp: boolean; device: boolean; onBack: () => void; onChanged: () => void }) {
  const { t, settings } = useSettings();
  const lang = settings.lang;
  const [tone, setTone] = useState<Tone>(lang === 'ar' ? 'arabic' : 'friendly');
  const [draft, setDraft] = useState('');
  const [summary, setSummary] = useState('');
  const [copied, setCopied] = useState(false);
  const drafting = useAction();
  const emailing = useAction();
  const texting = useAction();
  const [textSent, setTextSent] = useState(false);
  const [emailSent, setEmailSent] = useState(false);
  const busy = drafting.busy;
  const error = drafting.error || emailing.error || texting.error;
  // WhatsApp only lets MAAI answer within 24 hours of their last message; the server checks it too.
  const byDevice = device && message.via === 'bot' && message.channel === 'whatsapp' && !message.group && Boolean(message.phone);
  const canSend = byDevice || (whatsapp && message.via === 'twilio' && Date.now() - Date.parse(message.receivedAt) < 24 * 3_600_000);
  const sendIt = () =>
    texting.run(async () => {
      await api.sendWhatsApp(message.id, draft);
      setTextSent(true);
      onChanged();
    });

  const makeDraft = (chosen: Tone) =>
    drafting.run(async () => {
      const res = await api.draft(message.id, chosen, lang);
      setDraft(res.draft);
      setSummary(res.summary);
    });

  // On open: the reply MAAI already wrote, if there is one (no waiting); otherwise one is drafted. Picking a tone redrafts.
  useEffect(() => {
    if (ready) setDraft(ready);
    else void makeDraft(tone);
  }, [message.id]);

  function pickTone(next: Tone) {
    setTone(next);
    void makeDraft(next);
  }

  const waLink = `https://wa.me/${message.phone ?? ''}?text=${encodeURIComponent(draft)}`;
  const replySubject = `Re: ${message.text.slice(0, 60)}`;
  const emailIt = () =>
    emailing.run(async () => {
      if (!message.email) return;
      await api.emailReply(message.id, { to: message.email, subject: replySubject, body: draft });
      setEmailSent(true);
      onChanged();
    });

  async function sent() {
    try {
      await api.replied(message.id);
      onChanged();
    } catch {
      // Marking it as answered is a convenience: the message itself was handled elsewhere.
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(draft);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      drafting.setError(t.errorGeneric);
    }
  }

  return (
    <div className="screen">
      <div className="between">
        <button className="btn ghost" onClick={onBack} style={{ paddingInline: 0 }}>
          <span style={{ display: 'inline-flex', transform: lang === 'ar' ? 'scaleX(-1)' : undefined }}><Back size={20} /></span>{t.inboxTitle}
        </button>
        <h1 className="wrap-anywhere" style={{ fontWeight: 600, fontSize: 'inherit', margin: 0 }}>{t.replyTo(stripBidi(message.from))}</h1>
        <div style={{ width: 60 }} />
      </div>

      <section className="card">
        <div className="eyebrow row"><Chat size={16} />{t.sharedFrom(message.channel === 'whatsapp' ? 'WhatsApp' : message.channel, time(message.receivedAt, lang))}</div>
        {/* The number itself, always: a name alone is whatever the sender chose to call themselves. */}
        {message.channel === 'whatsapp' && message.phone && <div className="sub" aria-label={t.senderNumber}><Phone phone={`+${message.phone.replace(/\D/g, '')}`} /></div>}
        {clash && <div className="error" role="alert">{t.sameNameOtherNumber}</div>}
        <div className="quote wrap-anywhere" dir="auto">“{message.text}”</div>
        {summary && <div className="sub" style={{ fontSize: '0.88em' }}>{summary}</div>}
      </section>

      <div className="field">
        <label htmlFor="draft">{t.draftReply}</label>
        <textarea id="draft" value={busy ? t.drafting : draft} onChange={(e) => setDraft(e.target.value)} disabled={busy} dir="auto" />
      </div>

      <div role="radiogroup" aria-label={t.tone} className="row wrap">
        {TONES.map((x) => (
          <button
            key={x}
            role="radio"
            aria-checked={tone === x}
            className={`btn round ${tone === x ? 'primary' : ''}`}
            style={tone === x ? undefined : { background: 'var(--surface)', border: '1px solid var(--border)' }}
            onClick={() => pickTone(x)}
            disabled={busy}
          >
            {t.tones[x]}
          </button>
        ))}
      </div>

      {error && <div className="error" role="alert">{error}</div>}

      {message.email && (
        <section className="card" aria-label={t.sendByEmail}>
          {gmail ? (
            <button className="btn primary big" onClick={emailIt} disabled={busy || !draft || emailing.busy || emailSent}>
              <Send size={20} />{emailing.busy ? t.sending : emailSent ? `✓ ${t.replied}` : `${t.sendByEmail} · ${message.email}`}
            </button>
          ) : (
            <a className="btn primary big" href={mailtoLink(message.email, replySubject, draft)} style={{ textDecoration: 'none' }}>
              {t.openMailApp}
            </a>
          )}
          <div className="sub" style={{ textAlign: 'center' }}>{gmail ? t.emailFromGmail : t.gmailNotConnected}</div>
        </section>
      )}

      <section className="card">
        {(message.via === 'twilio' || byDevice) && (
          canSend ? (
            <button className="btn primary big" onClick={sendIt} disabled={busy || !draft || texting.busy || textSent}>
              <Send size={20} />{texting.busy ? t.sending : textSent ? (byDevice ? t.queuedOnDevice : t.sentOnWhatsApp) : byDevice ? t.sendFromMyNumber : t.sendOnWhatsApp}
            </button>
          ) : (
            <div className="sub" role="note">{t.whatsappWindowClosed}</div>
          )
        )}
        <a className={`btn ${canSend ? 'secondary' : 'primary'} big`} href={waLink} target="_blank" rel="noreferrer" onClick={(e) => (busy || !draft ? e.preventDefault() : void sent())} aria-disabled={busy || !draft} style={{ textDecoration: 'none' }}>
          <Send size={20} />{t.openWhatsApp}
        </a>
        <div className="row">
          <button className="btn secondary grow" onClick={copy} disabled={busy || !draft}>{copied ? t.copied : t.copy}</button>
          <button className="btn secondary grow" onClick={sent} disabled={message.replied}>{message.replied ? t.replied : t.markReplied}</button>
        </div>
        <div className="sub" style={{ textAlign: 'center' }}>{t.whatsappNote}</div>
      </section>
    </div>
  );
}
