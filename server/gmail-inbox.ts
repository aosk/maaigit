import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import type { MailItem } from '../shared/types.js';
import { cleanText } from './ai/untrusted.js';
import { visibleText } from './hidden-html.js';
import { MailError } from './mail.js';
import { failed, ok } from './signals.js';

/**
 * Reads recent Gmail messages over IMAP with the same App Password used for
 * sending. Reading opens the mailbox read-only, so nothing is marked as read.
 * The one change ever made is the user's own «حذف»: that email goes to Gmail's
 * Trash (Gmail keeps it there 30 days). Messages are kept in memory only.
 */

const user = process.env.GMAIL_USER?.trim() ?? '';
const pass = (process.env.GMAIL_APP_PASSWORD ?? '').replace(/\s+/g, '');

/** MAAI_DEMO_INBOX=1 shows sample emails, to try the screen without connecting Gmail. */
const demo = process.env.MAAI_DEMO_INBOX === '1' && !(user && pass);

export const inboxConfigured = Boolean(user && pass) || demo;

function demoInbox(): MailItem[] {
  const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
  return [
    { uid: 101, fromName: 'Sara Al-Harbi', fromAddress: 'sara@example.com', subject: 'Q4 report: which version do we send?', date: ago(1), unread: true, body: 'Hi, the client wants the Q4 report by Thursday. We can send the short version now, or wait until Sunday for the full analysis. Which do you prefer?\n\nSara' },
    { uid: 102, fromName: 'Ahmed', fromAddress: 'ahmed@example.com', subject: 'Dinner on Friday?', date: ago(3), unread: true, body: 'Are you free for dinner on Friday after Isha? Let me know.' },
    { uid: 103, fromName: 'Bank', fromAddress: 'noreply@bank.example.com', subject: 'Your monthly statement is ready', date: ago(9), unread: false, body: 'Your statement for this month is available in online banking.' },
    { uid: 104, fromName: 'Deals Weekly', fromAddress: 'news@deals.example.com', subject: '50% off this weekend only', date: ago(20), unread: true, body: 'Big sale this weekend on electronics.' },
  ];
}

/** How much of each email Claude and the app see. */
const BODY_CHARS = 4000;
const CACHE_MS = 5 * 60_000;

let cache: { at: number; days: number; items: MailItem[] } | null = null;

/** The most recent fetch, if any; used to give the assistant inbox context. */
export const cachedInbox = () => cache?.items ?? [];

/** Strips quoted earlier messages and signature noise so the summary sees what is new. */
function cleanBody(text: string): string {
  const lines = text.replace(/\r/g, '').split('\n');
  const cut = lines.findIndex((l) => /^On .+ wrote:$/.test(l.trim()) || /^-{2,}\s*Original Message/i.test(l) || /^>/.test(l));
  return (cut > 0 ? lines.slice(0, cut) : lines).join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, BODY_CHARS);
}

/** Signs in to Gmail for reading (read-only use, App Password). Errors say what to fix. */
async function signIn(): Promise<ImapFlow> {
  const client = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: { user, pass }, logger: false });
  // A dropped connection is reported as an error event; with no listener Node would stop the whole server.
  client.on('error', (error: Error) => console.error('Gmail inbox connection error:', error.message));
  try {
    await client.connect();
    return client;
  } catch (error) {
    const message = (error as { responseText?: string; message?: string }).responseText ?? (error as Error).message ?? '';
    console.error('Gmail inbox sign-in failed:', message);
    failed('gmail', /AUTHENTICATIONFAILED|Invalid credentials|auth/i.test(message) ? 'Gmail refused the sign-in (App Password)' : 'Could not reach Gmail');
    if (/AUTHENTICATIONFAILED|Invalid credentials|auth/i.test(message)) {
      throw new MailError('Gmail refused the sign-in for reading. Check GMAIL_USER and the App Password in Render → Environment.');
    }
    throw new MailError('Could not reach Gmail. Try again in a moment.');
  }
}

/** The given messages of the open mailbox, as MailItems (newest last, as asked). */
async function readMessages(client: ImapFlow, uids: number[]): Promise<MailItem[]> {
  const items: MailItem[] = [];
  if (!uids.length) return items;
  for await (const msg of client.fetch(uids, { uid: true, flags: true, source: { maxLength: 300_000 } }, { uid: true })) {
    if (!msg.source) continue;
    const mail = await simpleParser(msg.source);
    const from = mail.from?.value[0];
    items.push({
      uid: msg.uid,
      fromName: cleanText(from?.name || from?.address, 60) || 'Unknown',
      fromAddress: from?.address ?? '',
      subject: cleanText(mail.subject, 200) || '(no subject)',
      date: (mail.date ?? new Date()).toISOString(),
      unread: !msg.flags?.has('\\Seen'),
      // The HTML is read for what a person sees: mail.text would also carry text hidden with CSS.
      body: cleanBody((typeof mail.html === 'string' ? visibleText(mail.html) : '') || mail.text || ''),
      messageId: mail.messageId,
      replyTo: mail.replyTo?.value[0]?.address && mail.replyTo.value[0].address.toLowerCase() !== from?.address?.toLowerCase() ? mail.replyTo.value[0].address : undefined,
    });
  }
  return items;
}

