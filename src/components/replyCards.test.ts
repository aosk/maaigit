import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CardMeeting, Proposal } from '../../shared/types';
import { strings } from '../i18n';
import { EmailCard, mailtoLink } from './EmailCard';
import { WhatsAppCard } from './WhatsAppCard';

// The cards read their words from the settings, which need a browser: here they get the English ones directly.
vi.mock('../settings', () => ({ useSettings: () => ({ t: strings.en, settings: { lang: 'en' } }) }));

const t = strings.en;
type Email = Extract<Proposal, { kind: 'email' }>;
type WhatsApp = Extract<Proposal, { kind: 'whatsapp' }>;

const meeting: CardMeeting = { title: 'Budget review', start: '2031-03-04T09:30:00.000Z', minutes: 45 };
const email: Email = { id: 'e1', kind: 'email', status: 'pending', title: 'Reply', to: 'someone@example.test', subject: 'Hello', body: 'See you then' };
const whatsapp: WhatsApp = { id: 'w1', kind: 'whatsapp', status: 'pending', title: 'Reply', toName: 'Sample Person', phone: '15550100', body: 'See you then', canSend: true };

/** Text as React writes it into the page. */
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
/** The card's markup without its icons, which are long and not what is checked here. */
const strip = (html: string) => html.replace(/<svg.*?<\/svg>/g, '');
const emailCard = (proposal: Email, gmail: boolean) => strip(renderToStaticMarkup(createElement(EmailCard, { proposal, gmail, onChange: () => {} })));
const whatsappCard = (proposal: WhatsApp) => strip(renderToStaticMarkup(createElement(WhatsAppCard, { proposal, onChange: () => {} })));
/** The end of the card: its buttons, or what became of it. */
const end = (html: string, expected: string) => html.slice(-expected.length);

const cancel = `<button class="btn danger big grow">${esc(t.cancel)}</button>`;
const sendButton = (label: string, disabled = false) => `<button class="btn primary big" style="flex:2"${disabled ? ' disabled=""' : ''}>${esc(label)}</button>`;
const calendarOnly = `<button class="btn secondary">${esc(t.calendarOnly)}</button>`;

describe('the email card', () => {
  const fromGmail = `<div class="sub">${esc(t.emailFromGmail)}</div></section>`;
  const noGmail = `<div class="sub">${esc(t.gmailNotConnected)}</div></section>`;
  const mailLink = `<a class="btn primary big" style="flex:2;text-decoration:none" href="${esc(mailtoLink(email.to, email.subject, email.body))}">${esc(t.openMailApp)}</a>`;

  it('sends through Gmail when it is connected', () => {
    const expected = `</textarea></div><div class="row">${sendButton(t.sendEmail)}${cancel}</div>${fromGmail}`;
    expect(end(emailCard(email, true), expected)).toBe(expected);
  });

  it('cannot be sent to nobody', () => {
    const expected = `<div class="row">${sendButton(t.sendEmail, true)}${cancel}</div>${fromGmail}`;
    expect(end(emailCard({ ...email, to: '  ' }, true), expected)).toBe(expected);
  });

  it('opens the mail app, filled in, when Gmail is not connected', () => {
    const expected = `</textarea></div><div class="row">${mailLink}${cancel}</div>${noGmail}`;
    expect(end(emailCard(email, false), expected)).toBe(expected);
  });

  it('sends and books when the reply agrees to a time', () => {
    const html = emailCard({ ...email, meeting }, true);
    const expected = `</label></div><div class="row">${sendButton(t.sendAndBook)}${cancel}</div>${fromGmail}`;
    expect(html).toContain(`<div class="card soft"><label class="row" style="gap:8px"><input type="checkbox" checked=""/>`);
    expect(end(html, expected)).toBe(expected);
  });

  it('offers the calendar alone when the email itself goes through the mail app', () => {
    const expected = `</label></div><div class="row">${mailLink}${cancel}</div>${calendarOnly}${noGmail}`;
    expect(end(emailCard({ ...email, meeting }, false), expected)).toBe(expected);
  });

  it('warns, before the buttons, when the reply goes to another address', () => {
    const expected = `</textarea></div><div class="error" role="alert" dir="auto">${esc(t.emailReplyElsewhere('other@example.test'))}</div><div class="row">${sendButton(t.sendEmail)}${cancel}</div>${fromGmail}`;
    expect(end(emailCard({ ...email, replyElsewhere: 'other@example.test' }, true), expected)).toBe(expected);
  });

  it('says who it was sent to, and that the meeting was added, once approved', () => {
    const html = emailCard({ ...email, status: 'approved', meeting: { ...meeting, added: true } }, true);
    const expected = `<div class="status-tag approved" role="status">✓ ${esc(t.addedToCalendar)}</div><div class="status-tag approved" role="status">✓ ${esc(t.emailSent(email.to))}</div></section>`;
    expect(html.startsWith(`<section class="card approval done" aria-label="${esc(t.emailDraft)}">`)).toBe(true);
    expect(end(html, expected)).toBe(expected);
  });

  it('says it was cancelled, with no buttons and no meeting', () => {
    const expected = `</textarea></div><div class="status-tag cancelled" role="status">${esc(t.cancelled)}</div></section>`;
    expect(end(emailCard({ ...email, status: 'cancelled', meeting }, true), expected)).toBe(expected);
  });
});

