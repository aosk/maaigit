import type { TradeStyle } from '../../shared/trading.js';
import { STYLES, styleNow } from '../trading/style.js';
import { shadowSummary } from '../trading/shadow.js';
import { Router } from 'express';
import type { AgentId, TradeLimits } from '../../shared/trading.js';
import { askAgents } from '../trading/agents.js';
import { endCaution, round, tradingView } from '../trading/engine.js';
import { roundsOf } from '../trading/archive.js';
import { botStale, createBotKey, halt, resolveUnknown, resume, revokeBotKey, setMode } from '../trading/executor.js';
import { emit, eventsSince, onTradeEvent, saveTrading, trading } from '../trading/store.js';
import { marketClock, UNIVERSE } from '../trading/tadawul.js';
import { HttpError, lang, text, wrap } from './http.js';
import { deskConfig, inDesk } from '../trading/desk.js';
import { weeklyReview } from '../trading/review.js';
import { rebaseBenchmark, runReplay } from '../trading/replay.js';
import { shariahRound } from '../trading/shariah.js';

/**
 * StockSmart for the signed-in user: the state for the first paint, the live stream of the log, and the controls.
 * Stopping is one tap; starting again, going live and changing the limits are the user's alone and always logged.
 */
export const tradingRoutes = Router();

/** `?market=us` works on the US desk; anything else on Tadawul (see trading/desk.ts). */
tradingRoutes.use('/trading', (req, _res, next) => inDesk(req.query.market === 'us' ? 'us' : req.query.market === 'crypto' ? 'crypto' : 'sa', next));

tradingRoutes.get('/trading', (_req, res) => res.json(tradingView()));

/** The log as it happens (Server-Sent Events). Resumes from the last event the browser saw, so a dropped line loses nothing. */
const streams = new Map<string, number>();
/** Most live streams one address may hold open (a phone and a computer, with a few reconnecting). */
const MAX_STREAMS = 12;

tradingRoutes.get('/trading/stream', (req, res) => {
  const who = req.ip ?? '';
  if ((streams.get(who) ?? 0) >= MAX_STREAMS) return void res.status(429).json({ error: 'Too many live streams open from this address.' });
  streams.set(who, (streams.get(who) ?? 0) + 1);
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  const since = Number(req.get('last-event-id') ?? req.query.since ?? 0);
  const send = (e: { id: number }) => res.write(`id: ${e.id}\nevent: trade\ndata: ${JSON.stringify(e)}\n\n`);
  res.write('retry: 5000\n\n');
  for (const e of Number.isFinite(since) && since > 0 ? eventsSince(since).slice(-200) : []) send(e);
  const off = onTradeEvent(send);
  const keepAlive = setInterval(() => res.write(': ok\n\n'), 25_000);
  req.on('close', () => {
    off();
    clearInterval(keepAlive);
    const left = (streams.get(who) ?? 1) - 1;
    if (left > 0) streams.set(who, left);
    else streams.delete(who);
  });
});

tradingRoutes.post('/trading/halt', (req, res) => {
  halt(text(req.body?.reason, 200) || 'أوقفته أنت', 'user');
  saveTrading();
  res.json(tradingView());
});

tradingRoutes.post('/trading/resume', (_req, res) => {
  if (!resume()) throw new HttpError(409, 'An order\'s status at Broker is unknown: check it in the Broker app and say whether it was executed first.');
  saveTrading();
  res.json(tradingView());
});

/** Real money needs the desktop bot connected and logged in at Broker, and the word LIVE typed to confirm. */
tradingRoutes.post('/trading/mode', (req, res) => {
  const mode = req.body?.mode;
  if (mode === 'paper') setMode('paper', 'user', 'رجعت للوضع التجريبي');
  else if (mode === 'live') {
    if (!deskConfig().liveAllowed) throw new HttpError(409, 'This market is paper only: no broker is connected for it yet.');
    if (req.body?.confirm !== 'LIVE') throw new HttpError(400, 'Type LIVE to confirm trading with real money.');
    if (!trading.bot.keyHash) throw new HttpError(409, 'Connect the Broker desktop bot first.');
    if (botStale()) throw new HttpError(409, 'The Broker desktop bot is not running.');
    if (!trading.bot.brokerSession) throw new HttpError(409, 'The Broker desktop bot is not logged in at Broker.');
    setMode('live', 'user', 'بدأ التداول الحقيقي عبر بوت Broker');
  } else throw new HttpError(400, 'mode is paper or live');
  saveTrading();
  res.json(tradingView());
});

/** Each limit within a sensible range; every change is logged with what it was. */
const RANGES: Record<keyof TradeLimits, [number, number]> = {
  capital: [1_000, 10_000_000],
  maxOrder: [100, 1_000_000],
  maxPerSymbolPct: [1, 100],
  maxPerSectorPct: [1, 100],
  maxOrdersPerDay: [1, 100],
  dailyLossPct: [0.1, 20],
  cycleMinutes: [5, 120],
};

