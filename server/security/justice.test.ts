import fs from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const DIR = '/tmp/claude-0/justice-site';
vi.hoisted(() => {
  Object.assign(process.env, { MAAI_DATA_DIR: '/tmp/claude-0/justice-site', MAAI_DATA_FILE: '/tmp/claude-0/justice-site/store.json', TWILIO_ACCOUNT_SID: '', TWILIO_AUTH_TOKEN: '', TWILIO_WHATSAPP_FROM: '', ASANA_TOKEN: '', GMAIL_USER: '', GMAIL_APP_PASSWORD: '' });
});
vi.mock('../ai/claude.js', async (original) => ({ ...(await original<typeof import('../ai/claude')>()), client: {}, create: vi.fn() }));

import { create } from '../ai/claude';
import { createKey, finishCommand, seen, takeCommands } from '../bot';
import { addPerson, endSessions, updatePerson } from '../justice/people';
import { MAX_TRIES, SERVICE_HOUR, resetOtp, takeServiceSend } from '../justice/otp';
import { api } from '../routes/index';
import { sentMessages } from '../sent';
import { createInnerApp, createOnlineSite } from '../site';
import { state } from '../store';
import { listRoutes, listen, raw } from './helpers';

const PASSWORD = 'correct-horse-battery';
const PHONE = '966500000001';
const STRANGER = '966500000002';
let site: Awaited<ReturnType<typeof listen>>;
let owner = '';
let personId = '';

const post = (path: string, body: unknown, cookie = '', headers = {}) => raw(site.port, 'POST', path, { body: JSON.stringify(body), headers: { ...(cookie ? { cookie } : {}), ...headers } });
const get = (path: string, cookie = '') => raw(site.port, 'GET', path, { headers: cookie ? { cookie } : {} });
const start = (phone = PHONE) => post('/justice/auth/start', { phone });
const verify = (code: string, phone = PHONE) => post('/justice/auth/verify', { phone, code });
const settle = () => new Promise((r) => setTimeout(r, 30));
/** The code as the bot is handed it. */
const codeSent = async () => {
  await settle();
  return takeCommands().find((c) => c.tag === 'otp')?.text.match(/\d{6}/)?.[0];
};
async function signIn(): Promise<string> {
  resetOtp();
  await start();
  const res = await verify((await codeSent())!);
  expect(res.status).toBe(200);
  return String(res.headers['set-cookie']).split(';')[0];
}
const wrong = (code: string) => (code === '000000' ? '000001' : '000000');

beforeAll(async () => {
  fs.mkdirSync(`${DIR}/platform/io`, { recursive: true });
  fs.writeFileSync(`${DIR}/platform/index.html`, '<!doctype html><title>x</title><script>var secret=1</script><script >var b</script>');
  fs.writeFileSync(`${DIR}/platform/catalog.json`, '{"private":true}');
  fs.writeFileSync(`${DIR}/platform/io/0.json`, '{}');
  site = await listen(createOnlineSite(createInnerApp(), { password: PASSWORD, secret: 'test-secret' }));
  owner = String((await raw(site.port, 'POST', '/api/unlock', { body: JSON.stringify({ pin: PASSWORD }) })).headers['set-cookie']).split(';')[0];
});
afterAll(() => site.close());

beforeEach(() => {
  resetOtp();
  state.bot = { commands: [] };
  createKey();
  seen('laptop');
  state.sentAlerts = [];
  state.justice = { open: true, sessionHours: 24, people: [], log: [], revoked: {}, ask: { perDay: 30, monthlyUsd: 10, otherDailyUsd: 10, used: {} } };
  state.usageLog = [];
  personId = addPerson({ name: 'زائر', org: 'جهة', phone: '0500000001' }).id;
  vi.mocked(create).mockReset();
});

