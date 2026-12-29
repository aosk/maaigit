import type { Instrument, MarketClock } from '../../shared/trading.js';
import { deskId } from './desk.js';
import { nyseClock, nyseDay, nyseHoursRiyadh, US_UNIVERSE } from './nyse.js';
import { cryptoClock, CRYPTO_UNIVERSE } from './crypto.js';

/**
 * The Tadawul Main Market rules StockSmart works by, in one dated place. Written 2026-11-04 from general knowledge:
 * VERIFY each value against the current Saudi Exchange rulebook (saudiexchange.sa) before trading real money — they
 * change, and a stale constant here means refused or wrong-sized orders. Nomu (the parallel market) is not covered.
 */
/** Riyadh has no daylight saving: always UTC+3. */
const RIYADH_OFFSET_MIN = 180;
/** Continuous trading, Riyadh time (the auctions before and after are left alone). */
const OPEN_MIN = 10 * 60;
const CLOSE_MIN = 15 * 60;
/** Sunday (0) to Thursday (4). */
const TRADING_DAYS = new Set([0, 1, 2, 3, 4]);
/** The daily price limit around the previous close. */
const PRICE_BAND = 0.1;

/** Market holidays (Eid and national days move each year, so none are built in): set MAAI_TADAWUL_HOLIDAYS to the year's closed days, "YYYY-MM-DD,YYYY-MM-DD,…", from the exchange's calendar. */
const holidays = () => new Set((process.env.MAAI_TADAWUL_HOLIDAYS ?? '').split(',').map((d) => d.trim()).filter(Boolean));

/** The tick size for a price. The exchange has changed this table before (a finer one was announced for mid-2025): check it against live prices before relying on it. */
function tickFor(price: number): number {
  if (price < 10) return 0.01;
  if (price < 25) return 0.02;
  if (price < 50) return 0.05;
  if (price < 100) return 0.1;
  if (price < 250) return 0.2;
  if (price < 500) return 0.5;
  return 1;
}

/** A price on the tick grid: down for a buy limit, up for a sell, so rounding never makes an order worse for us. */
export function onTick(price: number, side: 'buy' | 'sell'): number {
  // US stocks and ETFs above $1 trade in cents.
  const tick = deskId() === 'us' ? 0.01 : deskId() === 'crypto' ? (price >= 1 ? 0.01 : 0.0001) : tickFor(price);
  const steps = side === 'buy' ? Math.floor(price / tick + 1e-9) : Math.ceil(price / tick - 1e-9);
  // To the tick's own precision: a coin under a dollar moves in hundredths of a cent, and cents would misplace its limit.
  const scale = tick < 0.01 ? 10_000 : 100;
  return Math.round(steps * tick * scale) / scale;
}

/** The day's allowed range around the previous close. */
// The US has no daily price limit (its pauses are per stock and short): a wide range keeps limit orders sane.
export const band = (prevClose: number) => (deskId() !== 'sa' ? { low: prevClose * 0.5, high: prevClose * 1.5 } : { low: prevClose * (1 - PRICE_BAND), high: prevClose * (1 + PRICE_BAND) });

/** Riyadh's calendar day and minute of the day. */
export function riyadh(now: Date): { date: string; weekday: number; minute: number } {
  const t = new Date(now.getTime() + RIYADH_OFFSET_MIN * 60_000);
  return { date: t.toISOString().slice(0, 10), weekday: t.getUTCDay(), minute: t.getUTCHours() * 60 + t.getUTCMinutes() };
}

/** Today's trading day in Riyadh, the key for daily counts. */
/** The desk's trading hours in Riyadh time, for the screen; none for crypto (it never closes). */
export function hoursRiyadh(now: Date): { open: string; close: string } | null {
  if (deskId() === 'crypto') return null;
  if (deskId() === 'us') return nyseHoursRiyadh(now);
  const hm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
  return { open: hm(OPEN_MIN), close: hm(CLOSE_MIN) };
}

export const tradingDay = (now: Date) => (deskId() === 'us' ? nyseDay(now) : riyadh(now).date);

/** Whether the market is open, and how long until that changes. */
export function marketClock(now: Date): MarketClock {
  if (deskId() === 'us') return nyseClock(now);
  if (deskId() === 'crypto') return cryptoClock();
  const { date, weekday, minute } = riyadh(now);
  const tradingDayToday = TRADING_DAYS.has(weekday) && !holidays().has(date);
  if (tradingDayToday && minute >= OPEN_MIN && minute < CLOSE_MIN) return { open: true, minutesToChange: CLOSE_MIN - minute, label: 'open' };
  // Minutes until the next open, skipping weekends and holidays.
  let wait = tradingDayToday && minute < OPEN_MIN ? OPEN_MIN - minute : 24 * 60 - minute + OPEN_MIN;
  for (let day = 1; !(tradingDayToday && minute < OPEN_MIN) && day < 15; day++) {
    const next = riyadh(new Date(now.getTime() + day * 86_400_000));
    if (TRADING_DAYS.has(next.weekday) && !holidays().has(next.date)) break;
    wait += 24 * 60;
  }
  return { open: false, minutesToChange: wait, label: !TRADING_DAYS.has(weekday) ? 'weekend' : holidays().has(date) ? 'holiday' : 'closed' };
}

