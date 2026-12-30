import { Router } from 'express';
import type { AdminOverview, BotOverview } from '../../shared/types.js';
import { answerLaptop, botStatus, createKey, queueCommand, revokeKey, setOrderPhone } from '../bot.js';
import { orderLaptop } from '../laptop.js';
import { lockOrders, setOrderPin } from '../remote.js';
import { healthReport } from '../health.js';
import { allEvents, audit, state } from '../store.js';
import { status } from '../status.js';
import { recentUsage } from '../usage.js';
import { approveTopLimit, budgetStatus } from '../wa-budget.js';
import { cloudUsage } from '../anthropic-usage.js';
import { renderUsage } from '../render-usage.js';
import { KeyInputError, addKey, keysView, removeKey, updateKey } from '../keys.js';
import { normalizePhone } from '../teams.js';
import { HttpError, find, wrap } from './http.js';

export const admin = Router();

admin.get('/admin', (_req, res) => {
  const approved = state.proposals.filter((p) => p.status === 'approved').length;
  const cancelled = state.proposals.filter((p) => p.status === 'cancelled').length;
  const overview: AdminOverview = {
    counts: {
      events: allEvents().length,
      reminders: state.reminders.length,
      proposals: state.proposals.length,
      approved,
      cancelled,
      drafts: state.drafts,
      chats: state.conversations.reduce((n, c) => n + c.turns.filter((t) => t.role === 'user').length, 0),
    },
    approvalRate: approved + cancelled ? approved / (approved + cancelled) : null,
    agents: state.agents,
    audit: state.audit.slice(0, 50),
    status: status(),
    usage: state.usage,
    usageLog: recentUsage(30),
    whatsappBudget: budgetStatus(),
  };
  res.json(overview);
});

/** The user agrees to let the WhatsApp AI go on to the top limit this month. */
admin.post('/admin/whatsapp-budget/approve', (_req, res) => res.json(approveTopLimit()));

/** What Anthropic reports for the key MAAI uses: rate limits, and tokens and cost when an Admin API key is available. */
admin.get('/admin/cloud', wrap(async (req, res) => res.json(await cloudUsage({ force: req.query.refresh === '1' }))));

/** Render, where MAAI runs: this machine now, and with RENDER_API_KEY every service's monthly cost and this one's traffic. */
admin.get('/admin/render', wrap(async (req, res) => res.json(await renderUsage({ force: req.query.refresh === '1' }))));

// ---------- API keys: names and expiry dates only, never a key ----------

const keyError = (error: unknown) => (error instanceof KeyInputError ? new HttpError(400, error.message) : error);
admin.get('/admin/keys', (_req, res) => res.json(keysView()));
admin.post('/admin/keys', (req, res) => {
  try {
    const entry = addKey(req.body ?? {});
    audit(`Key reminder added: ${entry.name}`, 'Admin', 'done');
    res.status(201).json(keysView());
  } catch (error) {
    throw keyError(error);
  }
});
admin.put('/admin/keys/:id', (req, res) => {
  try {
    const entry = updateKey(req.params.id, req.body ?? {});
    if (req.body?.renewed) audit(`Key renewed: ${entry.name}${entry.expiresOn ? ` (now expires ${entry.expiresOn})` : ''}`, 'Admin', 'done');
    res.json(keysView());
  } catch (error) {
    throw keyError(error);
  }
});
admin.delete('/admin/keys/:id', (req, res) => {
  try {
    removeKey(req.params.id);
    res.json(keysView());
  } catch (error) {
    throw keyError(error);
  }
});

admin.patch('/admin/agents/:id', (req, res) => {
  const agent = find(state.agents, req.params.id);
  if (typeof req.body?.enabled !== 'boolean') throw new HttpError(400, 'Say whether to turn it on or off.');
  agent.enabled = req.body.enabled;
  audit(`${agent.name} agent turned ${agent.enabled ? 'on' : 'off'}`, 'Admin', 'done');
  res.json(agent);
});

// ---------- The device bot ----------

const botOverview = (): BotOverview => ({ status: botStatus(), commands: [...state.bot.commands].reverse().slice(0, 30) });

admin.get('/admin/bot', (_req, res) => res.json(botOverview()));

/** A new device key, shown this once. Any older key stops working. */
admin.post('/admin/bot/key', (_req, res) => res.status(201).json({ key: createKey(), ...botOverview() }));

admin.delete('/admin/bot/key', (_req, res) => {
  revokeKey();
  res.json(botOverview());
});

/** How MAAI answers new WhatsApp messages by itself: smart (an AI first reply), fixed (the fixed note), or off. */
admin.patch('/admin/bot/mode', (req, res) => {
  const mode = req.body?.mode;
  if (mode !== 'smart' && mode !== 'fixed' && mode !== 'off') throw new HttpError(400, 'Choose smart, fixed or off.');
  state.replyMode = mode;
  audit(`Automatic WhatsApp replies set to ${mode}`, 'User', 'done');
  res.json(botOverview());
});

