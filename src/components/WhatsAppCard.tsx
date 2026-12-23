import { useState } from 'react';
import type { Proposal } from '../../shared/types';
import { api } from '../api';
import { useSettings } from '../settings';
import { useAction } from '../useAction';
import { stripBidi } from '../links';
import { CardMeetingLine } from './CardMeetingLine';
import { Send } from './Icons';

type WhatsAppProposal = Extract<Proposal, { kind: 'whatsapp' }>;

/** A WhatsApp reply MAAI drafted. Editable; nothing is sent until the user taps Send. */
export function WhatsAppCard({ proposal, onChange }: { proposal: WhatsAppProposal; onChange: (p: Proposal) => void }) {
  const { t } = useSettings();
  const [body, setBody] = useState(proposal.body);
  const [add, setAdd] = useState(true);
  const { busy, error, run } = useAction();
  const done = proposal.status !== 'pending';
  const fid = `wa-body-${proposal.id}`;

  const send = () => run(async () => onChange(await api.approveWhatsApp(proposal.id, { body, addMeeting: add })));
  const addOnly = () => run(async () => onChange(await api.approveWhatsApp(proposal.id, { body, calendarOnly: true })));
  const cancel = () => run(async () => onChange(await api.cancel(proposal.id)));
  const openWhatsApp = `https://wa.me/${proposal.phone}?text=${encodeURIComponent(body)}`;

  return (
    <section className={`card approval${done ? ' done' : ''}`} aria-label={t.whatsappDraft}>
      <div className="card-label"><Send size={18} />{t.whatsappDraft} · <bdi className="wrap-anywhere">{stripBidi(proposal.toName)}</bdi></div>
      {/* The number itself, always: a name alone cannot show a wrong recipient. */}
      <div className="sub"><bdi dir="ltr">+{proposal.phone}</bdi></div>
      {proposal.newNumber && !done && <div className="error" role="alert">{t.whatsappNewNumber}</div>}
      <div className="field">
        <label htmlFor={fid}>{t.message}</label>
        <textarea id={fid} dir="auto" value={body} onChange={(e) => setBody(e.target.value)} disabled={done} style={{ minHeight: 120 }} />
      </div>

      {proposal.meeting && <CardMeetingLine meeting={proposal.meeting} add={add} onAdd={setAdd} done={done} />}

      {error && <div className="error" role="alert">{error}</div>}

      {done ? (
        <div className={`status-tag ${proposal.status}`} role="status">
          {proposal.status === 'approved' ? `✓ ${t.whatsappSentTo(stripBidi(proposal.toName))}` : t.cancelled}
        </div>
      ) : (
        <>
          <div className="row">
            {proposal.canSend ? (
              <button className="btn primary big" style={{ flex: 2 }} disabled={busy || !body.trim()} onClick={send}>
                <Send size={18} />{busy ? t.sending : proposal.meeting && add ? t.sendAndBook : t.sendOnWhatsApp}
              </button>
            ) : (
              <a className="btn primary big" style={{ flex: 2, textDecoration: 'none' }} href={openWhatsApp} target="_blank" rel="noreferrer">
                {t.openWhatsApp}
              </a>
            )}
            <button className="btn danger big grow" disabled={busy} onClick={cancel}>{t.cancel}</button>
          </div>
          {proposal.meeting && add && !proposal.canSend && <button className="btn secondary" disabled={busy} onClick={addOnly}>{t.calendarOnly}</button>}
          {!proposal.canSend && <div className="sub" role="note">{t.whatsappWindowClosed}</div>}
        </>
      )}
    </section>
  );
}
