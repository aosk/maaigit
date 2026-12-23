import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, { MAAI_DATA_DIR: '/tmp/claude-0/meeting-data', MAAI_DATA_FILE: '/tmp/claude-0/meeting-data/store.json', TWILIO_ACCOUNT_SID: '', TWILIO_AUTH_TOKEN: '', TWILIO_WHATSAPP_FROM: '', ASANA_TOKEN: '', GMAIL_USER: '', GMAIL_APP_PASSWORD: '', GOOGLE_CALENDAR_ICS_URL: '', MAAI_PASSWORD: 'meeting-pass' });
});
vi.mock('./ai/claude.js', async (original) => ({ ...(await original<typeof import('./ai/claude')>()), client: {}, create: vi.fn() }));

import { create } from './ai/claude';
import { createKey, finishCommand, receiveContacts, receiveFromBot, resetLink, saveContact, takeCommands } from './bot';
import { clearInbound } from './inbound';
import { PER_PERSON_DAY, beingAnswered, dropWaitingReplies, holdWhy, isStranger, whyNot } from './intake';
import { bookable, freeSlots } from './meeting-slots';
import { state } from './store';
import { fixedReply } from './whatsapp';

const PHONE = '966522222222';
const NOW = new Date('2026-11-16T07:00:00Z'); // Monday 10:00 in Riyadh
let n = 0;
const wa = (text: string) => ({ id: `m${++n}`, channel: 'whatsapp', from: 'Sara', phone: PHONE, text, at: new Date().toISOString() });
const noMeeting = { start: '', minutes: 30, topic: '' };
const claude = (value: Record<string, unknown> = {}) =>
  vi.mocked(create).mockResolvedValue({ content: [{ type: 'text', text: JSON.stringify({ reply: 'أبشر', enough: false, summary: 'ملخص', urgent: false, draft: '', meeting: noMeeting, askedWhoIsWriting: false, ...value }) }] } as never);
const asked = () => vi.mocked(create).mock.calls.at(-1)![0] as { system: string; messages: { content: string }[] };
const replies = () => state.bot.commands.filter((c) => c.kind === 'reply');
const at = (riyadh: string) => new Date(`${riyadh}+03:00`);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(NOW);
  clearInbound();
  state.inbox = [];
  state.bot = { commands: [] };
  state.intake = {};
  state.whatsappAcks = {};
  state.events = [];
  state.usageLog = [];
  state.waBudget = undefined;
  state.contacts = [];
  state.addressBook = { cards: [] };
  state.profile = { enabled: true, facts: [] };
  state.replyMode = 'smart';
  state.replyWaitSeconds = 0;
  state.replyRules = { knowContacts: true, shareBusy: true, answerNew: true, quiet: [] };
  state.courier = { enabled: false, shortAddress: '', fullDetails: '', doorPhotoPath: '' };
  for (const agent of state.agents) agent.enabled = true;
  vi.mocked(create).mockReset();
  claude();
  createKey();
  resetLink();
});
afterEach(() => {
  dropWaitingReplies();
  vi.useRealTimers();
});

describe('free times', () => {
  it('are working hours on working days, two hours ahead, clear of meetings, at most two a day', () => {
    state.events = [{ id: 'e1', title: 'Board', start: at('2026-11-17T10:00:00').toISOString(), minutes: 120 }];
    const slots = freeSlots('en', NOW.getTime(), 20);
    expect(slots.length).toBeGreaterThan(4);
    for (const s of slots) {
      const local = new Date(Date.parse(s.start) + 3 * 3_600_000);
      expect([5, 6]).not.toContain(local.getUTCDay());
      expect(local.getUTCHours()).toBeGreaterThanOrEqual(10);
      expect(local.getUTCHours() + local.getUTCMinutes() / 60).toBeLessThanOrEqual(16);
      expect(Date.parse(s.start)).toBeGreaterThanOrEqual(NOW.getTime() + 2 * 3_600_000);
    }
    const perDay = new Map<string, number>();
    for (const s of slots) perDay.set(s.start.slice(0, 10), (perDay.get(s.start.slice(0, 10)) ?? 0) + 1);
    expect(Math.max(...perDay.values())).toBeLessThanOrEqual(2);
    // Nothing during the board meeting or within 15 minutes of it.
    expect(bookable(at('2026-11-17T11:00:00'), 30, NOW.getTime())).toBe(false);
    expect(bookable(at('2026-11-17T12:00:00'), 30, NOW.getTime())).toBe(false);
    // Not on a Friday, not at night, not an odd minute.
    expect(bookable(at('2026-11-20T11:00:00'), 30, NOW.getTime())).toBe(false);
    expect(bookable(at('2026-11-18T20:00:00'), 30, NOW.getTime())).toBe(false);
    expect(bookable(at('2026-11-18T11:10:00'), 30, NOW.getTime())).toBe(false);
  });
});