/** How the automatic replies treat people the user knows, and the numbers never answered automatically. */
admin.patch('/admin/bot/reply-rules', (req, res) => {
  const body = (req.body ?? {}) as { knowContacts?: unknown; shareBusy?: unknown; answerNew?: unknown; booking?: unknown; quiet?: unknown };
  const rules = { ...state.replyRules };
  if (typeof body.knowContacts === 'boolean') rules.knowContacts = body.knowContacts;
  if (typeof body.shareBusy === 'boolean') rules.shareBusy = body.shareBusy;
  if (typeof body.answerNew === 'boolean') rules.answerNew = body.answerNew;
  if (body.booking !== undefined) {
    if (body.booking !== 'ask' && body.booking !== 'hours' && body.booking !== 'any') throw new HttpError(400, 'Choose ask, hours or any.');
    rules.booking = body.booking;
  }
  if (body.quiet !== undefined) {
    if (!Array.isArray(body.quiet) || body.quiet.length > 200) throw new HttpError(400, 'Send the numbers as a list (200 at most).');
    const numbers = body.quiet.map((x) => normalizePhone(x));
    if (numbers.some((x) => !x)) throw new HttpError(400, 'One of the numbers does not look right.');
    rules.quiet = [...new Set(numbers as string[])];
  }
  state.replyRules = rules;
  audit(`Automatic reply rules changed (${rules.quiet.length} number(s) never answered automatically)`, 'User', 'done');
  res.json(botOverview());
});

/** How long MAAI waits for someone to stop writing before it answers their messages once (0 = each at once). */
admin.patch('/admin/bot/reply-wait', (req, res) => {
  const seconds = req.body?.seconds;
  if (![0, 30, 45, 60].includes(seconds)) throw new HttpError(400, 'Choose 0, 30, 45 or 60 seconds.');
  state.replyWaitSeconds = seconds;
  audit(`WhatsApp reply wait set to ${seconds} seconds`, 'User', 'done');
  res.json(botOverview());
});

/** Starts the bot on the user's computer again (WhatsApp stays linked); it also takes the newest version then. */
admin.post('/admin/bot/restart', (_req, res) => {
  try {
    queueCommand({ kind: 'restart', text: 'Restart the bot' });
  } catch (error) {
    throw new HttpError(409, (error as Error).message);
  }
  audit('Asked the device bot to restart', 'User', 'done');
  res.json(botOverview());
});

/** An order the user typed for their laptop. What came of it comes back in the list of commands. */
admin.post('/admin/bot/ultron', wrap(async (req, res) => {
  try {
    await orderLaptop(req.body?.text);
  } catch (error) {
    throw new HttpError(409, (error as Error).message);
  }
  audit('Sent an order to the laptop', 'User', 'done');
  res.json(botOverview());
}));

/** Yes or no to an order that closes a program there. */
admin.post('/admin/bot/ultron/:id', (req, res) => {
  try {
    answerLaptop(req.params.id, req.body?.yes === true);
  } catch (error) {
    throw new HttpError(409, (error as Error).message);
  }
  audit(req.body?.yes === true ? 'Approved an order to the laptop' : 'Cancelled an order to the laptop', 'User', req.body?.yes === true ? 'approved' : 'cancelled');
  res.json(botOverview());
});

/** The user's own second WhatsApp number, whose private messages are orders for the assistant ("" to stop). */
admin.put('/admin/bot/order-phone', (req, res) => {
  try {
    setOrderPhone(req.body?.phone);
  } catch (error) {
    throw new HttpError(400, (error as Error).message);
  }
  audit(state.bot.orderPhone ? `WhatsApp order number set to +${state.bot.orderPhone}` : 'WhatsApp orders switched off', 'User', 'done');
  res.json(botOverview());
});

/** The PIN for approving cards from the order number on WhatsApp ("" removes it). Only its hash is kept. */
admin.put('/admin/bot/order-pin', wrap(async (req, res) => {
  try {
    await setOrderPin(req.body?.pin);
  } catch (error) {
    throw new HttpError(400, (error as Error).message);
  }
  audit(state.bot.orderPin ? 'WhatsApp approval PIN set' : 'WhatsApp approval PIN removed', 'User', 'done');
  res.json(botOverview());
}));

/** Locks the order number now: questions and orders from it wait for the PIN again. */
admin.post('/admin/bot/order-lock', (_req, res) => {
  lockOrders();
  audit('Order number locked from the app', 'User', 'done');
  res.json(botOverview());
});

/** How every part of MAAI is doing (reads what the server already knows; calls nothing outside). */
admin.get('/admin/health', (_req, res) => res.json(healthReport()));

/** How long a Face ID device stays open without being used before it asks for Face ID again. */
const LOCK_CHOICES = [5, 15, 30, 60, 240, 1440];
admin.put('/security/lock', (req, res) => {
  const minutes = Number(req.body?.minutes);
  if (!LOCK_CHOICES.includes(minutes)) throw new HttpError(400, `Choose one of ${LOCK_CHOICES.join(', ')} minutes.`);
  state.lockMinutes = minutes;
  audit(`Face ID lock set to ${minutes} minutes`, 'User', 'done');
  res.json({ minutes });
});
