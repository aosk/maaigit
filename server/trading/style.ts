import type { TradeStyle } from '../../shared/trading.js';
import { deskConfig } from './desk.js';
import { trading } from './store.js';

/**
 * How boldly a desk trades, chosen by the user in its settings: conservative (the desk as first built), balanced
 * (the default) or aggressive. It changes how readily the agents buy and how long they hold a winner. It never
 * touches the stop-loss, the user's limits (capital, per order, per stock, per sector, orders a day) or the
 * dividend hold: those are the same in every style.
 */

export const STYLES: readonly TradeStyle[] = ['conservative', 'balanced', 'aggressive'];

interface StyleRules {
  /** The technical score (0 to 1) from which a stock reads as a "buy". */
  buyScore: number;
  /** The take-profit level, as a multiple of the desk's own (+6% for stocks, +12% for coins). */
  takeFactor: number;
  /** The news is read this many times as often. */
  newsFactor: number;
  /** The second opinion on large buys: it may reject, only halve, or is not asked. */
  secondOpinion: 'full' | 'halve' | 'off';
}

const RULES: Record<TradeStyle, StyleRules> = {
  conservative: { buyScore: 0.5, takeFactor: 1, newsFactor: 1, secondOpinion: 'full' },
  // The news pace was halved on 2026-12-02 for cost: hourly when balanced, every half hour when aggressive.
  balanced: { buyScore: 0.4, takeFactor: 8 / 6, newsFactor: 1, secondOpinion: 'halve' },
  aggressive: { buyScore: 0.3, takeFactor: 10 / 6, newsFactor: 2, secondOpinion: 'off' },
};

/** The desk's style now (a desk saved before styles existed is balanced). */
export const styleNow = (): TradeStyle => (STYLES.includes(trading.style as TradeStyle) ? (trading.style as TradeStyle) : 'balanced');
export const styleRules = (): StyleRules => RULES[styleNow()];

/** Where profit is taken on this desk in this style, in percent (stocks: 6, 8 or 10; coins: 12, 16 or 20). */
export const takePctNow = (): number => Math.round(deskConfig().takePct * styleRules().takeFactor);

/** How often this desk reads the news in this style. */
export const newsEveryNow = (): number => deskConfig().newsEveryMs / styleRules().newsFactor;

/**
 * What the decision agent is told about the style, added after its rules. Conservative adds nothing: its rules are
 * the desk's own.
 */
export function stylePrompt(): string {
  const style = styleNow();
  if (style === 'conservative') return '';
  const take = takePctNow();
  const size = style === 'balanced' ? 'at up to half the per-order limit' : 'at up to the full per-order limit';
  const lines =
    style === 'balanced'
      ? [
          'The user chose a BALANCED trading style. Where the lines below differ from the rules above, these win:',
          '- Be selective but not idle: when a setup is clear, propose the buy. Cash left unused while clear setups pass has a cost too; a round with no clear setup still proposes nothing.',
        ]
      : [
          'The user chose an AGGRESSIVE trading style. Where the lines below differ from the rules above, these win:',
          '- Look for opportunities every round and take the good ones: staying in cash while the market offers clear setups is a cost the user does not want. Do not buy without a reason you can name.',
        ];
  return [
    ...lines,
    `- A strong, confirmed, company-specific positive development today (an official announcement, or one widely reported by reliable outlets) is reason enough to buy ${size}, even when the technical signal is only neutral. Not when the technical signal is a sell, and never on a rumour or a single unconfirmed report.`,
    `- Take profit around +${take}% rather than the level given above, and let a winner run while its trend is up and nothing has turned against it${style === 'aggressive' ? ': a rising position is not sold only because it reached a number' : ''}.`,
    '- The stop-loss, the risk gate, the calendar rules and the user\'s instructions are unchanged.',
  ].join('\n');
}
