import type { UsageDesk, UsagePurpose, UsageRow } from '../shared/types.js';
import { config } from './config.js';
import { RETENTION } from './retention.js';
import { audit, save, state } from './store.js';
import { deskId } from './trading/desk.js';

/** Counts Claude tokens per day and feature, for the admin portal. */

interface ApiUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  server_tool_use?: { web_search_requests?: number | null } | null;
}

/**
 * What a request costs, in US dollars per million tokens (input, output), by model. An estimate for the daily
 * ceiling and the log, not the invoice: Anthropic's Console is the bill. Written 2026-12-02 from the published
 * prices; a model not listed is counted at the dearest rate here, so the ceiling errs on the careful side.
 */
const PRICES: Record<string, { input: number; output: number }> = {
  'claude-opus-5-5': { input: 4, output: 20 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
};
/** Claude Haiku 5.5 costs five times as much on a prompt longer than this. */
const HAIKU_LONG_PROMPT = 100_000;
/** A 5-minute cache write costs 1.25 times the input price; a cache read a tenth of it. */
const CACHE_WRITE = 1.25;
const CACHE_READ = 0.1;
/** Each web search Anthropic runs is charged on top of its tokens. */
const SEARCH_USD = 0.01;

/** Called after each request is counted (the WhatsApp limit listens here). */
let spendWatcher: ((purpose: UsagePurpose, now: Date) => void) | undefined;
export function watchSpend(fn: (purpose: UsagePurpose, now: Date) => void): void {
  spendWatcher = fn;
}

/** The estimated cost of one answered request, in dollars. */
export function costOf(model: string, usage: ApiUsage): number {
  const fresh = count(usage.input_tokens);
  const written = count(usage.cache_creation_input_tokens);
  const read = count(usage.cache_read_input_tokens);
  const base = PRICES[Object.keys(PRICES).find((id) => model.startsWith(id)) ?? 'claude-opus-5-5'];
  const long = model.startsWith('claude-haiku-5-5') && fresh + written + read > HAIKU_LONG_PROMPT ? 5 : 1;
  const tokens = ((fresh + written * CACHE_WRITE + read * CACHE_READ) * base.input + count(usage.output_tokens) * base.output) * long;
  return tokens / 1_000_000 + count(usage.server_tool_use?.web_search_requests) * SEARCH_USD;
}

/** The most MAAI's own background reading may cost in a day (MAAI_DAILY_BUDGET_USD, default 2 dollars). */
export const DAILY_BUDGET_USD = (() => {
  const set = Number(process.env.MAAI_DAILY_BUDGET_USD);
  return Number.isFinite(set) && set > 0 ? set : 2;
})();

/**
 * The agents that read the web by themselves, on a timer. Past the day's ceiling these wait for tomorrow. What the
 * user asks for directly (the assistant, replies, drafts) and the trading decisions are never held back by it.
 */
const READING: readonly UsagePurpose[] = ['trading-news', 'trading-calendar', 'trading-holders', 'trading-fundamentals', 'trading-shariah', 'trading-shadow', 'news'];

/** Everything Claude cost today so far (estimated), in dollars. */
export function spentToday(now = new Date()): number {
  const day = dayKey(now);
  return state.usageLog.filter((r) => r.day === day).reduce((sum, r) => sum + (r.cost ?? 0), 0);
}

/** Whether this kind of request waits for tomorrow: a reading agent, with today's ceiling reached. */
export function readingPaused(purpose: UsagePurpose, now = new Date()): boolean {
  return READING.includes(purpose) && spentToday(now) >= DAILY_BUDGET_USD;
}

const usd = (n: number) => `${n.toFixed(2)} USD`;

/** One line for the log: a day's spend, the dearest first ("trading-decision/sa 0.41 USD (12 req)"). */
export function spendLine(day: string): string {
  const rows = state.usageLog.filter((r) => r.day === day && (r.cost ?? 0) > 0).sort((a, b) => (b.cost ?? 0) - (a.cost ?? 0));
  const total = rows.reduce((sum, r) => sum + (r.cost ?? 0), 0);
  const searches = rows.reduce((sum, r) => sum + (r.searches ?? 0), 0);
  const parts = rows.slice(0, 12).map((r) => `${r.purpose}${r.desk ? `/${r.desk}` : ''} ${usd(r.cost ?? 0)} (${r.requests} req)`);
  return `${usd(total)} in all, ${searches} web search(es): ${parts.join(', ') || 'nothing'}`;
}

/** YYYY-MM-DD in the app's time zone. */
export function dayKey(date: Date, timeZone = config.timezone): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

/** A token count that is always a whole number, never negative or NaN, whatever the API sent. */
const count = (value: number | null | undefined) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);

