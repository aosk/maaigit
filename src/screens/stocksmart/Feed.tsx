import { useState, type FormEvent } from 'react';
import type { TradingState } from '../../../shared/trading';
import { ago } from '../../format';
import { Send } from '../../components/Icons';
import { TradeLog } from '../../components/TradeLog';
import type { T } from './text';

export function Feed({ st, t, lang, onAsk, onKeep }: { st: TradingState; t: T; lang: 'ar' | 'en'; onAsk: (q: string) => Promise<string>; onKeep: (text: string) => void }) {
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState('');

  async function ask(e: FormEvent) {
    e.preventDefault();
    const q = question.trim();
    if (!q || asking) return;
    setAsking(true);
    setAskError('');
    try {
      await onAsk(q);
    } catch (err) {
      setAskError((err as Error).message);
    } finally {
      setAsking(false);
    }
  }

  return (
    <section className="ss-feedbox" aria-label={t.ss.feed}>
      <h2 className="h2 sec ss-sec-live"><span className="ss-pulse" aria-hidden="true" />{t.ss.feed}</h2>
      <form className="ss-ask" onSubmit={ask}>
        <input value={question} onChange={(e) => setQuestion(e.target.value)} placeholder={t.ss.askPlaceholder} aria-label={t.ss.askPlaceholder} dir="auto" maxLength={500} />
        <button className="icon-btn" type="submit" disabled={asking || !question.trim()} aria-label={t.ss.send}><Send size={18} /></button>
      </form>
      {(asking || askError || question.trim()) && (
        <div className="row between wrap">
          <span className="sub">{asking ? t.ss.asking : askError}</span>
          {question.trim() && !asking && <button className="link-btn" onClick={() => { onKeep(question.trim()); setQuestion(''); }}>{t.ss.keepInstruction}</button>}
        </div>
      )}
      <TradeLog st={st} />
      {st.quotesAsOf && st.quotesSource && <p className="sub">{t.ss.prices(t.ss.sources[st.quotesSource], ago(st.quotesAsOf, lang))}</p>}
      {!st.agentsCanDecide && <p className="sub">{t.ss.noClaude}</p>}
    </section>
  );
}
