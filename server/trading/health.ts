import type { HealthCheck } from '../../shared/types.js';
import type { TradingSummary } from '../../shared/trading.js';
import { client } from '../ai/claude.js';
import { agoAr, made, say } from '../health-words.js';
import type { StressInputs } from '../stress.js';
import { officialAnnouncements } from './agents.js';
import { botStale } from './executor.js';
import { dayPnl } from './portfolio.js';
import { currentQuotes } from './market.js';
import { STALE_QUOTE_MS } from './risk.js';
import { trading } from './store.js';
import { marketClock } from './tadawul.js';

/**
 * StockSmart's part in Settings → Connections and the server health checks: the desk (paper or live, stopped or not),
 * its prices, its agents, and the Broker desktop bot. It reads what the desk already knows, so checking costs nothing.
 */

/** StockSmart's part in the day's load (see server/stress.ts). */
export function stocksLoad(now = new Date()): NonNullable<StressInputs['stocks']> {
  const book = trading.books[trading.mode];
  const prices = new Map([...currentQuotes()].map(([s, q]) => [s, q.price]));
  const pnl = dayPnl(book, prices);
  const live = trading.mode === 'live';
  const base = live ? book.dayStart.value : trading.limits.capital;
  return {
    dayPnl: pnl,
    dayPnlPct: base > 0 ? (pnl / base) * 100 : 0,
    lossLimitPct: trading.limits.dailyLossPct,
    live,
    halted: trading.halted,
    botProblem: live && (!trading.bot.keyHash || botStale(now.getTime()) || !trading.bot.brokerSession),
  };
}

export function tradingSummary(now = new Date()): TradingSummary {
  const newest = [...currentQuotes().values()].sort((a, b) => b.asOf.localeCompare(a.asOf))[0];
  const clock = marketClock(now);
  const runs = (['technical', 'news', 'decision'] as const).map((id) => trading.agents[id]).filter(Boolean);
  return {
    mode: trading.mode,
    halted: trading.halted,
    haltReason: trading.haltReason,
    marketOpen: clock.open,
    quotesAsOf: newest?.asOf,
    quotesSource: newest?.source,
    quotesFresh: Boolean(newest) && now.getTime() - Date.parse(newest.asOf) <= STALE_QUOTE_MS,
    agentsCanDecide: trading.decider === 'rules' || Boolean(client),
    decider: trading.decider,
    lastRoundAt: runs.map((r) => r!.lastRunAt).filter((x): x is string => Boolean(x)).sort().pop(),
    agentErrors: (['technical', 'news', 'decision'] as const).filter((id) => trading.agents[id]?.lastError).map((id) => `${id}: ${trading.agents[id]!.lastError}`),
    bot: { connected: Boolean(trading.bot.keyHash), stale: Boolean(trading.bot.keyHash) && botStale(now.getTime()), brokerSession: Boolean(trading.bot.brokerSession), practice: Boolean(trading.bot.practice), lastSeen: trading.bot.lastSeen },
  };
}

const minutesAgo = (iso: string | undefined, now: Date) => (iso ? Math.round((now.getTime() - Date.parse(iso)) / 60_000) : Infinity);
const ago = (iso: string | undefined, now: Date) => {
  const m = minutesAgo(iso, now);
  return m === Infinity ? 'never' : m < 90 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
};

