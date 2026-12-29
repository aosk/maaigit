import { config } from './config.js';
import { keysView } from './keys.js';
import { sections } from '../shared/monitorView.js';
import { nextPrayer } from '../shared/prayer.js';
import type { HealthLevel, PrayerName } from '../shared/types.js';
import type { TradeEvent } from '../shared/trading.js';
import { healthReport } from './health.js';
import { monitorConfigured, monitoring } from './monitor.js';
import { allEvents, state } from './store.js';
import { DESKS, deskConfig, inDesk, type DeskId } from './trading/desk.js';
import { roundRunning, tradingView } from './trading/engine.js';
import { currentQuotes } from './trading/market.js';
import { DAILY_BUDGET_USD, dayKey, spentToday } from './usage.js';

/**
 * What the device bot's screen shows besides the bot itself: the markets, the user's other site, and how MAAI is
 * doing. That screen stands open in a room, so it never holds balances, positions or profit, and only counts the cards
 * that wait. The market agents' own words are here (they can name a trade): the bot leaves them out while its screen
 * is frozen. It is read only: with the device key nothing here can be changed.
 */
export interface Board {
  at: string;
  markets: {
    id: DeskId;
    name: string;
    indexName: string;
    open: boolean;
    label: 'open' | 'closed' | 'weekend' | 'holiday';
    minutesToChange: number;
    /** Whether prices are the simulator's, not a market's. */
    simulated: boolean;
    index?: { value: number; changePct: number; asOf: string };
    mood: string;
    breadth: { up: number; down: number; flat: number };
    reasons: string[];
    gainers: Mover[];
    losers: Mover[];
    asOf?: string;
    agents: DeskAgents;
  }[];
  site: { configured: boolean; ok: boolean; at?: string; groups: { title: string; tiles: { name: string; value: string }[] }[] };
  health: { status: HealthLevel; checks: { id: string; name: string; status: HealthLevel; detail: string }[] };
  /** Where the user is: the next prayer, and how many timed events are left today (never what they are). */
  day: { next: { name: PrayerName; at: string }; events: { left: number; nextAt: string | null } };
  admin: { waiting: number; spentToday: number; dailyBudget: number; requestsToday: number; agents: { name: string; enabled: boolean }[]; keys: { total: number; soon: number; urgent: number }; audit: { today: number; refused: number }; version?: string; startedAt: string };
}
/** Where an agent's step shows on the picture: the route's stops, as in the app's own (AgentOrbit.tsx). */
type Stop = 'technical' | 'news' | 'decision' | 'risk' | 'executor' | 'end';
interface DeskAgents {
  halted: boolean;
  live: boolean;
  running: boolean;
  /** When the next round is due, while the market is open. */
  nextAt?: string;
  main: { id: string; enabled: boolean; failed: boolean }[];
  /** The ones that inform or learn, and whether each has something yet. */
  side: { id: string; on: boolean }[];
  events: { id: number; at: string; stop: Stop; text: string }[];
}
interface Mover {
  name: string;
  changePct: number;
}

const MOVERS = 3;
const EVENTS = 12;
const MAX_TILES = 24;
const SITE_DAYS = 7;

/** The checks' names for the Arabic screen; one not listed keeps its own. */
const NAMES: Record<string, string> = {
  server: 'الخادم', storage: 'حفظ البيانات', render: 'الاستضافة', keys: 'المفاتيح', claude: 'Claude', 'platform-ai': 'مستشار المرفق العدلي', bot: 'بوت الواتساب', replies: 'الردود التلقائية',
  gmail: 'البريد', calendar: 'التقويم', asana: 'أسانا', news: 'الأخبار', push: 'التنبيهات',
  stocksmart: 'أسهمي', 'stocksmart-prices': 'أسعار أسهمي', 'stocksmart-agents': 'وكلاء أسهمي', 'snb-bot': 'بوت الوسيط',
};

/** MAAI's own agents, as the Arabic screen calls them. */
const AGENTS: Record<string, string> = { assistant: 'المساعد', booking: 'الحجز', reminders: 'التذكيرات', messaging: 'الرسائل', planner: 'تخطيط اليوم', device: 'بوت الجهاز' };

function stopOf(e: TradeEvent): Stop | undefined {
  if (e.type === 'executor.heartbeat') return undefined;
  if (e.type === 'order.filled') return 'end';
  return e.actor === 'technical' || e.actor === 'news' || e.actor === 'decision' || e.actor === 'risk' || e.actor === 'executor' ? e.actor : undefined;
}