describe('a WhatsApp meeting request', () => {
  it('is offered free times (never what is on the calendar) and the accepted one is booked once', async () => {
    state.events = [{ id: 'e1', title: 'SECRET board meeting', start: at('2026-11-17T10:00:00').toISOString(), minutes: 60 }];
    receiveFromBot({ messages: [wa('ابي اجتماع معك هالاسبوع')] });
    await vi.advanceTimersByTimeAsync(50);
    expect(asked().messages[0].content).toMatch(/Free times you may offer/);
    expect(asked().messages[0].content).not.toContain('SECRET');
    expect(asked().system).not.toMatch(/\bAI assistant\b/);

    const slot = freeSlots('ar', NOW.getTime())[0];
    claude({ reply: 'تمام، ثبتناها', enough: true, meeting: { start: slot.start, minutes: 30, topic: 'مشروع' } });
    receiveFromBot({ messages: [wa('الاول يناسبني')] });
    await vi.advanceTimersByTimeAsync(50);
    const booked = state.events.filter((e) => e.bookedByMaai);
    expect(booked).toHaveLength(1);
    expect(booked[0]).toMatchObject({ start: slot.start, minutes: 30 });
    expect(booked[0].title).toContain('Sara');
    expect(replies().at(-1)!.text).toBe('تمام، ثبتناها');

    // The same conversation cannot book a second one.
    receiveFromBot({ messages: [wa('وكمان الثاني')] });
    await vi.advanceTimersByTimeAsync(50);
    expect(asked().messages[0].content).toMatch(/already booked/);
    expect(state.events.filter((e) => e.bookedByMaai)).toHaveLength(1);
  });

  it('never confirms a time that is not free', async () => {
    state.events = [{ id: 'e1', title: 'Busy', start: at('2026-11-17T11:00:00').toISOString(), minutes: 60 }];
    claude({ reply: 'تمام، ثبتناها الساعة ١١', enough: true, meeting: { start: at('2026-11-17T11:00:00').toISOString(), minutes: 30, topic: '' } });
    receiveFromBot({ messages: [wa('بكرة ١١')] });
    await vi.advanceTimersByTimeAsync(50);
    expect(state.events.filter((e) => e.bookedByMaai)).toHaveLength(0);
    expect(replies()[0].text).toBe('خلني أتأكد من الوقت وأرجع لك.');
  });
});

describe('asking whether it is really the user', () => {
  it('sends nothing, and leaves the person to the user for a day', async () => {
    claude({ reply: '', askedWhoIsWriting: true });
    receiveFromBot({ messages: [wa('انت بوت؟')] });
    await vi.advanceTimersByTimeAsync(50);
    expect(replies()).toEqual([]);
    expect(state.intake[PHONE].handoverAt).toBeTruthy();
    receiveFromBot({ messages: [wa('رد علي')] });
    await vi.advanceTimersByTimeAsync(50);
    expect(replies()).toEqual([]);
    expect(whyNot({ id: 'x', from: 'Sara', phone: PHONE, channel: 'whatsapp', via: 'bot', text: 'hi', receivedAt: NOW.toISOString(), replied: false })).toMatch(/really you/);
    expect(asked().system).toMatch(/never claim to be human/);
  });
});

describe('past the month\'s WhatsApp AI limit', () => {
  it('asks the AI nothing and sends the fixed note instead', async () => {
    state.usageLog = [{ day: '2026-11-16', purpose: 'whatsapp', input: 0, cached: 0, output: 0, requests: 9, cost: 25.5 }];
    receiveFromBot({ messages: [wa('السلام عليكم')] });
    await vi.advanceTimersByTimeAsync(50);
    expect(create).not.toHaveBeenCalled();
    expect(replies()[0].text).toBe(fixedReply('Sara'));
  });
});