tradingRoutes.put('/trading/limits', (req, res) => {
  // Check every value first, so a refused change leaves the limits as they were.
  const next: Partial<TradeLimits> = {};
  for (const [key, [min, max]] of Object.entries(RANGES) as [keyof TradeLimits, [number, number]][]) {
    const value = req.body?.[key];
    if (value === undefined) continue;
    // Only a real number or a numeric string: Number([5000]) is 5000, and an array or object must not pass for one.
    const n = typeof value === 'number' || (typeof value === 'string' && value.trim() !== '') ? Number(value) : NaN;
    if (!Number.isFinite(n) || n < min || n > max) throw new HttpError(400, `${key} must be between ${min} and ${max}.`);
    next[key] = n;
  }
  // Paper money follows the capital: the difference is added to (or taken from) the paper cash, so the desk can use
  // the new amount even while it holds positions, and the profit so far is unchanged. It cannot take away money that
  // is already invested.
  const paper = trading.books.paper;
  const delta = next.capital !== undefined ? next.capital - trading.limits.capital : 0;
  const reserved = trading.orders.filter((o) => o.mode === 'paper' && o.side === 'buy' && ['queued', 'sent', 'partial'].includes(o.status)).reduce((sum, o) => sum + (o.qty - o.filledQty) * o.limitPrice, 0);
  if (delta < 0 && paper.cash - reserved + delta < 0) {
    const least = Math.ceil(trading.limits.capital - (paper.cash - reserved));
    throw new HttpError(409, `That much is invested already: choose at least ${least}, or sell first.`);
  }
  const changes: string[] = [];
  for (const [key, n] of Object.entries(next) as [keyof TradeLimits, number][]) {
    if (trading.limits[key] !== n) {
      changes.push(`${key}: ${trading.limits[key]} → ${n}`);
      trading.limits[key] = n;
    }
  }
  if (delta) {
    paper.cash = Math.round((paper.cash + delta) * 100) / 100;
    paper.dayStart.value = Math.round((paper.dayStart.value + delta) * 100) / 100;
    if (trading.mode === 'paper') rebaseBenchmark(delta);
  }
  if (changes.length) emit('system.limits', 'user', `غيّرت الحدود: ${changes.join(' · ')}${delta ? ` · الكاش التجريبي ${delta > 0 ? 'زاد' : 'نقص'} ${deskConfig().money(Math.abs(delta))}` : ''}`);
  saveTrading();
  res.json(tradingView());
});

/** A standing instruction to the agents ("no banks today"). */
tradingRoutes.post('/trading/directives', (req, res) => {
  const said = text(req.body?.text, 300);
  if (!said) throw new HttpError(400, 'Write the instruction.');
  if (trading.directives.length >= 20) throw new HttpError(400, 'At most 20 instructions. Remove one first.');
  trading.directives.push({ id: `dir_${Date.now().toString(36)}`, text: said, at: new Date().toISOString() });
  emit('user.directive', 'user', `توجيه جديد: ${said}`);
  saveTrading();
  res.json(tradingView());
});

tradingRoutes.delete('/trading/directives/:id', (req, res) => {
  const gone = trading.directives.find((d) => d.id === req.params.id);
  if (!gone) throw new HttpError(404, 'Not found');
  trading.directives = trading.directives.filter((d) => d !== gone);
  emit('user.directive', 'user', `ألغيت التوجيه: ${gone.text}`);
  saveTrading();
  res.json(tradingView());
});

/** Stocks or sectors the agents must leave alone (the risk gate refuses them). */
tradingRoutes.put('/trading/excluded', (req, res) => {
  const list: unknown = req.body?.excluded;
  if (!Array.isArray(list)) throw new HttpError(400, 'excluded is a list');
  const allowed = new Set([...UNIVERSE.map((i) => i.symbol), ...UNIVERSE.map((i) => i.sector)]);
  trading.excluded = [...new Set(list.filter((x): x is string => typeof x === 'string' && allowed.has(x)))];
  emit('user.directive', 'user', trading.excluded.length ? `استبعدت: ${trading.excluded.join('، ')}` : 'ما فيه استبعاد');
  saveTrading();
  res.json(tradingView());
});

const AGENTS: AgentId[] = ['technical', 'news', 'decision'];

tradingRoutes.post('/trading/agents/:id', (req, res) => {
  const id = req.params.id as AgentId;
  if (!AGENTS.includes(id)) throw new HttpError(404, 'Not found');
  const enabled = req.body?.enabled === true;
  trading.agents[id] = { ...trading.agents[id], enabled };
  emit('system.limits', 'user', `${enabled ? 'شغّلت' : 'أوقفت'} وكيل ${id === 'technical' ? 'التحليل الفني' : id === 'news' ? 'الأخبار' : 'القرار'}`);
  saveTrading();
  res.json(tradingView());
});