function deskAgents(st: ReturnType<typeof tradingView>): DeskAgents {
  const lastRound = st.agents.find((a) => a.id === 'technical')?.lastRunAt;
  const side: { id: string; show: boolean; on: boolean }[] = [
    { id: 'calendar', show: true, on: st.calendar.length > 0 },
    { id: 'second', show: st.decider === 'claude', on: st.events.some((e) => e.data?.secondOpinion) },
    { id: 'fundamentals', show: Boolean(st.fundamentals), on: (st.fundamentals?.covered ?? 0) > 0 },
    { id: 'holders', show: st.market === 'sa', on: (st.holders?.covered ?? 0) > 0 },
    { id: 'scoring', show: true, on: st.scorecard.settled + st.scorecard.pending > 0 },
    { id: 'review', show: true, on: Boolean(st.review) },
    { id: 'shariah', show: st.market === 'us', on: Boolean(st.shariah?.checkedAt) },
  ];
  return {
    halted: st.halted,
    live: st.mode === 'live',
    running: roundRunning(),
    ...(st.clock.open && lastRound ? { nextAt: new Date(Date.parse(lastRound) + st.limits.cycleMinutes * 60_000).toISOString() } : {}),
    main: st.agents.map((a) => ({ id: a.id, enabled: a.enabled, failed: Boolean(a.lastError) })),
    side: side.filter((a) => a.show).map(({ id, on }) => ({ id, on })),
    events: st.events
      .flatMap((e) => {
        const stop = stopOf(e);
        return stop ? [{ id: e.id, at: e.ts, stop, text: e.text.slice(0, 300) }] : [];
      })
      .slice(-EVENTS),
  };
}

function market(id: DeskId): Board['markets'][number] {
  return inDesk(id, () => {
    const view = tradingView();
    const { pulse, clock, universe, indexName, quotesSource, quotesAsOf } = view;
    const quotes = currentQuotes();
    const moves = universe
      .flatMap((i) => {
        const q = quotes.get(i.symbol);
        return q && q.prevClose > 0 ? [{ name: i.nameAr, changePct: Math.round((q.price / q.prevClose - 1) * 10_000) / 100 }] : [];
      })
      .sort((a, b) => b.changePct - a.changePct);
    return {
      id,
      name: deskConfig().marketAr,
      indexName: indexName.ar,
      open: clock.open,
      label: clock.label,
      minutesToChange: clock.minutesToChange,
      simulated: quotesSource === 'sim',
      ...(pulse.index ? { index: { value: pulse.index.value, changePct: pulse.index.changePct, asOf: pulse.index.asOf } } : {}),
      mood: pulse.mood,
      breadth: { up: pulse.breadth.up, down: pulse.breadth.down, flat: pulse.breadth.flat },
      reasons: pulse.reasons.slice(0, 2),
      gainers: moves.filter((m) => m.changePct > 0).slice(0, MOVERS),
      losers: moves.filter((m) => m.changePct < 0).slice(-MOVERS).reverse(),
      asOf: quotesAsOf,
      agents: deskAgents(view),
    };
  });
}

/** The other site's single numbers. Its lists of rows stay in the app: they may name people. */
async function site(): Promise<Board['site']> {
  if (!monitorConfigured()) return { configured: false, ok: false, groups: [] };
  const result = await monitoring(SITE_DAYS);
  if (!result.ok) return { configured: true, ok: false, groups: [] };
  let left = MAX_TILES;
  const groups = sections(result.data, '')
    .map((s) => ({ title: s.title, tiles: s.tiles.slice(0, (left -= s.tiles.length) >= 0 ? undefined : Math.max(0, left + s.tiles.length)) }))
    .filter((g) => g.tiles.length);
  return { configured: true, ok: true, at: result.fetchedAt, groups };
}

export async function board(now = new Date()): Promise<Board> {
  const health = healthReport(true);
  const today = dayKey(now);
  const keys = keysView(now);
  const log = state.audit.filter((e) => dayKey(new Date(e.at)) === today);
  const prayer = nextPrayer(now, config.latitude, config.longitude);
  const ahead = allEvents()
    .filter((e) => !e.demo && !e.allDay && Date.parse(e.start) > now.getTime() && dayKey(new Date(e.start)) === today)
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  return {
    at: now.toISOString(),
    markets: DESKS.map(market),
    site: await site(),
    day: { next: { name: prayer.name, at: prayer.time.toISOString() }, events: { left: ahead.length, nextAt: ahead[0]?.start ?? null } },
    health: { status: health.status, checks: health.checks.map((c) => ({ id: c.id, name: NAMES[c.id] ?? c.name, status: c.status, detail: c.ar?.detail ?? c.detail })) },
    admin: {
      waiting: state.proposals.filter((p) => p.status === 'pending').length,
      spentToday: Math.round(spentToday(now) * 100) / 100,
      dailyBudget: DAILY_BUDGET_USD,
      requestsToday: state.usageLog.filter((r) => r.day === today).reduce((n, r) => n + r.requests, 0),
      agents: state.agents.map((a) => ({ name: AGENTS[a.id] ?? a.name, enabled: a.enabled })),
      // Counts only: which key, and what a log entry says, stay in the admin portal.
      keys: { total: keys.length, soon: keys.filter((k) => k.level === 'medium').length, urgent: keys.filter((k) => k.level === 'high').length },
      audit: { today: log.length, refused: log.filter((e) => e.outcome === 'blocked' || e.outcome === 'error').length },
      version: health.version,
      startedAt: health.startedAt,
    },
  };
}