describe('the WhatsApp card', () => {
  const chatLink = `<a class="btn primary big" style="flex:2;text-decoration:none" href="https://wa.me/15550100?text=See%20you%20then" target="_blank" rel="noreferrer">${esc(t.openWhatsApp)}</a>`;
  const windowClosed = `<div class="sub" role="note">${esc(t.whatsappWindowClosed)}</div></section>`;

  it('sends by itself when it can, with nothing after the buttons', () => {
    const expected = `</textarea></div><div class="row">${sendButton(t.sendOnWhatsApp)}${cancel}</div></section>`;
    expect(end(whatsappCard(whatsapp), expected)).toBe(expected);
  });

  it('cannot send an empty message', () => {
    const expected = `<div class="row">${sendButton(t.sendOnWhatsApp, true)}${cancel}</div></section>`;
    expect(end(whatsappCard({ ...whatsapp, body: ' ' }), expected)).toBe(expected);
  });

  it('opens the chat in a new tab when it cannot send, and says why', () => {
    const expected = `</textarea></div><div class="row">${chatLink}${cancel}</div>${windowClosed}`;
    expect(end(whatsappCard({ ...whatsapp, canSend: false }), expected)).toBe(expected);
  });

  it('sends and books when the reply agrees to a time', () => {
    const expected = `</label></div><div class="row">${sendButton(t.sendAndBook)}${cancel}</div></section>`;
    expect(end(whatsappCard({ ...whatsapp, meeting }), expected)).toBe(expected);
  });

  it('offers the calendar alone when the message has to be sent by hand', () => {
    const expected = `</label></div><div class="row">${chatLink}${cancel}</div>${calendarOnly}${windowClosed}`;
    expect(end(whatsappCard({ ...whatsapp, canSend: false, meeting }), expected)).toBe(expected);
  });

  it('says who it was sent to once approved', () => {
    const expected = `</textarea></div><div class="status-tag approved" role="status">✓ ${esc(t.whatsappSentTo('Sample Person'))}</div></section>`;
    expect(end(whatsappCard({ ...whatsapp, status: 'approved' }), expected)).toBe(expected);
  });

  it('says it was cancelled, even where it could not have been sent', () => {
    const expected = `</textarea></div><div class="status-tag cancelled" role="status">${esc(t.cancelled)}</div></section>`;
    expect(end(whatsappCard({ ...whatsapp, status: 'cancelled', canSend: false, meeting }), expected)).toBe(expected);
  });
});