/** Most messages one search returns. */
const SEARCH_MAX = 8;

/**
 * Searches all of the user's mail (not only the recent inbox) with Gmail's own search words, e.g.
 * "from:ahmed contract newer_than:60d", newest first. Read-only. The folder holding all mail is found by its
 * role, not its name, since Gmail names it in the account's language.
 */
export async function searchMail(query: string): Promise<MailItem[]> {
  if (!inboxConfigured) throw new MailError('Gmail is not connected. Add GMAIL_USER and GMAIL_APP_PASSWORD in Render → Environment.');
  const words = query.trim().slice(0, 300);
  if (!words) throw new MailError('Say what to look for.');
  if (demo) {
    const terms = words.toLowerCase().split(/\s+/).filter((t) => !t.includes(':'));
    return demoInbox().filter((m) => terms.every((t) => `${m.fromName} ${m.fromAddress} ${m.subject} ${m.body}`.toLowerCase().includes(t))).slice(0, SEARCH_MAX);
  }
  const client = await signIn();
  try {
    const boxes = await client.list();
    const all = boxes.find((b) => b.specialUse === '\\All')?.path ?? 'INBOX';
    const lock = await client.getMailboxLock(all, { readOnly: true });
    try {
      const uids = await client.search({ gmraw: words }, { uid: true });
      const found = await readMessages(client, (uids || []).slice(-SEARCH_MAX));
      return found.sort((a, b) => b.date.localeCompare(a.date));
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
  }
}

export async function fetchInbox(opts: { days?: number; max?: number; refresh?: boolean } = {}): Promise<MailItem[]> {
  if (!inboxConfigured) throw new MailError('Gmail is not connected. Add GMAIL_USER and GMAIL_APP_PASSWORD in Render → Environment.');
  const days = opts.days ?? 2;
  const max = opts.max ?? 25;
  if (!opts.refresh && cache && cache.days === days && Date.now() - cache.at < CACHE_MS) return cache.items;
  if (demo) {
    cache = { at: Date.now(), days, items: demoInbox() };
    return cache.items;
  }

  const started = Date.now();
  const client = await signIn();
  let items: MailItem[];
  try {
    const lock = await client.getMailboxLock('INBOX', { readOnly: true });
    try {
      // Gmail's own search: the Primary tab only, so promotions and social updates stay out.
      let uids = await client.search({ gmraw: `category:primary newer_than:${days}d` }, { uid: true }).catch(() => false as const);
      if (!uids) uids = await client.search({ since: new Date(Date.now() - days * 86_400_000) }, { uid: true });
      items = await readMessages(client, (uids || []).slice(-max));
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
  }

  items.sort((a, b) => b.date.localeCompare(a.date));
  cache = { at: Date.now(), days, items };
  ok('gmail', Date.now() - started);
  return items;
}

/**
 * Moves one inbox email to Gmail's Trash, at the user's tap. Only an email MAAI listed in the inbox can be
 * moved (never one found by a search, nor a number made up). Gmail empties its Trash after 30 days.
 */
export async function trashEmail(uid: number): Promise<MailItem> {
  if (!inboxConfigured) throw new MailError('Gmail is not connected.');
  const mail = cachedInbox().find((m) => m.uid === uid) ?? (await fetchInbox()).find((m) => m.uid === uid);
  if (!mail) throw new MailError('That email is no longer in the inbox list. Refresh and try again.');
  const drop = () => {
    if (cache) cache = { ...cache, items: cache.items.filter((m) => m.uid !== uid) };
  };
  if (demo) {
    drop();
    return mail;
  }
  const client = await signIn();
  try {
    const boxes = await client.list();
    const trash = boxes.find((b) => b.specialUse === '\\Trash')?.path;
    if (!trash) throw new MailError('Could not find the Gmail Trash folder.');
    const lock = await client.getMailboxLock('INBOX');
    try {
      const moved = await client.messageMove(String(uid), trash, { uid: true });
      if (!moved) throw new MailError('Gmail did not move that email. Try again in a moment.');
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
  }
  drop();
  return mail;
}

export async function getEmail(uid: number): Promise<MailItem | undefined> {
  return cachedInbox().find((m) => m.uid === uid) ?? (await fetchInbox({ days: 14, max: 80 })).find((m) => m.uid === uid);
}