tradingRoutes.post('/trading/ask', wrap(async (req, res) => {
  const question = text(req.body?.question, 500);
  if (!question) throw new HttpError(400, 'Write your question.');
  res.json({ answer: await askAgents(question, lang(req.body?.lang)) });
}));

/** A round now, without waiting for the next one (only while the market is open and trading is on). */
/** Replays the plain rule over about two years of daily prices (the user asked: it reads a lot of history). */
tradingRoutes.post('/trading/replay', wrap(async (_req, res) => {
  try {
    await runReplay(new Date());
  } catch (error) {
    throw new HttpError(502, (error as Error).message);
  }
  res.json(tradingView());
}));

/** The week's review now, whatever the day (the user asked). */
tradingRoutes.post('/trading/review', wrap(async (_req, res) => {
  await weeklyReview(new Date(), true);
  res.json(tradingView());
}));

/** The US list's Shariah check now (the user asked). */
tradingRoutes.post('/trading/shariah/check', wrap(async (_req, res) => {
  if (deskConfig().id !== 'us') throw new HttpError(409, 'The Shariah check is for the US list.');
  await shariahRound(new Date(), true);
  res.json(tradingView());
}));

tradingRoutes.post('/trading/round', wrap(async (_req, res) => {
  if (!marketClock(new Date()).open) throw new HttpError(409, 'The market is closed.');
  if (trading.halted) throw new HttpError(409, 'Trading is halted.');
  await round();
  res.json(tradingView());
}));

/** Who decides each round: Claude, or the plain rule. Chosen here only, never switched to on its own. */
tradingRoutes.put('/trading/decider', (req, res) => {
  const decider = req.body?.decider;
  if (decider !== 'claude' && decider !== 'rules') throw new HttpError(400, 'decider is claude or rules');
  if (trading.decider !== decider) {
    trading.decider = decider;
    emit('system.limits', 'user', decider === 'rules' ? 'القرار صار بالقاعدة البسيطة (بدون Claude)' : 'القرار صار بـ Claude');
    saveTrading();
  }
  res.json(tradingView());
});

/** Caution mode: ended now by the user, or whether it may turn on by itself. */
tradingRoutes.post('/trading/caution/end', (_req, res) => {
  endCaution('user');
  res.json(tradingView());
});
tradingRoutes.put('/trading/caution-auto', (req, res) => {
  if (typeof req.body?.on !== 'boolean') throw new HttpError(400, 'on is true or false');
  if (trading.cautionAuto !== req.body.on) {
    trading.cautionAuto = req.body.on;
    emit('system.limits', 'user', req.body.on ? 'وضع الحذر التلقائي: مفعّل' : 'وضع الحذر التلقائي: موقوف');
    saveTrading();
  }
  res.json(tradingView());
});

/** How boldly this desk trades: conservative, balanced or aggressive (see server/trading/style.ts). */
tradingRoutes.put('/trading/style', (req, res) => {
  const style = req.body?.style as TradeStyle;
  if (!STYLES.includes(style)) throw new HttpError(400, `style is one of ${STYLES.join(', ')}`);
  if (styleNow() !== style) {
    trading.style = style;
    emit('system.limits', 'user', `أسلوب التداول: ${{ conservative: 'متحفظ', balanced: 'متوازن', aggressive: 'جريء' }[style]}`);
    saveTrading();
  }
  res.json(tradingView());
});

/** The cheaper model's trial on this desk (see server/trading/shadow.ts). */
tradingRoutes.get('/trading/shadow', (_req, res) => {
  res.json(shadowSummary());
});

/** The user checked Broker about an order whose status was unknown: executed or not. */
tradingRoutes.post('/trading/orders/:id/resolve', (req, res) => {
  const executed = req.body?.executed;
  if (typeof executed !== 'boolean') throw new HttpError(400, 'executed is true or false');
  if (!resolveUnknown(String(req.params.id), executed)) throw new HttpError(404, 'No order with an unknown status by that id.');
  res.json(tradingView());
});

/** Every round of a day as archived (inputs, the decision step's exact input and output, verdicts), for review. */
tradingRoutes.get('/trading/rounds', (req, res) => {
  const day = typeof req.query.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.day) ? req.query.day : new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);
  res.json({ day, rounds: roundsOf(day) });
});

/** The desktop bot's key and signing secret, shown once. A new one stops the old. */
tradingRoutes.post('/trading/bot/key', (_req, res) => {
  // The Broker desktop bot trades on Tadawul only.
  if (!deskConfig().saudi) throw new HttpError(409, 'The Broker bot is for Tadawul only.');
  res.json(createBotKey());
});
tradingRoutes.delete('/trading/bot/key', (_req, res) => {
  revokeBotKey();
  saveTrading();
  res.json(tradingView());
});
