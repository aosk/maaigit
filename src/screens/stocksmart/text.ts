import type { TradingState } from '../../../shared/trading';
import type { useSettings } from '../../settings';

export type T = ReturnType<typeof useSettings>['t'];

export const money = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${money(Math.abs(n))}`;
export const tone = (n: number) => (n > 0 ? 'up' : n < 0 ? 'down' : '');

/** "17:30" as "5:30 م" (or "5:30 PM"); midnight is "12:00 ص". */
export function clock12(hm: string, lang: string): string {
  const [h, m] = hm.split(':').map(Number);
  const pm = h >= 12;
  const h12 = h % 12 || 12;
  return `${h12}:${String(m).padStart(2, '0')} ${lang === 'ar' ? (pm ? 'م' : 'ص') : pm ? 'PM' : 'AM'}`;
}

/** What carries the orders right now: the paper executor, or the SNB bot and its state. */
export function executorLabel(st: TradingState, t: T): string {
  const ex = st.executor;
  return st.mode === 'paper' ? t.ss.paperExecutor : !ex.connected ? t.ss.botOff : ex.stale ? t.ss.botStale : !ex.brokerSession ? t.ss.botLoggedOut : ex.practice ? t.ss.botPractice : t.ss.botOn;
}

/** The executor's own stage words, in the user's language when it is one the screen knows. */
export function stageText(stage: string, t: T): string {
  if (stage.startsWith('waiting for exchange prices')) return t.ss.stageWaitingPrices;
  if (stage.startsWith('accepted at Broker') || stage.startsWith('accepted at SNB')) return t.ss.stageAccepted;
  return stage;
}