describe('asking for a code', () => {
  it('sends to an allowed number, and answers a stranger exactly the same while sending nothing', async () => {
    const good = await start();
    const code = await codeSent();
    const bad = await start(STRANGER);
    expect(code).toMatch(/^\d{6}$/);
    expect([bad.status, bad.body]).toEqual([good.status, good.body]);
    expect(Object.keys(bad.headers).sort()).toEqual(Object.keys(good.headers).sort());
    expect(await codeSent()).toBeUndefined();
    expect(state.justice.log.map((l) => l.what)).toEqual(['not-allowed', 'sent']);
    // The limits do not tell them apart either.
    expect((await start()).status).toBe(429);
    expect((await start(STRANGER)).status).toBe(429);
  });
  it('sends nothing to someone paused or past their last day', async () => {
    updatePerson(personId, { enabled: false });
    await start();
    expect(await codeSent()).toBeUndefined();
    resetOtp();
    updatePerson(personId, { enabled: true, expiresOn: '2020-01-01' });
    await start();
    expect(await codeSent()).toBeUndefined();
  });
  it('stops at the hourly limit for everyone, and tells the user', async () => {
    for (let i = 0; i < SERVICE_HOUR; i++) takeServiceSend();
    expect((await start()).status).toBe(200);
    expect(await codeSent()).toBeUndefined();
    expect(state.justice.log[0].what).toBe('limited');
    expect(state.justice.lastFailure?.why).toContain('hourly limit');
  });
  it('says so when nothing can send, the same for every number, with one alert', async () => {
    state.bot.lastSeen = new Date(Date.now() - 10 * 60_000).toISOString();
    state.alerts = []; // only the last 30 are kept: a full list would not grow
    const good = await start();
    const bad = await start(STRANGER);
    expect(good.status).toBe(503);
    expect(good.json()).toEqual({ error: 'تعذّر إرسال الرمز الآن. حاول لاحقًا.' });
    expect(bad.body).toBe(good.body);
    await settle();
    expect(state.alerts.length).toBe(1);
  });
  it('never keeps the code: not in the saved data, before or after sending, nor among the sent messages', async () => {
    await start();
    await settle();
    const before = JSON.stringify(state);
    const command = takeCommands().find((c) => c.tag === 'otp')!;
    const code = command.text.match(/\d{6}/)![0];
    finishCommand(command.id, { ok: false, output: `could not send ${code}` });
    expect(before).not.toContain(code);
    expect(before).toContain('رمز دخول');
    expect(JSON.stringify(state)).not.toContain(code);
    expect(JSON.stringify(sentMessages())).not.toContain('رمز دخول');
    expect(state.justice.lastFailure).toBeTruthy();
  });
  it('goes out even with the messaging agent off, but not five minutes late', async () => {
    for (const a of state.agents) a.enabled = false;
    await start();
    expect(await codeSent()).toBeTruthy();
    resetOtp();
    await start();
    await settle();
    expect(takeCommands(Date.now() + 6 * 60_000)).toEqual([]);
    for (const a of state.agents) a.enabled = true;
  });
  it('refuses a request from another website', async () => {
    expect((await post('/justice/auth/start', { phone: PHONE }, '', { origin: 'https://claude.ai' })).status).toBe(403);
  });
});

describe('entering the code', () => {
  it('signs in once, with a cookie kept to /justice for 24 hours', async () => {
    await start();
    const code = (await codeSent())!;
    const res = await verify(code);
    const cookie = String(res.headers['set-cookie']);
    for (const part of ['maai_guest=', 'Path=/justice', 'HttpOnly', 'Secure', 'SameSite=Strict', 'Max-Age=86400']) expect(cookie).toContain(part);
    expect((await verify(code)).status).toBe(401);
    expect(state.justice.people[0]).toMatchObject({ logins: 1 });
  });
  it('stops after five wrong tries', async () => {
    await start();
    const code = (await codeSent())!;
    for (let i = 0; i < MAX_TRIES; i++) expect((await verify(wrong(code))).status).toBe(401);
    expect((await verify(code)).status).toBe(401);
  });
  it('refuses a code after the person was paused', async () => {
    await start();
    const code = (await codeSent())!;
    updatePerson(personId, { enabled: false });
    expect((await verify(code)).status).toBe(401);
  });
});

