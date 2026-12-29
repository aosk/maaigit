import { useSettings } from '../../settings';
import { Plus } from '../../components/Icons';
import { Logo } from '../../components/Logo';

/** The top of the chat: start a new one, the name, and the button that switches the language. */
export function Head({ busy, onNewChat }: { busy: boolean; onNewChat: () => void }) {
  const { t, settings, update } = useSettings();
  const lang = settings.lang;
  return (
    <div className="chat-head">
      <button className="btn ghost" onClick={onNewChat} disabled={busy}><Plus size={18} />{t.newChat}</button>
      <div className="row" style={{ fontWeight: 600, color: 'var(--tint-text)', gap: 6 }}><Logo size={22} /><span style={{ color: 'var(--text)' }}>{t.appName}</span></div>
      <button className="icon-btn" aria-label={`${lang === 'ar' ? 'EN' : 'ع'} — ${t.switchLanguage}`} onClick={() => update({ lang: lang === 'ar' ? 'en' : 'ar' })}>
        {lang === 'ar' ? 'EN' : 'ع'}
      </button>
    </div>
  );
}
