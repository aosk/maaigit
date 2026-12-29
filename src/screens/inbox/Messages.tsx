import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useBackCloses } from '../../back';
import type { InboxMessage } from '../../../shared/types';
import { api } from '../../api';
import { time } from '../../format';
import { useSettings } from '../../settings';
import { useAction } from '../../useAction';
import { useOnRefresh } from '../../refresh';
import { Back, Trash } from '../../components/Icons';
import { Reply } from './Reply';

/** Messages pasted in by hand from WhatsApp or email, each with a reply MAAI drafts (which takes over the screen). */
export function Messages({ onBack, gmail, whatsapp, device }: { onBack: () => void; gmail: boolean; whatsapp: boolean; device: boolean }) {
  const { t, settings } = useSettings();
  const [messages, setMessages] = useState<InboxMessage[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [form, setForm] = useState({ from: '', phone: '', email: '', text: '' });
  const { error, setError, run } = useAction();

  const load = useCallback(() => {
    // Only those added by hand: delivered messages are in the main list.
    api.inbox().then((all) => setMessages(all.filter((m) => !m.via))).catch((e: Error) => setError(e.message));
  }, [setError]);
  useEffect(load, [load]);
  useOnRefresh(load);

  const current = messages.find((m) => m.id === open);
  useBackCloses(Boolean(current), () => setOpen(null));
  if (current) return <Reply message={current} gmail={gmail} whatsapp={whatsapp} device={device} onBack={() => setOpen(null)} onChanged={load} />;

  const add = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const m = await api.addMessage(form);
      setForm({ from: '', phone: '', email: '', text: '' });
      load();
      setOpen(m.id);
    });
  };

  const remove = (id: string) =>
    run(async () => {
      await api.deleteMessage(id);
      load();
    });

  return (
    <div className="screen">
      <button className="btn ghost" onClick={onBack} style={{ paddingInline: 0, alignSelf: 'flex-start' }}>
        <span style={{ display: 'inline-flex', transform: settings.lang === 'ar' ? 'scaleX(-1)' : undefined }}><Back size={20} /></span>{t.inboxTitle}
      </button>
      <h1 className="title">{t.addByHand}</h1>
      {error && <div className="error" role="alert">{error}</div>}
      <section className="card flush">
        {messages.length === 0 && <div className="msg-item sub">{t.inboxEmpty}</div>}
        {messages.map((m) => (
          <div key={m.id} className="row" style={{ borderBottom: '1px solid var(--sep)', paddingInlineEnd: 8 }}>
            <button className="msg-item" style={{ borderBottom: 'none' }} onClick={() => setOpen(m.id)}>
              <span className="between" style={{ width: '100%' }}>
                <span className="row" style={{ fontWeight: 600 }}>{!m.replied && <span className="dot" aria-hidden="true" />}{m.from}</span>
                <span className="sub">{m.replied ? t.replied : time(m.receivedAt, settings.lang)}</span>
              </span>
              <span className="sub" style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{m.text}</span>
            </button>
            <button className="icon-btn" style={{ background: 'transparent', color: 'var(--text2)' }} aria-label={`${t.delete}: ${m.from}`} onClick={() => remove(m.id)}>
              <Trash size={18} />
            </button>
          </div>
        ))}
      </section>

      <form className="card extra" onSubmit={add}>
        <h2 className="h2" style={{ fontSize: '1.05em' }}>{t.addMessage}</h2>
        <p className="sub">{t.addMessageHint}</p>
        <div className="field">
          <label htmlFor="m-from">{t.from}</label>
          <input id="m-from" value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} required />
        </div>
        <div className="field">
          <label htmlFor="m-phone">{t.phoneOptional}</label>
          <input id="m-phone" inputMode="tel" dir="ltr" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="9665XXXXXXXX" />
        </div>
        <div className="field">
          <label htmlFor="m-email">{t.emailOptional}</label>
          <input id="m-email" type="email" dir="ltr" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="name@example.com" />
        </div>
        <div className="field">
          <label htmlFor="m-text">{t.message}</label>
          <textarea id="m-text" dir="auto" value={form.text} onChange={(e) => setForm({ ...form, text: e.target.value })} required />
        </div>
        <button className="btn primary big" type="submit">{t.add}</button>
      </form>
    </div>
  );
}
