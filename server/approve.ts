import type { CardMeeting, Proposal } from '../shared/types.js';
import { addFact } from './profile.js';
import { config } from './config.js';
import { firstPrayerTime } from './notify.js';
import { sendMail } from './mail.js';
import { cachedInbox } from './gmail-inbox.js';
import { createTask, updateTask, validateNewTask } from './asana.js';
import { putInCalendar } from './booking.js';
import { canAnswer, sendWhatsApp, whatsappConfigured } from './whatsapp.js';
import { botConnected, botReplyTarget, deviceTarget, queueCommand } from './bot.js';
import { signed } from './intake.js';
import { markHandled, markReplyTo } from './mail-handled.js';
import { agentEnabled, audit, id, state } from './store.js';
import { HttpError, text } from './routes/http.js';

/** Carrying out the cards the user approves, from the app or from their order number on WhatsApp. */

/** The time this approval also books, checked before anything is sent; undefined when there is none or the user cleared it. */
function toBook(p: { meeting?: CardMeeting }, body: Record<string, unknown>): CardMeeting | undefined {
  if (!p.meeting || body.addMeeting === false) return undefined;
  if (Date.parse(p.meeting.start) < Date.now()) throw new HttpError(409, 'That time has already passed. Clear the calendar box to send only the reply.');
  return p.meeting;
}

/** Books the card's time once its reply has gone, and notes the outcome on the card. */
async function bookWith(p: { meeting?: CardMeeting }, meeting: CardMeeting | undefined, place?: string): Promise<{ note: string; eventId?: string }> {
  if (!meeting) return { note: '' };
  const { event, google } = await putInCalendar({ title: meeting.title, start: meeting.start, minutes: meeting.minutes, place });
  p.meeting = { ...meeting, added: true, google: google?.status, googleError: google?.status === 'failed' ? google.error : undefined };
  return { note: ` and booked: ${meeting.title}`, eventId: event.id };
}

/** A card of one kind. */
type Card<K extends Proposal['kind']> = Extract<Proposal, { kind: K }>;

/** Sends the email the user approved, or only books its time, and marks what it answers as handled. */
async function sendEmail(p: Card<'email'>, body: Record<string, unknown>): Promise<string> {
  if (!agentEnabled('messaging')) throw new HttpError(403, 'Messaging is switched off by the admin.');
  const mail = { to: text(body.to, 320) || p.to, subject: text(body.subject, 300) || p.subject, body: text(body.body, 20_000) || p.body };
  const meeting = toBook(p, body);
  if (body.calendarOnly === true && meeting) {
    await bookWith(p, meeting, mail.to);
    markHandled(p.replyToUid, 'meeting');
    return `Booked: ${meeting.title}`;
  }
  const answers = p.replyToUid ? cachedInbox().find((m) => m.uid === p.replyToUid) : undefined;
  await sendMail({ ...mail, inReplyTo: answers?.messageId });
  Object.assign(p, mail, { title: mail.subject });
  if (p.replyToUid) markHandled(p.replyToUid, 'replied');
  else markReplyTo(mail.to, 'replied', mail.subject);
  return `Emailed ${mail.to}: ${mail.subject}${(await bookWith(p, meeting, mail.to)).note}`;
}

/** Sends the WhatsApp reply the user approved, from the user's own number or the business one, or only books its time. */
async function sendWhatsAppReply(p: Card<'whatsapp'>, body: Record<string, unknown>): Promise<string> {
  if (!agentEnabled('messaging')) throw new HttpError(403, 'Messaging is switched off by the admin.');
  const reply = text(body.body, 1500) || p.body;
  if (!reply) throw new HttpError(400, 'The reply is empty');
  const meeting = toBook(p, body);
  const book = async () => {
    const { note, eventId } = await bookWith(p, meeting);
    // The automatic replies must not offer this person another time in the same conversation.
    if (eventId && state.intake[p.phone]) state.intake[p.phone].booked = eventId;
    return note;
  };
  if (body.calendarOnly === true && meeting) {
    await book();
    return `Booked: ${meeting.title}`;
  }
  // Someone who wrote to the user's own number is answered from it, through the device bot.
  if (botReplyTarget(p.phone) || (botConnected() && !canAnswer(p.phone))) {
    queueCommand({ kind: 'reply', phone: p.phone, toName: p.toName, text: signed(reply) });
    for (const m of state.inbox) if (m.phone === p.phone) m.replied = true;
    Object.assign(p, { body: reply });
    return `Sent a WhatsApp reply to ${p.toName} through the device bot${await book()}`;
  }
  if (!whatsappConfigured) throw new HttpError(400, 'WhatsApp is not connected yet.');
  if (!canAnswer(p.phone)) throw new HttpError(409, 'WhatsApp only allows a reply within 24 hours of their last message. Open WhatsApp and write to them yourself.');
  await sendWhatsApp(p.phone, reply);
  for (const m of state.inbox) if (m.phone === p.phone) m.replied = true;
  Object.assign(p, { body: reply });
  return `Sent a WhatsApp reply to ${p.toName}${await book()}`;
}

