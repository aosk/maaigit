import { apiErrorMessage, shadowCreate, textOf } from '../ai/claude.js';
import { currentQuotes } from './market.js';
import { saveTrading, trading } from './store.js';

/**
 * The trial of the cheaper model (the user's request, 2026-12-16): on a paper desk, each time Claude answers the
 * decision step, the reading model is asked exactly the same and its answer kept beside Claude's. Nothing it says is
 * acted on. After two weeks the two are compared: how often they chose the same, and how the trades only one of
 * them would have made have moved since. If the cheaper model holds up, it can take the paper desks.
 */

/** A buy or sell as either model chose it, with the price when it was chosen. */
export interface ShadowPick {
  symbol: string;
  side: 'buy' | 'sell';
  price: number;
}

export interface ShadowRound {
  at: string;
  model: string;
  claude: ShadowPick[];
  cheaper: ShadowPick[];
  /** Both chose the same buys and sells (or both chose nothing). */
  agree: boolean;
  error?: string;
}

/** Kept per desk: about two weeks of Tadawul's rounds, fewer days of the round-the-clock ones. */
const KEEP = 600;

type Chosen = { symbol: string; side: string; limitPrice?: number }[];

function picks(chosen: Chosen): ShadowPick[] {
  const quotes = currentQuotes();
  return chosen
    .filter((d) => d.side === 'buy' || d.side === 'sell')
    .map((d) => ({ symbol: d.symbol, side: d.side as 'buy' | 'sell', price: quotes.get(d.symbol)?.price ?? d.limitPrice ?? 0 }));
}

const key = (p: ShadowPick) => `${p.side}:${p.symbol}`;
const same = (a: ShadowPick[], b: ShadowPick[]) => {
  const x = new Set(a.map(key));
  const y = new Set(b.map(key));
  return x.size === y.size && [...x].every((k) => y.has(k));
};

let lastError = '';

/** Asks the cheaper model what Claude was just asked, and keeps both answers. Never throws. */
export async function shadowDecision(input: string, system: string, format: Record<string, unknown>, claudeChose: Chosen, now = new Date()): Promise<void> {
  const claude = picks(claudeChose);
  let round: ShadowRound;
  try {
    const response = await shadowCreate({ purpose: 'trading-shadow', system, messages: [{ role: 'user', content: input }], effort: 'low', maxTokens: 2500, format });
    const parsed = JSON.parse(textOf(response.content)) as { decisions?: Chosen };
    const cheaper = picks(parsed.decisions ?? []);
    round = { at: now.toISOString(), model: response.model, claude, cheaper, agree: same(claude, cheaper) };
    lastError = '';
    if (!round.agree) console.log(`Cheaper-model trial: differed. Claude: ${claude.map(key).join(', ') || 'nothing'}; ${response.model}: ${cheaper.map(key).join(', ') || 'nothing'}.`);
  } catch (error) {
    const why = apiErrorMessage(error).replace(/\s+/g, ' ').slice(0, 160);
    // Said once while it keeps failing the same way, not every round.
    if (why !== lastError) console.warn(`Cheaper-model trial: the reading model did not answer (${why}).`);
    lastError = why;
    round = { at: now.toISOString(), model: '', claude, cheaper: [], agree: false, error: why };
  }
  trading.shadow = [...(trading.shadow ?? []), round].slice(-KEEP);
  saveTrading();
}

/** How a pick has done since it was chosen, in percent (a sale "gains" when the price fell after it). */
function since(p: ShadowPick, price: number | undefined): number | null {
  if (!price || !p.price) return null;
  const move = ((price - p.price) / p.price) * 100;
  return p.side === 'buy' ? move : -move;
}

const mean = (xs: number[]) => (xs.length ? +(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(2) : null);

/** The trial so far on this desk: agreement, and how the picks only one model made have moved since. */
export function shadowSummary() {
  const rounds = (trading.shadow ?? []).filter((r) => !r.error);
  const quotes = currentQuotes();
  const onlyClaude: number[] = [];
  const onlyCheaper: number[] = [];
  let claudeAlone = 0;
  let cheaperAlone = 0;
  for (const r of rounds) {
    if (r.agree) continue;
    const theirs = new Set(r.cheaper.map(key));
    const ours = new Set(r.claude.map(key));
    for (const p of r.claude) if (!theirs.has(key(p))) { claudeAlone += 1; const g = since(p, quotes.get(p.symbol)?.price); if (g !== null) onlyClaude.push(g); }
    for (const p of r.cheaper) if (!ours.has(key(p))) { cheaperAlone += 1; const g = since(p, quotes.get(p.symbol)?.price); if (g !== null) onlyCheaper.push(g); }
  }
  const agreed = rounds.filter((r) => r.agree).length;
  return {
    rounds: rounds.length,
    failed: (trading.shadow ?? []).length - rounds.length,
    from: rounds[0]?.at,
    agreePct: rounds.length ? Math.round((agreed / rounds.length) * 100) : null,
    /** What only Claude chose, and what only the cheaper model chose: how many, and their average move since in percent (those with a price now). */
    onlyClaude: { picks: claudeAlone, avgSincePct: mean(onlyClaude) },
    onlyCheaper: { picks: cheaperAlone, avgSincePct: mean(onlyCheaper) },
    recent: (trading.shadow ?? []).slice(-20).reverse(),
  };
}