describe('people who matter to the user', () => {
  it('gives the reply what the user said about a saved contact, and the time of day', async () => {
    state.contacts = [{ name: 'لجين', phone: PHONE }];
    state.profile = { enabled: true, facts: [
      { id: 'f1', text: 'زوجتي اسمها لجين', category: 'person', source: 'user', createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(), uses: 0 },
      { id: 'f2', text: 'أخوي فيصل يشتغل في جدة', category: 'person', source: 'user', createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(), uses: 0 },
    ] };
    receiveFromBot({ messages: [wa('شلونك')] });
    await vi.advanceTimersByTimeAsync(50);
    const content = asked().messages[0].content;
    expect(content).toMatch(/Who this is to him/);
    expect(content).toContain('زوجتي اسمها لجين');
    expect(content).not.toContain('فيصل');
    expect(content).toMatch(/Now: Monday morning, 10:00 AM/);
    expect(asked().system).toMatch(/never one fixed opening/);
  });

  it('tells a stranger nothing from those notes, even with the same name', async () => {
    state.contacts = [];
    state.profile = { enabled: true, facts: [{ id: 'f1', text: 'زوجتي اسمها سارة', category: 'person', source: 'user', createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(), uses: 0 }] };
    receiveFromBot({ messages: [wa('السلام عليكم')] });
    await vi.advanceTimersByTimeAsync(50);
    expect(asked().messages[0].content).not.toMatch(/Who this is to him|زوجتي/);
  });
});

describe('a number that is not saved', () => {
  const others = [{ name: 'لجين', phone: '966533333333' }];

  it('is answered, is to be asked who it is, and is never offered or given a time', async () => {
    state.contacts = [...others];
    const [slot] = freeSlots('ar', NOW.getTime());
    claude({ reply: 'تمام، ثبتناها', meeting: { start: slot.start, minutes: 30, topic: 'قهوة' } });
    receiveFromBot({ messages: [wa('السلام عليكم، أبي أقابلك')] });
    await vi.advanceTimersByTimeAsync(50);
    const content = asked().messages[0].content;
    expect(content).toMatch(/NOT saved in his contacts/);
    expect(content).toContain('No free times are listed.');
    expect(content).not.toContain(slot.start);
    expect(state.events).toEqual([]);
    expect(replies().map((r) => r.text)).toEqual(['خلني أتأكد من الوقت وأرجع لك.']);
  });

  it('is not asked when it is saved, or belongs to someone in a team', async () => {
    state.contacts = [...others, { name: 'Sara', phone: PHONE }];
    receiveFromBot({ messages: [wa('هلا')] });
    await vi.advanceTimersByTimeAsync(50);
    expect(asked().messages[0].content).not.toMatch(/NOT saved/);
    state.contacts = [...others];
    state.teamMembers = [{ id: 'x', phone: PHONE } as never];
    expect(isStranger(PHONE)).toBe(false);
    state.teamMembers = [];
  });

  it('is saved under the name given: known at once, sent to the phone, and kept when the phone sends an older list', () => {
    state.contacts = [...others];
    receiveFromBot({ messages: [wa('هلا')] });
    const message = state.inbox[0];
    expect(() => saveContact(message, '  ')).toThrow('Write the name first.');
    expect(() => saveContact({ ...message, group: true }, 'x')).toThrow();
    expect(saveContact(message, 'دانة العلي')).toEqual({ name: 'دانة العلي', onPhone: true });
    expect(isStranger(PHONE)).toBe(false);
    expect(state.inbox[0].from).toBe('دانة العلي');
    // The computer was off for three days: the number still reaches the phone.
    const sent = takeCommands(NOW.getTime() + 3 * 24 * 3_600_000).filter((c) => c.kind === 'contact');
    expect(sent).toMatchObject([{ phone: PHONE, toName: 'دانة العلي' }]);
    expect(finishCommand(sent[0].id, { ok: false, output: 'no' })?.status).toBe('failed');
    receiveContacts({ contacts: others });
    expect(isStranger(PHONE)).toBe(false);
    // Once the phone has it, the phone decides: removed there, it is gone here too.
    receiveContacts({ contacts: [...others, { name: 'دانة العلي', phone: PHONE }] });
    receiveContacts({ contacts: others });
    expect(isStranger(PHONE)).toBe(true);
  });
});