/** Books the time the user chose on a meeting card (the first one when none was chosen). */
async function bookMeeting(p: Card<'meeting'>, body: Record<string, unknown>): Promise<string> {
  const option = p.options.find((o) => o.start === text(body.start, 40)) ?? p.options[0];
  if (!option) throw new HttpError(400, 'This card has no time to book.');
  p.chosen = option.start;
  markHandled(p.emailUid, 'meeting');
  const { google } = await putInCalendar({ title: p.title, start: option.start, minutes: p.minutes, place: p.attendeeEmail });
  if (google) Object.assign(p, { google: google.status, googleError: google.status === 'failed' ? google.error : undefined });
  return `Booked: ${p.title}${google?.status === 'added' ? ' (also in Google Calendar)' : ''}`;
}

/** Comments on, completes or re-dates an Asana task. */
async function changeAsanaTask(p: Card<'asana'>, body: Record<string, unknown>): Promise<string> {
  // The card is editable: apply exactly what the user approved.
  const change = { comment: text(body.comment, 5000), complete: body.complete === true, dueOn: text(body.dueOn, 10) };
  if (change.dueOn && !/^\d{4}-\d{2}-\d{2}$/.test(change.dueOn)) throw new HttpError(400, 'The due date must look like 2026-10-20.');
  if (!change.comment && !change.complete && !change.dueOn) throw new HttpError(400, 'Nothing to change: add a comment, mark it done, or set a date.');
  await updateTask(p.taskGid, change);
  Object.assign(p, change);
  return `Updated Asana task: ${p.taskName}`;
}

/** Creates a new Asana task. */
async function createAsanaTask(p: Card<'asana_new'>, body: Record<string, unknown>): Promise<string> {
  // The card is editable: create exactly what the user approved.
  const task = validateNewTask({ name: body.name ?? p.title, notes: body.notes ?? p.notes, dueOn: body.dueOn ?? p.dueOn, projectGid: body.projectGid ?? p.projectGid });
  const created = await createTask(task);
  Object.assign(p, { title: task.name, notes: task.notes, dueOn: task.dueOn, projectGid: task.projectGid, taskUrl: created.url });
  return `Created Asana task: ${task.name}`;
}

/** Queues a task for the device bot. */
function sendToDevice(p: Card<'device'>, body: Record<string, unknown>): string {
  if (!agentEnabled('device')) throw new HttpError(403, 'Tasks on the device are switched off by the admin.');
  // The card is editable: send exactly what the user approved.
  let task = text(body.task, p.action === 'open_url' ? 2000 : 1000) || p.task;
  if (!task) throw new HttpError(400, 'The task is empty');
  if (p.action) {
    try {
      task = deviceTarget(p.action, task);
    } catch (error) {
      throw new HttpError(400, error instanceof Error ? error.message : 'That cannot be used.');
    }
  }
  const command = queueCommand({ kind: 'task', text: task, ...(p.action ? { action: p.action } : {}) });
  Object.assign(p, { task, commandId: command.id });
  return `Sent to the device bot: ${p.title}`;
}

/** Keeps a fact about the user. */
function rememberFact(p: Card<'remember'>, body: Record<string, unknown>): string {
  // The card is editable: keep exactly what the user approved.
  const fact = addFact({ text: body.text ?? p.title, category: body.category ?? p.category, source: 'assistant' });
  Object.assign(p, { title: fact.text, category: fact.category });
  return `Remembered: ${fact.text}`;
}

/** Saves a reminder. */
function saveReminder(p: Card<'reminder'>): string {
  // A prayer reminder has no clock time of its own: record the first day, so a "once" or weekly one is not repeated every day.
  const at = p.at ?? (p.prayer ? firstPrayerTime(p.prayer, p.offsetMinutes ?? 0, new Date(), config.latitude, config.longitude).toISOString() : undefined);
  state.reminders.push({ id: id(), title: p.title, when: p.when, at, prayer: p.prayer, offsetMinutes: p.offsetMinutes, repeat: p.repeat, done: false });
  return `Saved reminder: ${p.title}`;
}

/** Does what an approved card asks for. The cards are editable, so it uses what the user approved. */
async function carryOut(p: Proposal, body: Record<string, unknown>): Promise<string> {
  switch (p.kind) {
    case 'email': return sendEmail(p, body);
    case 'whatsapp': return sendWhatsAppReply(p, body);
    case 'meeting': return bookMeeting(p, body);
    case 'asana': return changeAsanaTask(p, body);
    case 'asana_new': return createAsanaTask(p, body);
    case 'device': return sendToDevice(p, body);
    case 'remember': return rememberFact(p, body);
    case 'reminder': return saveReminder(p);
  }
}

/** Cards being carried out right now: a second tap or a network retry must not send, book or create the same thing twice. */
const approving = new Set<string>();


/** Carries out a pending card once (a second tap, a retry or a second approval cannot do it twice), and logs who approved it. */
export async function approveCard(p: Proposal, body: Record<string, unknown>, who: string): Promise<string> {
  if (p.status !== 'pending') throw new HttpError(409, `Already ${p.status}`);
  if (approving.has(p.id)) throw new HttpError(409, 'Already being done: one moment.');
  approving.add(p.id);
  try {
    const done = await carryOut(p, body);
    p.status = 'approved';
    audit(done, who, 'approved');
    return done;
  } finally {
    approving.delete(p.id);
  }
}

/** Cancels a pending card (not one being carried out right now). */
export function cancelCard(p: Proposal, who: string): void {
  if (p.status === 'pending' && !approving.has(p.id)) {
    p.status = 'cancelled';
    audit(`Cancelled ${p.kind}: ${p.title}`, who, 'cancelled');
  }
}
