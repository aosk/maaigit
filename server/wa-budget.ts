import type { WhatsAppBudget } from '../shared/types.js';
import { botConnected, queueCommand } from './bot.js';
import { alertBudget } from './notify.js';
import { audit, save, state } from './store.js';
import { dayKey, watchSpend } from './usage.js';

/**
 * A monthly limit on what the AI costs for WhatsApp (the replies written for people, and the WhatsApp summary):
 * told at $10 and at $15; at $25 the AI stops for WhatsApp (the fixed note still goes out, at no cost) until the
 * user agrees, in MAAI, to go up to $30, where it stops for the rest of the month. Starts again each month.
 * The amounts are the estimate MAAI keeps of each request's price, not the invoice.
 */
const BUDGET = { first: 10, second: 15, stop: 25, max: 30 } as const;

const monthOf = (now: Date) => dayKey(now).slice(0, 7);

/** This month's record, started afresh when the month changes. */
function record(now: Date) {
  const month = monthOf(now);
  if (state.waBudget?.month !== month) state.waBudget = { month, told: [] };
  return state.waBudget;
}

/** What the AI cost for WhatsApp this month, in dollars. */
function whatsappSpend(now = new Date()): number {
  const month = monthOf(now);
  return state.usageLog.filter((r) => r.purpose === 'whatsapp' && r.day.startsWith(month)).reduce((sum, r) => sum + (r.cost ?? 0), 0);
}

export function budgetStatus(now = new Date()): WhatsAppBudget {
  const r = record(now);
  const spent = Math.round(whatsappSpend(now) * 100) / 100;
  const cap = r.approved ? BUDGET.max : BUDGET.stop;
  return { month: r.month, spent, ...BUDGET, cap, approved: Boolean(r.approved), paused: spent >= cap, needsApproval: !r.approved && spent >= BUDGET.stop };
}

/** Whether the AI may be asked for WhatsApp now. */
export const whatsappAiAllowed = (now = new Date()): boolean => !budgetStatus(now).paused;

/** The user agrees to go up to the top limit this month. */
export function approveTopLimit(now = new Date()): WhatsAppBudget {
  const r = record(now);
  if (!r.approved) {
    r.approved = new Date(now).toISOString();
    audit(`WhatsApp AI limit raised to $${BUDGET.max} for ${r.month}`, 'You', 'done');
    save();
  }
  return budgetStatus(now);
}

const usd = (n: number) => `$${n.toFixed(2)}`;
/** A dollar amount inside Arabic text, kept left to right. */
const ltr = (n: number) => `\u2066${usd(n)}\u2069`;

/** The user's own WhatsApp, through the device bot, as well as the phones (skipped while the bot is not connected). */
function tellOnWhatsApp(text: string): void {
  const to = state.teamSettings.alertPhone;
  if (to && botConnected()) queueCommand({ kind: 'reply', phone: to, toName: 'MAAI', text: `🤖 MAAI\n${text}`, automatic: true, tag: 'self' });
}

/** After each WhatsApp request: says so once as each limit is passed. */
export async function checkBudget(now = new Date()): Promise<void> {
  const r = record(now);
  const s = budgetStatus(now);
  const steps: { at: number; key: string; ar: string; en: string }[] = [
    { at: BUDGET.first, key: 'first', ar: `استخدام الذكاء الاصطناعي لواتساب وصل ${ltr(s.spent)} هذا الشهر (التنبيه الأول عند ${ltr(BUDGET.first)}).`, en: `WhatsApp AI use reached ${usd(s.spent)} this month (first alert at $${BUDGET.first}).` },
    { at: BUDGET.second, key: 'second', ar: `استخدام الذكاء الاصطناعي لواتساب وصل ${ltr(s.spent)} هذا الشهر (التنبيه الثاني عند ${ltr(BUDGET.second)}). يوقف عند ${ltr(BUDGET.stop)}.`, en: `WhatsApp AI use reached ${usd(s.spent)} this month (second alert at $${BUDGET.second}). It stops at $${BUDGET.stop}.` },
    { at: BUDGET.stop, key: 'stop', ar: `وقف الذكاء الاصطناعي لواتساب: وصل ${ltr(s.spent)} هذا الشهر. الردود الحين بالرسالة الثابتة. تبي ترفع الحد إلى ${ltr(BUDGET.max)}؟ وافق من معي ← الإدارة ← الاستخدام.`, en: `WhatsApp AI stopped at ${usd(s.spent)} this month; replies now use the fixed note. Raise the limit to $${BUDGET.max}? Approve in MAAI → Admin → Usage.` },
    { at: BUDGET.max, key: 'max', ar: `وصل الذكاء الاصطناعي لواتساب الحد الأعلى ${ltr(BUDGET.max)} ووقف لآخر الشهر. الردود بالرسالة الثابتة.`, en: `WhatsApp AI reached the top limit of $${BUDGET.max} and is stopped for the rest of the month; replies use the fixed note.` },
  ];
  for (const step of steps) {
    if (s.spent < step.at || r.told.includes(step.key)) continue;
    if (step.key === 'max' && !r.approved) continue;
    r.told.push(step.key);
    save();
    console.log(`WhatsApp AI budget: ${step.en}`);
    audit(step.en, 'MAAI', 'done');
    tellOnWhatsApp(step.ar);
    await alertBudget(`wa-budget:${r.month}:${step.key}`, (lang) => ({ title: lang === 'ar' ? 'حد واتساب الذكي' : 'WhatsApp AI limit', body: lang === 'ar' ? step.ar : step.en })).catch((error: Error) => console.error('Could not send the budget alert:', error.message));
  }
}

watchSpend((purpose, now) => {
  if (purpose === 'whatsapp') void checkBudget(now).catch((error: Error) => console.error('WhatsApp budget check failed:', error.message));
});