describe('who sees "typing…"', () => {
  it('is whoever is waiting for their answer, until it is sent or the user answers', async () => {
    state.replyWaitSeconds = 45;
    receiveFromBot({ messages: [wa('السلام عليكم')] });
    expect(beingAnswered()).toEqual([PHONE]);
    await vi.advanceTimersByTimeAsync(44_000);
    expect(beingAnswered()).toEqual([PHONE]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(replies()).toHaveLength(1);
    expect(beingAnswered()).toEqual([]);
    receiveFromBot({ messages: [wa('موجود؟')] });
    expect(beingAnswered()).toEqual([PHONE]);
    receiveFromBot({ messages: [{ ...wa('هلا، أنا معك'), fromMe: true }] });
    expect(beingAnswered()).toEqual([]);
  });

  it('is not someone whose reply is only kept as a draft', () => {
    state.replyWaitSeconds = 45;
    state.contacts = [{ name: 'لجين', phone: '966533333333' }];
    state.replyRules.answerNew = false;
    receiveFromBot({ messages: [wa('السلام عليكم')] });
    expect(beingAnswered()).toEqual([]);
  });
});

describe('staying safe on WhatsApp', () => {
  afterEach(() => {
    process.env.MAAI_NIGHT_HOLD = 'off';
  });

  it('with new numbers switched off, answers only saved contacts by itself: a stranger gets a draft for the user, and nothing is sent', async () => {
    state.contacts = [{ name: 'لجين', phone: '966533333333' }];
    state.replyRules.answerNew = false;
    claude({ reply: 'هلا والله، وش أقدر أخدمك؟', summary: 'يسأل عن موعد' });
    receiveFromBot({ messages: [wa('السلام عليكم، عندي سؤال')] });
    await vi.advanceTimersByTimeAsync(50);
    expect(replies()).toEqual([]);
    expect(state.intake[PHONE].draft).toBe('هلا والله، وش أقدر أخدمك؟');
    expect(state.intake[PHONE].sent).toEqual([]);
    // Saved: answered as before.
    state.contacts.push({ name: 'Sara', phone: PHONE });
    receiveFromBot({ messages: [wa('موجود؟')] });
    await vi.advanceTimersByTimeAsync(50);
    expect(replies()).toHaveLength(1);
  });

  it('does not judge "saved" before any contacts have arrived from the phone', () => {
    expect(holdWhy(PHONE, NOW.getTime())).toBeNull();
    state.contacts = [{ name: 'لجين', phone: '966533333333' }];
    expect(isStranger(PHONE)).toBe(true);
    expect(holdWhy(PHONE, NOW.getTime())).toBeNull();
    state.replyRules.answerNew = false;
    expect(holdWhy(PHONE, NOW.getTime())?.en).toBe('not saved in your contacts');
  });

  it('keeps replies as drafts from midnight to 6 AM in Riyadh', async () => {
    process.env.MAAI_NIGHT_HOLD = 'on';
    expect(holdWhy(PHONE, at('2026-11-17T00:30:00').getTime())?.en).toBe('night time');
    expect(holdWhy(PHONE, at('2026-11-17T05:59:00').getTime())?.en).toBe('night time');
    expect(holdWhy(PHONE, at('2026-11-17T06:00:00').getTime())).toBeNull();
    expect(holdWhy(PHONE, at('2026-11-16T23:30:00').getTime())).toBeNull();
    vi.setSystemTime(at('2026-11-17T02:00:00'));
    receiveFromBot({ messages: [wa('نايم؟')] });
    await vi.advanceTimersByTimeAsync(50);
    expect(replies()).toEqual([]);
    expect(state.intake[PHONE].draft).toBe('أبشر');
  });

  it(`stops at ${PER_PERSON_DAY} replies to one person in a day`, () => {
    const spread = (i: number) => new Date(NOW.getTime() - (i + 1) * 70 * 60_000).toISOString();
    state.intake[PHONE] = { since: spread(PER_PERSON_DAY), sent: Array.from({ length: PER_PERSON_DAY }, (_, i) => ({ text: 'x', at: spread(i) })) };
    const message = { id: 'x', channel: 'whatsapp' as const, via: 'bot' as const, from: 'Sara', phone: PHONE, text: 'hi', receivedAt: NOW.toISOString(), replied: false };
    expect(whyNot(message, NOW.getTime())).toBe(`${PER_PERSON_DAY} replies to this person today`);
  });
});
