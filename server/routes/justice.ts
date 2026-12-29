import express, { Router, type RequestHandler } from 'express';
import type { JusticeView } from '../../shared/types.js';
import { botOnline } from '../bot.js';
import { askReady, askSpend, otherUse, tryOther } from '../justice/ask.js';
import { filesStatus, installSkill, installZip } from '../justice/files.js';
import { kbStatus } from '../justice/search.js';
import { JusticeInputError, addPerson, endSessions, isActive, removePerson, updatePerson } from '../justice/people.js';
import { azureModels, models, provider } from '../justice/provider.js';
import { audit, save, state } from '../store.js';
import { normalizePhone } from '../teams.js';
import { whatsappConfigured } from '../whatsapp.js';
import { HttpError, wrap } from './http.js';

/** «منصاتي» → the justice platform: who may enter the justice platform, and its settings. Behind MAAI's own sign-in like everything under /api. */
export const justiceAdmin = Router();

function view(): JusticeView {
  const j = state.justice;
  const key = provider();
  const used = otherUse();
  const saved = new Set((state.contacts ?? []).map((c) => normalizePhone(c.phone)));
  return {
    open: j.open,
    sessionHours: j.sessionHours,
    people: j.people.map((p) => ({ ...p, inContacts: saved.has(p.phone), active: isActive(p) })),
    log: j.log,
    ask: { perDay: j.ask.perDay, monthlyUsd: j.ask.monthlyUsd, spent: askSpend(), ready: askReady(), model: j.ask.model,
      ...(key ? { provider: { name: key.name, problem: key.problem, typed: key.typed, suggested: key.suggested } } : {}),
      ...(key?.azure ? { choices: azureModels } : {}),
      otherDailyUsd: j.ask.otherDailyUsd,
      other: { questions: used.questions, tokens: used.input + used.output, usd: used.usd, dayUsd: used.dayUsd },
      otherFailure: j.ask.otherFailure },
    channel: { botOnline: botOnline(), twilio: whatsappConfigured, ...(j.lastFailure ? { lastFailure: j.lastFailure } : {}) },
    files: filesStatus(),
    skill: kbStatus(),
  };
}

/** Does the change, then answers with the whole section as it now is. */
const change = (fn: (req: express.Request) => void): RequestHandler =>
  wrap((req, res) => {
    try {
      fn(req);
    } catch (error) {
      if (error instanceof JusticeInputError) throw new HttpError(400, error.message);
      throw error;
    }
    res.json(view());
  });

const between = (value: unknown, min: number, max: number, what: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw new JusticeInputError(`${what}: a number from ${min} to ${max}.`);
  return value;
};

justiceAdmin.get('/admin/justice', (_req, res) => res.json(view()));

justiceAdmin.patch('/admin/justice', change((req) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  // Checked first, so a wrong value changes nothing.
  const perDay = b.perDay === undefined ? undefined : Math.round(between(b.perDay, 0, 500, 'Questions a day'));
  const monthlyUsd = b.monthlyUsd === undefined ? undefined : between(b.monthlyUsd, 0, 100, 'Monthly limit in dollars');
  const otherDailyUsd = b.otherDailyUsd === undefined ? undefined : between(b.otherDailyUsd, 0, 100, 'Daily limit in dollars');
  if (typeof b.open === 'boolean' && b.open !== state.justice.open) {
    state.justice.open = b.open;
    audit(`Justice platform ${b.open ? 'opened' : 'closed'}`, 'You', 'done');
  }
  if (perDay !== undefined || monthlyUsd !== undefined || otherDailyUsd !== undefined) {
    if (otherDailyUsd !== undefined) state.justice.ask.otherDailyUsd = otherDailyUsd;
    if (perDay !== undefined) state.justice.ask.perDay = perDay;
    if (monthlyUsd !== undefined) state.justice.ask.monthlyUsd = monthlyUsd;
    audit(`Platform assistant limits: ${state.justice.ask.perDay} questions a day each, $${state.justice.ask.monthlyUsd} a month for Claude, $${state.justice.ask.otherDailyUsd} a day for another model`, 'You', 'done');
  }
  save();
}));

/** The models JUSTICE_AI_KEY offers. */
justiceAdmin.get('/admin/justice/models', wrap(async (_req, res) => {
  res.json({ models: await models().catch((error: Error) => { throw new HttpError(502, error.message); }) });
}));

/** Who answers «مستشار المرفق العدلي»: another company's model, tried with a small question before it is kept, or Claude (empty). */
justiceAdmin.put('/admin/justice/answerer', wrap(async (req, res) => {
  const asked = (req.body as { model?: unknown } | null)?.model;
  const model = typeof asked === 'string' ? asked.trim() : '';
  if ((asked !== '' && !model) || model.length > 120) throw new HttpError(400, 'Choose a model.');
  if (model) await tryOther(model).catch((error: Error) => { throw new HttpError(502, `Not changed. ${error.message}`); });
  if (model) state.justice.ask.model = model;
  else delete state.justice.ask.model;
  delete state.justice.ask.otherFailure;
  audit(`Platform assistant answered by ${model ? `${model} (${provider()?.name})` : 'Claude'}`, 'You', 'done');
  save();
  res.json(view());
}));

justiceAdmin.post('/admin/justice/people', change((req) => audit(`Platform access given to ${addPerson(req.body ?? {}).name}`, 'You', 'done')));
justiceAdmin.patch('/admin/justice/people/:id', change((req) => {
  const p = updatePerson(req.params.id, req.body ?? {});
  audit(`Platform access of ${p.name} changed (${p.enabled ? 'on' : 'paused'})`, 'You', 'done');
}));
justiceAdmin.delete('/admin/justice/people/:id', change((req) => audit(`Platform access of ${removePerson(req.params.id).name} removed`, 'You', 'done')));
justiceAdmin.post('/admin/justice/people/:id/end-sessions', change((req) => audit(`Platform sessions of ${endSessions(req.params.id).name} ended`, 'You', 'done')));

/** The platform's files, as the zip Claude gives. */
justiceAdmin.put('/admin/justice/files', express.raw({ type: 'application/zip', limit: '10mb' }), change((req) => {
  if (!Buffer.isBuffer(req.body)) throw new JusticeInputError('Choose the platform zip file.');
  installZip(req.body);
  audit('Justice platform files uploaded', 'You', 'done');
}));

justiceAdmin.put('/admin/justice/skill', express.raw({ type: 'application/zip', limit: '10mb' }), change((req) => {
  if (!Buffer.isBuffer(req.body)) throw new JusticeInputError('Choose the consultant skill file.');
  const { version, count } = installSkill(req.body);
  audit(`Consultant knowledge base uploaded (v${version || '?'}, ${count} sections)`, 'You', 'done');
}));
