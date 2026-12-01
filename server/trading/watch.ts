import type { WatchItem } from '../../shared/trading.js';
import { deskId, type DeskId } from './desk.js';
import { barsOfTicker, type DailyBars } from './market.js';
import { saveTrading, trading } from './store.js';
import { instrument, tradingDay } from './tadawul.js';

/**
 * What a desk shows for comparison only. These are not in the desk's list of tradable names, so the agents are never
 * offered them and the risk gate refuses any order for them ("not in the list"): they cannot be bought or sold here.
 * Their prices are read once a trading day, from their own market.
 *
 * The US desk watches the two London-listed Islamic index funds the user follows. They trade in London, in London's
 * hours, and a US account cannot buy them, which is why they are watched and not traded.
 */

interface Watched {
  symbol: string;
  /** Its name on its own market's price feed. */
  ticker: string;
  nameAr: string;
  nameEn: string;
  exchange: string;
}

const WATCHED: Partial<Record<DeskId, Watched[]>> = {
  us: [
    { symbol: 'ISDE', ticker: 'ISDE.L', nameAr: 'آي شيرز الأسواق الناشئة الإسلامي', nameEn: 'iShares MSCI EM Islamic UCITS ETF', exchange: 'London' },
    { symbol: 'ISWD', ticker: 'ISWD.L', nameAr: 'آي شيرز العالم الإسلامي', nameEn: 'iShares MSCI World Islamic UCITS ETF', exchange: 'London' },
  ],
};

const pct = (now: number, then: number | undefined) => (then && then > 0 ? Math.round(((now - then) / then) * 10_000) / 100 : undefined);

/** The numbers shown for one fund, from its daily closes: the last close, the day's move, this year so far, last year. */
export function measure(bars: DailyBars, today: string): Pick<WatchItem, 'price' | 'asOf' | 'dayPct' | 'ytdPct' | 'lastYearPct' | 'lastYear'> {
  const n = bars.closes.length;
  if (!n) return {};
  const year = Number(today.slice(0, 4));
  /** The last close of a calendar year, if the bars reach it. */
  const endOf = (y: number) => {
    let at = -1;
    bars.days.forEach((d, i) => { if (d.startsWith(`${y}-`)) at = i; });
    return at >= 0 ? bars.closes[at] : undefined;
  };
  const price = bars.closes[n - 1];
  const lastEnd = endOf(year - 1);
  const beforeEnd = endOf(year - 2);
  return {
    price: Math.round(price * 100) / 100,
    asOf: bars.days[n - 1],
    dayPct: n > 1 ? pct(price, bars.closes[n - 2]) : undefined,
    ytdPct: pct(price, lastEnd),
    lastYearPct: lastEnd !== undefined ? pct(lastEnd, beforeEnd) : undefined,
    lastYear: year - 1,
  };
}

/** Once a trading day: the watched funds' prices. One that cannot be read keeps what it showed before. */
export async function watchRound(now = new Date(), fetcher: typeof fetch = fetch): Promise<void> {
  const list = WATCHED[deskId()] ?? [];
  const day = tradingDay(now);
  const kept = (trading.watch ??= { items: [] });
  if (!list.length || kept.lastDay === day) return;
  kept.lastDay = day;
  const items: WatchItem[] = [];
  for (const w of list) {
    // Never something the desk trades: a name on both lists would be confusing, and is a mistake in the list above.
    if (instrument(w.symbol)) continue;
    const base = { symbol: w.symbol, nameAr: w.nameAr, nameEn: w.nameEn, exchange: w.exchange };
    try {
      // Three years reach the close of the year before last, which last year's change is measured from.
      const bars = await barsOfTicker(w.ticker, '3y', fetcher);
      items.push({ ...base, currency: bars.currency, ...measure(bars, day) });
    } catch (error) {
      console.error(`StockSmart watch (${deskId()}): ${w.symbol} could not be read (${(error as Error).message}).`);
      items.push(kept.items.find((x) => x.symbol === w.symbol) ?? base);
    }
  }
  kept.items = items;
  saveTrading();
}

/** For the screen: what this desk watches (names only until the first read). */
export function watchView(): WatchItem[] {
  const list = WATCHED[deskId()] ?? [];
  const read = trading.watch?.items ?? [];
  return list.map((w) => read.find((x) => x.symbol === w.symbol) ?? { symbol: w.symbol, nameAr: w.nameAr, nameEn: w.nameEn, exchange: w.exchange });
}