describe('the platform', () => {
  it('gives a visitor who has not signed in the login page and nothing else', async () => {
    const page = await get('/justice/');
    expect(page.body).toContain('تسجيل الدخول');
    expect(page.body).not.toContain('secret');
    for (const p of ['/justice/catalog.json', '/justice/io/0.json', '/justice/index.html', '/justice/ask.js', '/justice/thumb.png', '/justice/login.html', '/justice/%63atalog.json', '/justice//catalog.json', '/justice/../justice/catalog.json', '/justice/x/../catalog.json']) {
      const res = await get(p);
      expect(res.body, p).not.toMatch(/secret|private/);
    }
    expect((await get('/justice/catalog.json')).status).toBe(401);
    expect((await get('/justice/login.js')).status).toBe(200);
    expect((await get('/justice')).headers.location).toBe('/justice/');
  });
  it('opens with a session: its own scripts by a one-time mark, MAAI\'s policy unchanged', async () => {
    const cookie = await signIn();
    const page = await get('/justice/', cookie);
    const csp = String(page.headers['content-security-policy']);
    const nonce = csp.match(/script-src 'nonce-([^']+)'/)![1];
    expect(csp).not.toMatch(/script-src[^;]*unsafe/);
    expect(page.body.match(/<script /g)).toHaveLength(3);
    expect(page.body.split(`nonce="${nonce}"`)).toHaveLength(4);
    expect(String((await get('/justice/', cookie)).headers['content-security-policy'])).not.toBe(csp);
    expect(String((await get('/api/status')).headers['content-security-policy'])).toContain("script-src 'self';");
    expect((await get('/justice/catalog.json', cookie)).json()).toEqual({ private: true });
    expect((await get('/justice/..%2fstore.json', cookie)).status).toBe(404);
    expect(page.headers['cache-control']).toBe('no-store');
  });
  it('ends at once when the sessions are ended, the person is paused or the platform closes; and after 24 hours', async () => {
    const inside = async (cookie: string) => (await get('/justice/catalog.json', cookie)).status === 200;
    let cookie = await signIn();
    expect(await inside(cookie)).toBe(true);
    endSessions(personId);
    expect(await inside(cookie)).toBe(false);
    cookie = await signIn();
    state.justice.open = false;
    expect(await inside(cookie)).toBe(false);
    state.justice.open = true;
    updatePerson(personId, { enabled: false });
    updatePerson(personId, { enabled: true });
    expect(await inside(cookie)).toBe(false);
    cookie = await signIn();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 24 * 3_600_000 + 1000);
    expect(await inside(cookie)).toBe(false);
    clock.mockRestore();
    expect(await inside(cookie)).toBe(true);
    expect((await post('/justice/auth/logout', {}, cookie)).status).toBe(204);
    expect(await inside(cookie)).toBe(false); // even a copy of the cookie
  });
  it('refuses a cookie that was changed', async () => {
    const cookie = await signIn();
    const parts = cookie.split('.');
    parts[1] = String(Number(parts[1]) + 1);
    expect((await get('/justice/catalog.json', parts.join('.'))).status).toBe(401);
  });
});

describe('kept apart from MAAI', () => {
  it('a visitor opens no route of MAAI, the bot or the trading desk', async () => {
    const guest = await signIn();
    const value = guest.split('=')[1];
    // Also offered under the name of MAAI's own cookie.
    const names = [guest, `${owner.split('=')[0]}=${value}`];
    for (const cookie of names) {
      for (const r of listRoutes(api)) {
        const res = await raw(site.port, r.method, `/api${r.path}`, { headers: { cookie } });
        expect(res.status, `${r.method} ${r.path}`).toBe(401);
      }
      for (const p of ['/bot/v1/commands', '/trade/v1/orders']) expect((await get(p, cookie)).status, p).not.toBe(200);
    }
  });
  it('MAAI\'s own session does not open the platform', async () => {
    expect((await get('/api/admin/justice', owner)).status).toBe(200);
    expect((await get('/justice/catalog.json', owner)).status).toBe(401);
    expect((await get('/justice/catalog.json', `maai_guest=${owner.split('=')[1]}`)).status).toBe(401);
  });
  it('nothing under /justice falls through to MAAI', async () => {
    for (const p of ['/justice/api/status', '/justice/x']) expect((await get(p)).status).toBe(401);
    expect((await post('/justice/api/unlock', { pin: PASSWORD })).status).toBe(404);
  });
});

