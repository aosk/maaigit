import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express, { type Request, type Response, type Router } from 'express';
import { CONTENT_SECURITY_POLICY, bodyErrors, lastResort, noStore, sameOriginOnly } from '../security.js';
import { state } from '../store.js';
import { normalizePhone } from '../teams.js';
import { AskError, ask } from './ask.js';
import { platformFile } from './files.js';
import { RESEND_SECONDS, checkWait, newCode, startWait, takeServiceSend, useCode } from './otp.js';
import { allowed, guestSessions, note } from './people.js';
import { canSend, sendCode, sendFailed } from './send.js';

/**
 * The justice platform at /justice/, for visitors on the user's list: a mobile number, a code on WhatsApp, then the
 * platform's files. Mounted before MAAI's own sign-in and apart from it: a visitor's session opens nothing but this
 * path, MAAI's session means nothing here, and whatever is not answered here ends here.
 */

const LOGIN = fileURLToPath(new URL('../../platform-login/', import.meta.url));
/** The only files anyone may have without signing in. */
const PUBLIC = ['login.js', 'login.css', 'logo.svg'];

const SENT = 'إذا كان رقمك مسموحًا له، سيصلك رمز على واتساب خلال لحظات.';
const WRONG = 'الرمز غير صحيح أو انتهت صلاحيته.';

/** The platform's page has inline scripts: each answer allows exactly its own, by a one-time mark. MAAI's own policy is untouched. */
function withNonce(html: string, nonce: string): string {
  // The assistant's helper goes first, so the page finds it when it looks for one.
  return html.replace(/<script(?=[\s>])/gi, `<script nonce="${nonce}"`).replace('<script', `<script nonce="${nonce}" src="ask.js"></script>\n<script`);
}

const tooSoon = (res: Response, seconds: number) => {
  res.setHeader('Retry-After', String(seconds));
  const wait = seconds > 90 ? `${Math.ceil(seconds / 60)} دقيقة` : `${seconds} ثانية`;
  return res.status(429).json({ error: `محاولات كثيرة. حاول بعد ${wait}.`, wait: seconds });
};

export function justiceSite(secret: string): Router {
  const site = express.Router({ caseSensitive: true });
  const sessions = guestSessions(secret);
  const visitor = (req: Request) => sessions.check(req.headers.cookie);
  const small = express.json({ limit: '2kb' });

  site.use(noStore, sameOriginOnly);

  site.post('/auth/start', small, (req, res) => {
    const phone = normalizePhone(req.body?.phone);
    if (!phone) return res.status(400).json({ error: 'اكتب رقم جوال صحيحًا.' });
    if (!state.justice.open) return res.status(503).json({ error: 'المنصة مغلقة حاليًا.' });
    const wait = startWait(phone, req.ip ?? '');
    if (wait) return tooSoon(res, wait);
    // The same for everyone, before looking the number up.
    if (!canSend()) {
      sendFailed('The bot is offline and Twilio is not set up');
      return res.status(503).json({ error: 'تعذّر إرسال الرمز الآن. حاول لاحقًا.' });
    }
    res.json({ ok: true, message: SENT, wait: RESEND_SECONDS });
    // After the answer, so how long it took says nothing about the number either.
    setImmediate(() => {
      const person = allowed(phone);
      if (!person) return note('not-allowed', phone);
      if (!takeServiceSend()) {
        note('limited', phone);
        return sendFailed('The hourly limit of codes for the whole platform was reached');
      }
      void sendCode(person, newCode(phone)).then((sent) => note(sent ? 'sent' : 'send-failed', phone));
    });
  });

  site.post('/auth/verify', small, (req, res) => {
    const phone = normalizePhone(req.body?.phone);
    // Digits may arrive as ١٢٣ from an Arabic keyboard (the login page turns them too).
    const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    if (!phone || !/^\d{6}$/.test(code)) return res.status(400).json({ error: 'اكتب الرمز المكوّن من 6 أرقام.' });
    const wait = checkWait(req.ip ?? '');
    if (wait) return tooSoon(res, wait);
    const right = useCode(phone, code);
    const person = allowed(phone);
    if (!right || !person || !state.justice.open) {
      note('wrong-code', phone);
      return res.status(401).json({ error: WRONG });
    }
    res.setHeader('Set-Cookie', sessions.issue(person));
    note('signed-in', phone);
    res.json({ ok: true });
  });

  site.post('/auth/logout', (req, res) => {
    res.setHeader('Set-Cookie', sessions.end(req.headers.cookie));
    res.status(204).end();
  });

  // A visitor arriving from a link on another website shows no cookie on that first request (SameSite=Strict): the login page asks here.
  site.get('/auth/me', (req, res) => res.json({ signedIn: Boolean(visitor(req)) }));

  site.post('/ask', (req, res, next) => (visitor(req) ? next() : res.status(401).json({ error: 'انتهت جلستك. سجّل الدخول من جديد.' })), express.json({ limit: '1mb' }), (req, res) => {
    const found = visitor(req);
    if (!found) return res.status(401).json({ error: 'انتهت جلستك. سجّل الدخول من جديد.' });
    ask(found.person, req.body)
      .then((text) => res.json({ text }))
      .catch((error: unknown) => res.status(error instanceof AskError ? error.status : 500).json({ error: error instanceof AskError ? error.message : 'تعذر الحصول على جواب.' }));
  });

  site.get('*', (req, res) => {
    // "/justice" alone: its files are asked for relative to "/justice/".
    if (req.originalUrl.split('?')[0] === req.baseUrl) return res.redirect(308, `${req.baseUrl}/`);
    const name = req.path === '/' ? 'index.html' : req.path.slice(1);
    if (PUBLIC.includes(name)) return res.sendFile(name, { root: LOGIN, cacheControl: false });
    if (!visitor(req)) {
      if (name === 'index.html') return res.sendFile('login.html', { root: LOGIN, cacheControl: false });
      return res.status(401).json({ error: 'سجّل الدخول أولًا.' });
    }
    if (name === 'ask.js') return res.sendFile(name, { root: LOGIN, cacheControl: false });
    const file = platformFile(name);
    if (!file) return res.status(404).type('text').send(name === 'index.html' ? 'لم تُرفع ملفات المنصة بعد.' : 'Not found');
    if (name !== 'index.html') return res.type(name.split('.').pop()!).send(fs.readFileSync(file));
    const nonce = randomBytes(16).toString('base64');
    res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY.replace("script-src 'self'", `script-src 'nonce-${nonce}'`));
    res.type('html').send(withNonce(fs.readFileSync(file, 'utf8'), nonce));
  });

  site.use((_req, res) => res.status(404).json({ error: 'Not found' }));
  site.use(bodyErrors, lastResort);
  return site;
}