export function tradingChecks(now = new Date()): HealthCheck[] {
  const s = tradingSummary(now);
  const live = s.mode === 'live';
  const at = now.getTime();
  const round = say(`last round ${ago(s.lastRoundAt, now)}`, `آخر جولة: ${agoAr(s.lastRoundAt, at)}`);
  const checks: HealthCheck[] = [];
  checks.push(
    s.halted
      ? made('stocksmart', 'maai Stocks', 'warn', say(`Stopped: ${s.haltReason ?? ''}`, `متوقف: ${s.haltReason ?? ''}`), say('Resume it in maai Stocks when you are ready (only you can).', 'شغّله من أسهم معي وقت ما تجهز (أنت بس اللي تقدر).'))
      : made(
          'stocksmart',
          'maai Stocks',
          'ok',
          say(
            `${live ? 'LIVE (real money at Broker)' : 'Paper (no real money)'}; market ${s.marketOpen ? 'open' : 'closed'}; ${round.en}.`,
            `${live ? 'حقيقي (فلوس حقيقية عند الوسيط)' : 'تجريبي (بدون فلوس حقيقية)'}؛ السوق ${s.marketOpen ? 'مفتوح' : 'مقفل'}؛ ${round.ar}.`,
          ),
        ),
  );
  // Prices matter only while the market is open; outside it the last close is expected to age.
  if (!s.quotesAsOf) {
    checks.push(
      made(
        'stocksmart-prices',
        'maai Stocks prices',
        s.marketOpen ? 'fail' : 'ok',
        s.marketOpen ? say('No prices could be read.', 'ما قدرت أقرأ أي سعر.') : say('Not read yet (the market is closed).', 'ما انقرت للحين (السوق مقفل).'),
        s.marketOpen ? say('Yahoo Finance may be refusing the server; the Broker bot’s prices replace it once it runs.', 'يمكن Yahoo Finance رافض الخادم؛ أسعار بوت الوسيط تاخذ مكانها أول ما يشتغل.') : undefined,
      ),
    );
  } else {
    const from =
      s.quotesSource === 'bot'
        ? say('Live from Broker', 'مباشر من الوسيط')
        : s.quotesSource === 'yahoo'
          ? say('Yahoo Finance, about 15 min delayed', 'Yahoo Finance، متأخر حوالي 15 دقيقة')
          : s.quotesSource === 'exchange'
            ? say('Live from Coinbase', 'مباشر من Coinbase')
            : say('Simulated', 'محاكاة');
    const old = s.marketOpen && !s.quotesFresh;
    checks.push(
      made(
        'stocksmart-prices',
        'maai Stocks prices',
        old ? 'fail' : 'ok',
        say(`${from.en}; newest price ${ago(s.quotesAsOf, now)}.`, `${from.ar}؛ أحدث سعر ${agoAr(s.quotesAsOf, at)}.`),
        old ? say('The agents stop trading on old prices until they are fresh again.', 'الوكلاء يوقفون التداول على الأسعار القديمة لين تتحدث.') : undefined,
      ),
    );
  }
  const official = officialAnnouncements();
  checks.push(
    !s.agentsCanDecide
      ? made(
          'stocksmart-agents',
          'maai Stocks agents',
          'warn',
          say('No Claude key, so no decisions are made (the desk only watches).', 'ما فيه مفتاح Claude، فما فيه قرارات (المكتب يراقب بس).'),
          say('ANTHROPIC_API_KEY in Render → Environment, or choose the plain rule in maai Stocks → Limits and settings.', 'ANTHROPIC_API_KEY في Render ← Environment، أو اختر القاعدة البسيطة من أسهم معي ← الحدود والإعدادات.'),
        )
      : s.decider === 'rules'
        ? made('stocksmart-agents', 'maai Stocks agents', 'ok', say(`The plain momentum rule decides (chosen in maai Stocks); ${round.en}.`, `قاعدة الزخم البسيطة هي اللي تقرر (مختارة من أسهم معي)؛ ${round.ar}.`))
        : s.agentErrors.length
          ? made(
              'stocksmart-agents',
              'maai Stocks agents',
              'warn',
              say(`Last error — ${s.agentErrors.join('; ')}`, `آخر خطأ — ${s.agentErrors.join('; ')}`),
              say('Usually Claude (credit or a busy moment); see Claude AI above.', 'غالبًا من Claude (رصيد أو زحمة)؛ شوف Claude فوق.'),
            )
          : made(
              'stocksmart-agents',
              'maai Stocks agents',
              'ok',
              say(
                `Technical, news and decision agents working; ${round.en}. Saudi Exchange announcements: ${official.detail}${official.at ? ` (${ago(official.at, now)})` : ''}.`,
                `وكلاء الفني والأخبار والقرار شغالين؛ ${round.ar}. إعلانات تداول السعودية: ${official.detail}${official.at ? ` (${agoAr(official.at, at)})` : ''}.`,
              ),
            ),
  );
  const bot = s.bot;
  const name = 'Broker desktop bot';
  const heard = say(`heard from ${ago(bot.lastSeen, now)}`, `آخر اتصال: ${agoAr(bot.lastSeen, at)}`);
  if (!bot.connected) {
    checks.push(
      made(
        'snb-bot',
        name,
        live ? 'fail' : 'off',
        say('Not connected. Needed only for real money.', 'غير مربوط. تحتاجه للفلوس الحقيقية بس.'),
        say('maai Stocks → Limits and settings → Connect the Broker bot (a key and a signing secret, shown once).', 'أسهم معي ← الحدود والإعدادات ← اربط بوت الوسيط (مفتاح وسر توقيع، يطلعون مرة وحدة).'),
      ),
    );
  } else if (bot.stale) {
    checks.push(
      made(
        'snb-bot',
        name,
        live ? 'fail' : 'warn',
        say(`Not heard from since ${ago(bot.lastSeen, now)}.`, `${heard.ar}، وما رجع بعدها.`),
        say('Start the bot on your computer and keep it awake; real orders wait until it is back.', 'شغّل البوت على كمبيوترك وخله صاحي؛ الأوامر الحقيقية تنتظر لين يرجع.'),
      ),
    );
  } else if (!bot.brokerSession) {
    checks.push(made('snb-bot', name, live ? 'fail' : 'warn', say('Running, but logged out at Broker.', 'شغال، بس طالع من حساب الوسيط.'), say('Log in again on the bot (the OTP comes to your phone).', 'سجّل دخول من جديد في البوت (رمز التحقق يجيك على جوالك).')));
  } else if (bot.practice) {
    checks.push(
      made(
        'snb-bot',
        name,
        live ? 'warn' : 'ok',
        say(`Running in practice mode: it goes through each order and places nothing; ${heard.en}.`, `شغال بوضع التدريب: يمر على كل أمر وما ينفذ شي؛ ${heard.ar}.`),
        live ? say('Trading is LIVE but the bot only practises, so no order reaches Broker.', 'التداول حقيقي لكن البوت يتدرب بس، فما يوصل أي أمر للوسيط.') : undefined,
      ),
    );
  } else {
    checks.push(made('snb-bot', name, 'ok', say(`Running and logged in at Broker; ${heard.en}.`, `شغال ومسجل دخول عند الوسيط؛ ${heard.ar}.`)));
  }
  return checks;
}
