import { useState } from 'react';
import type { BotOverview } from '../../../../shared/types';
import { api } from '../../../api';
import { Group } from '../../../components/Group';
import { dayTime } from '../../../format';
import { useSettings } from '../../../settings';
import { useAction } from '../../../useAction';
import { commandLevel, pillOf, ultronView } from './summary';

/** Ultron on the user's laptop: whether it can take an order, a box to write one, and what came of the last ones. */
export function Ultron({ data, open, onData }: { data: BotOverview; open?: string; onData: (d: BotOverview) => void }) {
  const { t, settings } = useSettings();
  const u = t.bt.ultron;
  const [text, setText] = useState('');
  const { busy, error, run } = useAction();
  const view = ultronView(data);

  return (
    <Group id="ultron" title={u.title} hint={u.state[view.word]} openNow={open === 'ultron'}>
      <section className="card">
        <div className="between">
          <span className="sub">{u.about}</span>
          <span className={`md-pill ${pillOf(view.level)}`}>{u.state[view.word]}</span>
        </div>
        <span className="sub">{u.fix[view.word]}</span>
        <span className="sub">{u.direct}</span>
        <form
          className="field"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              onData(await api.orderUltron(text));
              setText('');
            });
          }}
        >
          <label htmlFor="ultron-order">{u.label}</label>
          <textarea id="ultron-order" rows={2} maxLength={1000} value={text} placeholder={u.hint} dir={text ? 'auto' : undefined} onChange={(e) => setText(e.target.value)} />
          <button className="btn primary" type="submit" disabled={busy || view.waiting || view.word === 'away' || !text.trim()}>{view.waiting ? u.working : u.send}</button>
        </form>
        {error && <div className="error" role="alert"><bdi dir="auto">{error}</bdi></div>}
        {view.orders.length > 0 && (
          <ul className="pp-list" aria-live="polite">
            {view.orders.map((c) => (
              <li key={c.id} className="pp-row bt-row">
                <div className="between" style={{ alignItems: 'flex-start' }}>
                  <strong className="wrap-anywhere"><bdi dir="auto">{c.text}</bdi></strong>
                  <span className={`md-pill ${c.answered ? 'off' : pillOf(commandLevel(c.status))}`}>{c.answered ? u.answered : t.bt.log.status[c.status]}</span>
                </div>
                {c.needsYes && c.status === 'queued' && (
                  <div className="between wrap">
                    <span className="sub">{u.asksYes}</span>
                    <span style={{ display: 'flex', gap: 8 }}>
                      <button className="btn primary" type="button" disabled={busy} onClick={() => void run(async () => onData(await api.answerLaptop(c.id, true)))}>{u.yes}</button>
                      <button className="btn secondary" type="button" disabled={busy} onClick={() => void run(async () => onData(await api.answerLaptop(c.id, false)))}>{u.no}</button>
                    </span>
                  </div>
                )}
                <span className="wrap-anywhere" style={{ whiteSpace: 'pre-wrap' }}><bdi dir="auto">{c.result ?? u.answer}</bdi></span>
                <span className="sub">{dayTime(c.createdAt, settings.lang)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </Group>
  );
}
