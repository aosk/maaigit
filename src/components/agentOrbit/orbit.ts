import type { TradeEvent } from '../../../shared/trading';

export type Group = 'read' | 'decide' | 'guard' | 'exec' | 'learn';
/** The app's own colours, one per kind of work. */
const COLOR: Record<Group, string> = { read: 'tech', decide: 'task', guard: 'mail', exec: 'chat', learn: 'reminder' };
export const ink = (g: Group) => `var(--c-${COLOR[g]})`;
export const soft = (g: Group) => `var(--c-${COLOR[g]}-soft)`;

export const CX = 178;
export const CY = 270;
export const RI = 82;
export const RO = 140;
export const at = (deg: number, r: number) => ({ x: CX + r * Math.cos((deg * Math.PI) / 180), y: CY + r * Math.sin((deg * Math.PI) / 180) });

/** The stops of the route, in order; `start` and `end` are the two capsules. */
export type Stop = 'start' | 'technical' | 'news' | 'decision' | 'risk' | 'executor' | 'end';
export const STAGE: Record<Stop, number> = { start: 0, technical: 1, news: 1, decision: 2, risk: 3, executor: 4, end: 5 };
export const STAGE_GROUP: Group[] = ['read', 'read', 'decide', 'guard', 'exec', 'exec'];
export const MAIN: { id: Exclude<Stop, 'start' | 'end'>; group: Group; x: number; y: number }[] = [
  { id: 'technical', group: 'read', ...at(-135, RI) },
  { id: 'news', group: 'read', ...at(-45, RI) },
  { id: 'decision', group: 'decide', ...at(45, RI) },
  { id: 'risk', group: 'guard', ...at(135, RI) },
  { id: 'executor', group: 'exec', x: CX, y: CY + RO },
];
const P = (id: string) => {
  const m = MAIN.find((n) => n.id === id)!;
  return `${m.x.toFixed(1)} ${m.y.toFixed(1)}`;
};
export const ROUTE = `M${CX} 56L${P('news')}L${CX} ${CY}L${P('decision')}A${RI} ${RI} 0 0 1 ${P('risk')}L${P('executor')}L${CX} 474`;
export const ROUTE_2 = `M${CX} 56L${P('technical')}L${CX} ${CY}`;
/** Where an order's light leaves the ring: from the risk gate down to the executor and on to the broker. */
export const EXIT = `M${P('risk')}L${P('executor')}L${CX} 474`;
/** Where the order's light waits on the inner ring (degrees, clockwise): at the decision and the risk gate; elsewhere it circles. */
export const RING_AT: Partial<Record<Stop, number>> = { decision: 45, risk: 135 };
/** The reading agents' lights: from the market through the agent and «معي» to the decision, where what they read meets. */
export const READ_PATH = { technical: `M${CX} 56L${P('technical')}L${CX} ${CY}L${P('decision')}`, news: `M${CX} 56L${P('news')}L${CX} ${CY}L${P('decision')}` } as const;
export const SVG_NS = 'http://www.w3.org/2000/svg';

/** Where an event shows on the route. */
export function stopOf(e: TradeEvent): Stop | undefined {
  if (e.actor === 'executor') return e.type === 'order.filled' ? 'end' : e.type === 'executor.heartbeat' ? undefined : 'executor';
  if (e.actor === 'technical' || e.actor === 'news' || e.actor === 'decision' || e.actor === 'risk') return e.actor;
  return undefined;
}

/** YYYY-MM-DD in Riyadh, the day the desks count "today" by. */
export const riyadhDay = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

export const reducedMotion = () => document.documentElement.dataset.motion === 'reduce' || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