/** Today's row for a feature (and, for a trading agent, the desk it ran for), made if missing. */
function rowFor(purpose: UsagePurpose, now: Date): UsageRow {
  const day = dayKey(now);
  const desk: UsageDesk | undefined = purpose.startsWith('trading') ? deskId() : undefined;
  let row = state.usageLog.find((r) => r.day === day && r.purpose === purpose && r.desk === desk);
  if (!row) {
    row = { day, purpose, ...(desk ? { desk } : {}), input: 0, cached: 0, output: 0, requests: 0 };
    state.usageLog.push(row);
  }
  return row;
}

export function recordUsage(purpose: UsagePurpose, usage: ApiUsage, now = new Date(), model = 'claude-opus-5-5'): void {
  const day = dayKey(now);
  // The first request of a new day: the day before has its spend put on the log, once.
  if (state.spendLoggedFor !== day) {
    const last = [...new Set(state.usageLog.map((r) => r.day))].filter((d) => d < day).sort().pop();
    if (last && state.spendLoggedFor) console.log(`Claude spend ${last}: ${spendLine(last)}`);
    state.spendLoggedFor = day;
  }
  const before = spentToday(now);
  const cached = count(usage.cache_read_input_tokens);
  const input = count(usage.input_tokens) + count(usage.cache_creation_input_tokens);
  const output = count(usage.output_tokens);

  state.usage.inputTokens += input + cached;
  state.usage.outputTokens += output;
  state.usage.requests += 1;

  const row = rowFor(purpose, now);
  row.input += input;
  row.cached += cached;
  row.output += output;
  row.requests += 1;
  row.cost = (row.cost ?? 0) + costOf(model, usage);
  const searches = count(usage.server_tool_use?.web_search_requests);
  if (searches) row.searches = (row.searches ?? 0) + searches;
  // Said once, as the ceiling is crossed: the reading agents wait for tomorrow from here.
  if (before < DAILY_BUDGET_USD && spentToday(now) >= DAILY_BUDGET_USD) {
    console.log(`Claude spend: today's ceiling of ${usd(DAILY_BUDGET_USD)} is reached; the reading agents wait for tomorrow. ${spendLine(day)}`);
    audit(`Claude's daily ceiling of ${usd(DAILY_BUDGET_USD)} reached: news, calendar and other background reading wait for tomorrow`, 'MAAI', 'done');
  }

  const oldest = dayKey(new Date(now.getTime() - RETENTION.usageLogDays * 86_400_000));
  state.usageLog = state.usageLog.filter((r) => r.day >= oldest);
  save();
  spendWatcher?.(purpose, now);
}

/** An answer was reused from the cache instead of asking Claude again. */
export function recordCacheHit(purpose: UsagePurpose, now = new Date()): void {
  const row = rowFor(purpose, now);
  row.hits = (row.hits ?? 0) + 1;
  save();
}

/** The last `days` days of use (today included), oldest first. */
export function recentUsage(days: number, now = new Date()): UsageRow[] {
  const oldest = dayKey(new Date(now.getTime() - (days - 1) * 86_400_000));
  return state.usageLog.filter((r) => r.day >= oldest).sort((a, b) => a.day.localeCompare(b.day));
}