describe('«افهم العدل»', () => {
  const question = { messages: [{ role: 'user', content: 'محتوى المنصة\n\nالسؤال: ما ناجز؟' }] };
  const answer = { content: [{ type: 'text', text: 'منصة.' }] } as never;
  it('needs a visitor session', async () => {
    expect((await post('/justice/ask', question)).status).toBe(401);
    expect((await post('/justice/ask', question, owner)).status).toBe(401);
    expect(create).not.toHaveBeenCalled();
  });
  it('answers, keeping the platform text apart for the cache', async () => {
    vi.mocked(create).mockResolvedValue(answer);
    const res = await post('/justice/ask', question, await signIn());
    expect(res.json()).toEqual({ text: 'منصة.' });
    const sent = vi.mocked(create).mock.calls[0][0];
    expect(sent).toMatchObject({ purpose: 'justice-ask', standIn: false });
    expect(sent.messages[0].content).toMatchObject([{ text: 'محتوى المنصة', cache_control: { type: 'ephemeral' } }, { text: 'السؤال: ما ناجز؟' }]);
  });
  it('takes a follow-up question, which brings the content it needs with it', async () => {
    vi.mocked(create).mockResolvedValue(answer);
    const cookie = await signIn();
    const now = { role: 'user', content: `${'محتوى '.repeat(3500)}\n\nالسؤال: وما خدماته؟` };
    const earlier = [{ role: 'user', content: 'ما ناجز؟' }, { role: 'assistant', content: 'منصة.' }];
    expect((await post('/justice/ask', { messages: [...earlier, now] }, cookie)).status).toBe(200);
    expect(vi.mocked(create).mock.calls[0][0].messages[2].content).toBe(now.content);
    // An earlier message is only what was asked or answered.
    expect((await post('/justice/ask', { messages: [earlier[0], { role: 'assistant', content: now.content }, now] }, cookie)).status).toBe(400);
  });
  it('stops at the daily count and the monthly amount, and only the assistant', async () => {
    vi.mocked(create).mockResolvedValue(answer);
    const cookie = await signIn();
    state.justice.ask.perDay = 1;
    expect((await post('/justice/ask', question, cookie)).status).toBe(200);
    expect((await post('/justice/ask', question, cookie)).status).toBe(429);
    state.justice.ask.perDay = 30;
    state.justice.ask.monthlyUsd = 0;
    expect((await post('/justice/ask', question, cookie)).status).toBe(429);
    expect(create).toHaveBeenCalledTimes(1);
    expect((await get('/justice/catalog.json', cookie)).status).toBe(200);
  });
  it('refuses what is not a conversation', async () => {
    const cookie = await signIn();
    for (const messages of [undefined, [], [{ role: 'system', content: 'x' }], [{ role: 'user', content: 5 }], [{ role: 'user', content: 'x' }, { role: 'assistant', content: 'y' }], Array(15).fill({ role: 'user', content: 'x' })]) {
      expect((await post('/justice/ask', { messages }, cookie)).status).toBe(400);
    }
  });

  it('when the knowledge base is installed, the server finds the sections itself and sends those with their links', async () => {
    const dir = '/tmp/claude-0/justice-site/platform';
    fs.mkdirSync(dir, { recursive: true });
    const rows = [
      { g: 'نظرة عامة', t: 'فئات المنصة', id: 'home', x: 'المنصة فيها خمسة أقسام.', ov: 1 },
      { g: 'شرح الخدمات', t: 'إصدار وكالة إلكترونية', id: 'svc-wakala', x: 'لإصدار وكالة إلكترونية حدد الموكل والوكيل والبنود ثم أصدرها.' },
      ...Array.from({ length: 24 }, (_, i) => ({ g: 'شرح الخدمات', t: `خدمة ${i}`, id: `svc-${i}`, x: `شرح الخدمة رقم ${i}.` })),
    ];
    fs.writeFileSync(`${dir}/kb.jsonl`, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    fs.writeFileSync(`${dir}/kb-version.txt`, 'الإصدار: 48\n');
    try {
      vi.mocked(create).mockResolvedValue(answer);
      const cookie = await signIn();
      // The page still sends its big content; the server ignores it and retrieves from the question itself.
      const body = { messages: [{ role: 'user', content: `${'حشو '.repeat(2000)}\n\nالسؤال: كيف أصدر وكالة إلكترونية؟` }] };
      const res = await post('/justice/ask', body, cookie);
      expect(res.status).toBe(200);
      const sent = vi.mocked(create).mock.calls[0][0];
      // The system prompt is the retrieval one, and the content is server-built from the right section — no links in it.
      expect(sent.system).toContain('الخادم يُلحقها');
      expect(sent.system).toContain('مستشار المرفق العدلي');
      const content = sent.messages[sent.messages.length - 1].content as string;
      expect(typeof content).toBe('string');
      expect(content.startsWith('محتوى المنصة:')).toBe(true);
      expect(content).toContain('لإصدار وكالة إلكترونية'); // the right section's body was retrieved
      expect(content).toContain('السؤال: كيف أصدر وكالة إلكترونية؟');
      expect(content).not.toContain('حشو'); // the page's padding never reaches the model
      expect(content).not.toContain('/justice/#'); // the model gets clean content; the server adds the links
      // The server appends «الأقسام:» with the right section as a titled link.
      const out = res.json() as { text: string };
      expect(out.text).toContain('الأقسام:');
      expect(out.text).toContain('[إصدار وكالة إلكترونية](https://maaigit.onrender.com/justice/#svc-wakala)');
      // An apology (the model prefixes §) is returned stripped, with no section links.
      vi.mocked(create).mockResolvedValue({ content: [{ type: 'text', text: '§هذا خارج نطاق المنصة.' }] } as never);
      const sorry = (await post('/justice/ask', { messages: [{ role: 'user', content: 'ما عاصمة فرنسا؟' }] }, cookie)).json() as { text: string };
      expect(sorry.text).toBe('هذا خارج نطاق المنصة.');
      expect(sorry.text).not.toContain('الأقسام:');
      expect(sorry.text).not.toContain('§');
    } finally {
      fs.rmSync(`${dir}/kb.jsonl`, { force: true });
      fs.rmSync(`${dir}/kb-version.txt`, { force: true });
    }
  });
});

describe('Admin → Platform access', () => {
  it('changes who answers only after the chosen model has answered, and never shows the key', async () => {
    const put = (model: unknown) => raw(site.port, 'PUT', '/api/admin/justice/answerer', { body: JSON.stringify({ model }), headers: { cookie: owner } });
    expect((await raw(site.port, 'PUT', '/api/admin/justice/answerer', { body: '{"model":"m"}' })).status).toBe(401);
    expect((await put('m')).status).toBe(502); // no key set
    process.env.JUSTICE_AI_KEY = 'xai-secret-test';
    let status = 500;
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'جاهز' } }] }), { status })));
    try {
      expect((await put('m')).status).toBe(502);
      expect(state.justice.ask.model).toBeUndefined();
      status = 200;
      const res = await put('m');
      expect(res.json()).toMatchObject({ ask: { model: 'm', provider: { name: 'xAI (Grok)' } } });
      expect(res.body).not.toContain('xai-secret-test');
      expect((await put(5)).status).toBe(400);
      expect(state.justice.ask.model).toBe('m');
      await put('');
      expect(state.justice.ask.model).toBeUndefined();
    } finally {
      delete process.env.JUSTICE_AI_KEY;
      vi.unstubAllGlobals();
    }
  });
  it('adds, changes and removes people, checking what is typed and logging each change', async () => {
    const add = (body: unknown) => post('/api/admin/justice/people', body, owner);
    expect((await add({ name: 'أحمد', phone: '12' })).status).toBe(400);
    expect((await add({ name: 'أحمد', phone: '0500000001' })).status).toBe(400); // already there
    const added = (await add({ name: 'أحمد', org: '', phone: '0500000003', expiresOn: '2027-01-01' })).json() as { people: { id: string; phone: string; inContacts: boolean }[] };
    const p = added.people[1];
    expect(p).toMatchObject({ phone: '966500000003', inContacts: false, active: true });
    const ended = await raw(site.port, 'POST', `/api/admin/justice/people/${p.id}/end-sessions`, { headers: { cookie: owner } });
    expect(ended.json()).toMatchObject({ people: [{}, { rev: 1 }] });
    expect((await raw(site.port, 'DELETE', `/api/admin/justice/people/${p.id}`, { headers: { cookie: owner } })).status).toBe(200);
    expect(state.justice.people).toHaveLength(1);
    expect(state.audit.slice(0, 3).map((a) => a.event).join()).toMatch(/removed.*ended.*given/);
    expect((await raw(site.port, 'PATCH', '/api/admin/justice', { body: JSON.stringify({ perDay: 5, monthlyUsd: -1 }), headers: { cookie: owner } })).status).toBe(400);
    expect(state.justice.ask.perDay).toBe(30);
  });
});