/** The stocks the agents may trade: large, liquid Main Market names. Codes and sectors to verify. */
const SA_UNIVERSE: Instrument[] = [
  { symbol: '2222', nameAr: 'أرامكو السعودية', nameEn: 'Saudi Aramco', sector: 'energy' },
  { symbol: '1120', nameAr: 'مصرف الراجحي', nameEn: 'Al Rajhi Bank', sector: 'banks' },
  { symbol: '1180', nameAr: 'البنك الأهلي السعودي', nameEn: 'Saudi National Bank', sector: 'banks' },
  { symbol: '1150', nameAr: 'مصرف الإنماء', nameEn: 'Alinma Bank', sector: 'banks' },
  { symbol: '1010', nameAr: 'بنك الرياض', nameEn: 'Riyad Bank', sector: 'banks' },
  { symbol: '2010', nameAr: 'سابك', nameEn: 'SABIC', sector: 'materials' },
  { symbol: '1211', nameAr: 'معادن', nameEn: "Ma'aden", sector: 'materials' },
  { symbol: '7010', nameAr: 'STC', nameEn: 'STC', sector: 'telecom' },
  { symbol: '7020', nameAr: 'موبايلي', nameEn: 'Mobily', sector: 'telecom' },
  { symbol: '2082', nameAr: 'أكوا باور', nameEn: 'ACWA Power', sector: 'utilities' },
  { symbol: '5110', nameAr: 'الكهرباء السعودية', nameEn: 'Saudi Electricity', sector: 'utilities' },
  { symbol: '2280', nameAr: 'المراعي', nameEn: 'Almarai', sector: 'food' },
  { symbol: '2050', nameAr: 'صافولا', nameEn: 'Savola', sector: 'food' },
  { symbol: '4190', nameAr: 'جرير', nameEn: 'Jarir', sector: 'retail' },
  { symbol: '4013', nameAr: 'سليمان الحبيب', nameEn: 'Dr. Sulaiman Al Habib', sector: 'health' },
  { symbol: '4002', nameAr: 'المواساة', nameEn: 'Mouwasat', sector: 'health' },
  { symbol: '4200', nameAr: 'الدريس', nameEn: 'Aldrees', sector: 'energy' },
  { symbol: '1212', nameAr: 'أسترا الصناعية', nameEn: 'Astra Industrial', sector: 'industrials' },
  // Added 2026-11-16: liquid names in the sectors Saudi brokers' 2026 outlooks favour (technology and software, healthcare,
  // tourism and leisure, retail, financial infrastructure). Their codes were not checked against the exchange's list
  // (only 7203, 7202 and 4164 were seen on a public listing): the first live prices on Render show any that is wrong.
  { symbol: '7203', nameAr: 'علم', nameEn: 'Elm', sector: 'tech' },
  { symbol: '7202', nameAr: 'سلوشنز', nameEn: 'Solutions by stc', sector: 'tech' },
  { symbol: '4164', nameAr: 'النهدي الطبية', nameEn: 'Nahdi Medical', sector: 'retail' },
  { symbol: '4004', nameAr: 'دله الصحية', nameEn: 'Dallah Healthcare', sector: 'health' },
  { symbol: '8210', nameAr: 'بوبا العربية', nameEn: 'Bupa Arabia', sector: 'health' },
  { symbol: '1111', nameAr: 'مجموعة تداول السعودية', nameEn: 'Saudi Tadawul Group', sector: 'financials' },
  { symbol: '2020', nameAr: 'سابك للمغذيات الزراعية', nameEn: 'SABIC Agri-Nutrients', sector: 'materials' },
  { symbol: '1810', nameAr: 'سيرا القابضة', nameEn: 'Seera Group', sector: 'consumer' },
  { symbol: '1830', nameAr: 'لجام للرياضة', nameEn: 'Leejam Sports', sector: 'consumer' },
  { symbol: '4003', nameAr: 'إكسترا', nameEn: 'Extra (United Electronics)', sector: 'retail' },
];

/** The followed list of the desk in use (Tadawul, or the US list). Reads like an array wherever it is used. */
const current = () => (deskId() === 'us' ? US_UNIVERSE : deskId() === 'crypto' ? CRYPTO_UNIVERSE : SA_UNIVERSE);
export const UNIVERSE: Instrument[] = new Proxy([] as Instrument[], {
  get: (_t, key) => {
    const list = current();
    const value = Reflect.get(list, key, list) as unknown;
    return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(list) : value;
  },
  has: (_t, key) => Reflect.has(current(), key),
  ownKeys: () => Reflect.ownKeys(current()),
  getOwnPropertyDescriptor: (_t, key) => {
    const d = Reflect.getOwnPropertyDescriptor(current(), key);
    return d ? { ...d, configurable: true } : undefined;
  },
});

export const instrument = (symbol: string) => current().find((i) => i.symbol === symbol);

/**
 * Broker commission and VAT on each trade, as a share of its value: the market's commission of 0.155% and 15% VAT on it
 * (0.178%), rounded up so a cost is never understated. A broker's own price list can be lower; SNB Capital's is not checked here.
 */
const SA_FEE_RATE = 0.0018;
/** US brokers charge little or nothing per trade: a small allowance for spreads and fees. */
const US_FEE_RATE = 0.0005;
/** Crypto exchanges take about 0.1% a trade. */
const CRYPTO_FEE_RATE = 0.001;
export const feeRate = () => (deskId() === 'us' ? US_FEE_RATE : deskId() === 'crypto' ? CRYPTO_FEE_RATE : SA_FEE_RATE);

/** An amount to trade, rounded down: whole shares on stock desks, millionths of a coin on the crypto desk. */
export const units = (q: number) => (deskId() === 'crypto' ? Math.floor(q * 1e6 + 1e-6) / 1e6 : Math.floor(q + 1e-9));
