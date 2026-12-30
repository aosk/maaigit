import { confirmSession } from './inboxCache';
import { acting } from './update';
import type { AddressCard } from '../shared/vcard';
import type { AgentId, Decider, DeskId, TradeLimits, TradeMode, TradeStyle, TradingState } from '../shared/trading';
import type { AuthenticationResponseJSON, PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON, RegistrationResponseJSON } from '@simplewebauthn/browser';
import type {
  AdminOverview,
  ProfileCategory,
  ProfileFact,
  ProfileInfo,
  UploadInfo,
  AgentSetting,
  AsanaControl,
  AsanaOverview,
  AsanaProject,
  AsanaTask,
  AppAlert,
  Briefing,
  BriefingFacts,
  ChatChoice,
  ChatEvent,
  CalendarEvent,
  CloudUsage,
  RenderUsage,
  JusticeView,
  PlatformInput,
  PlatformView,
  ApiKeyEntry,
  ApiKeyView,
  ChatTurn,
  InboxMessage,
  Lang,
  NewsDigest,
  NotifyPrefs,
  NotifyStatus,
  InboxFeed,
  HealthReport,
  ContactCount,
  ReplyMode,
  ReplyRules,
  SentMessage,
  BotOverview,
  Proposal,
  Reminder,
  MonitorResult,
  StatusInfo,
  StreamEvent,
  TodayData,
  Tone,
  CourierLogEntry,
  CourierSettings,
  Duty,
  Team,
  TeamMember,
  TeamSettings,
  TeamsView,
  PeopleView,
  WhatsAppBudget,
} from '../shared/types';

/** A new Asana task, as typed in a form. */
export interface NewAsanaTask {
  name: string;
  notes: string;
  dueOn: string;
  projectGid: string;
}

interface JusticePersonInput {
  name: string;
  org: string;
  phone: string;
  expiresOn: string;
}

export const LOCKED_EVENT = 'maai:locked';

/** `background` marks the app's own automatic refreshes, which must not count as someone using it (see the Face ID lock). */
/** The host answers these while MAAI restarts after an update (about a minute). */
const RESTARTING = new Set([502, 503, 504]);

/** Sent by the app itself, not something the person did. */
const OWN = new Set(['/active', '/sync']);
function request(...args: Parameters<typeof ask>): Promise<Response> {
  const [method, url, , background] = args;
  return method === 'GET' || background || OWN.has(url) ? ask(...args) : acting(ask(...args));
}

async function ask(method: string, url: string, body?: unknown, background = false, signal?: AbortSignal): Promise<Response> {
  const send = () =>
    fetch(`/api${url}`, {
      method,
      signal,
      headers: { ...(body === undefined ? {} : { 'Content-Type': body instanceof Blob ? body.type : 'application/json' }), ...(background ? { 'X-Maai-Background': '1' } : {}) },
      body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body),
    });
  let res = await send();
  // Reading is safe to repeat: while MAAI restarts, wait and try again (up to about 40 seconds) instead of showing an error.
  for (const wait of [3000, 7000, 12_000, 18_000]) {
    if (method !== 'GET' || !RESTARTING.has(res.status) || signal?.aborted) break;
    await new Promise((r) => setTimeout(r, wait));
    res = await send();
  }
  if (RESTARTING.has(res.status)) throw new Error(restartingMessage());
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string; kind?: string; face?: boolean };
    // Not signed in yet: show the PIN or password screen instead of an error.
    if (res.status === 401 && data.error === 'locked') window.dispatchEvent(new CustomEvent(LOCKED_EVENT, { detail: { kind: data.kind, face: data.face === true } }));
    throw new Error(data.error ?? `Request failed (${res.status})`);
  }
  return res;
}

/** In the app's language: MAAI is restarting (an update), not broken. */
const restartingMessage = () =>
  document.documentElement.lang === 'ar' ? '«معي» يُعاد تشغيله بعد تحديث. جرّب بعد دقيقة.' : 'MAAI is restarting after an update. Try again in a minute.';

/**
 * Turns a failed raw-body fetch (uploads and contacts — the few calls that cannot go through `ask`) into the same
 * thrown error `ask` would: the friendly "restarting" message on a 502/503/504, the Face ID lock event on a locked
 * 401, else the server's own error or the fallback. Keeps these calls in step with every other one.
 */
async function rawFailure(res: Response, fallback: string): Promise<never> {
  if (RESTARTING.has(res.status)) throw new Error(restartingMessage());
  const data = (await res.json().catch(() => ({}))) as { error?: string; kind?: string; face?: boolean };
  if (res.status === 401 && data.error === 'locked') window.dispatchEvent(new CustomEvent(LOCKED_EVENT, { detail: { kind: data.kind, face: data.face === true } }));
  throw new Error(data.error ?? fallback);
}

/** Which «أسهمي» desk the trading calls work on: Tadawul, or the US (chosen on the screen). */
export type TradingMarket = DeskId;
let tradingMarket: TradingMarket = 'sa';
export const setTradingMarket = (m: TradingMarket) => {
  tradingMarket = m;
};
/** A trading address for a desk: the US desk's carry ?market=us. */
export const onMarket = (path: string, market: TradingMarket = tradingMarket) => (market === 'sa' ? path : `${path}${path.includes('?') ? '&' : '?'}market=${market}`);

async function call<T>(method: string, url: string, body?: unknown, background = false): Promise<T> {
  const res = await request(method, url, body, background);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

/** How long a reply may go without a single byte (the server sends a keep-alive every 15 s) before it is given up on. */
const IDLE_MS = 60_000;

/** Reads server-sent events ("data: {...}" blocks) and resolves with the final reply. */
async function readStream(res: Response, onEvent: (e: ChatEvent) => void, idleMs = IDLE_MS): Promise<{ reply: string; proposals: Proposal[]; choices?: ChatChoice[] }> {
  if (!res.body) throw new Error('This browser cannot read live replies.');
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  // A phone that went to sleep or lost signal leaves the socket half open: without this the screen would wait for ever.
  let stalled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      stalled = true;
      void reader.cancel().catch(() => {});
    }, idleMs);
  };
  let buffer = '';
  try {
    arm();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      arm();
      buffer += value;
      let cut;
      while ((cut = buffer.indexOf('\n\n')) >= 0) {
        const line = buffer.slice(0, cut).split('\n').find((l) => l.startsWith('data: '));
        buffer = buffer.slice(cut + 2);
        if (!line) continue;
        const event = JSON.parse(line.slice(6)) as StreamEvent;
        if (event.type === 'done') return { reply: event.reply, proposals: event.proposals, ...(event.choices?.length ? { choices: event.choices } : {}) };
        if (event.type === 'error') throw new Error(event.error);
        onEvent(event);
      }
    }
  } finally {
    clearTimeout(timer);
    void reader.cancel().catch(() => {});
  }
  throw new Error(
    stalled
      ? 'The connection stopped responding. Check your signal, then open the assistant again: the answer may already be there.'
      : 'The connection closed before MAAI finished. Try again.',
  );
}

export interface Passkey {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt?: string;
}

export const api = {
  // /status sits behind the sign-in, so an answer proves the session is good: the saved Inbox may be shown.
  /** Where the user is now: prayer times and the clock follow. */
  /** The monitoring numbers of the user's other site, for the last `days` days. */
  monitoring: (days: number, fresh = false) => call<MonitorResult>('GET', `/monitoring?days=${days}${fresh ? '&fresh=1' : ''}`),
  setLocation: (place: { latitude: number; longitude: number; timezone: string; name: string }) => call<StatusInfo['location']>('PUT', '/location', place),
  status: () => call<StatusInfo>('GET', '/status').then((s) => (confirmSession(), s)),
  unlock: (pin: string) => call<void>('POST', '/unlock', { pin }),
  logout: (everywhere = false) => call<void>('POST', '/logout', { everywhere }),
  setLockMinutes: (minutes: number) => call<{ minutes: number }>('PUT', '/security/lock', { minutes }),
  // Face ID: sign in without the password, and set it up or remove it once signed in.
  passkeyLoginOptions: () => call<PublicKeyCredentialRequestOptionsJSON>('POST', '/passkey/login/options', {}),
  passkeyLogin: (response: AuthenticationResponseJSON) => call<void>('POST', '/passkey/login', { response }),
  passkeys: () => call<Passkey[]>('GET', '/passkeys'),
  passkeyRegisterOptions: (password: string) => call<PublicKeyCredentialCreationOptionsJSON>('POST', '/passkeys/options', { password }),
  passkeyRegister: (response: RegistrationResponseJSON, name: string, password: string) => call<{ id: string }>('POST', '/passkeys', { response, name, password }),
  deletePasskey: (id: string) => call<void>('DELETE', `/passkeys/${encodeURIComponent(id)}`),
  today: (background = false) => call<TodayData>('GET', '/today', undefined, background),
  /** Tells the server someone is using MAAI, so the Face ID lock does not close it. */
  active: () => call<void>('POST', '/active', {}),
  briefing: (lang: Lang) => call<Briefing>('GET', `/briefing?lang=${lang}`),
  briefingFacts: (lang: Lang, background = false) => call<BriefingFacts>('GET', `/briefing/facts?lang=${lang}`, undefined, background),
  addEvent: (e: { title: string; start: string; minutes: number }) => call<CalendarEvent>('POST', '/events', e),
  reminderDone: (id: string) => call<Reminder>('POST', `/reminders/${id}/done`, { done: true }),

  chat: () => call<{ turns: ChatTurn[]; proposals: Proposal[] }>('GET', '/chat'),
  chatSuggestions: (lang: Lang) => call<{ suggestions: string[] }>('GET', `/chat/suggestions?lang=${lang}`, undefined, true),
  /** Uploads a photo or PDF for the assistant; answers with the id to attach to the next message. */
  upload: async (file: Blob, name: string): Promise<UploadInfo> => {
    const res = await acting(fetch('/api/uploads', { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-Filename': encodeURIComponent(name) }, body: file }));
    if (!res.ok) await rawFailure(res, `Upload failed (${res.status})`);
    return (await res.json()) as UploadInfo;
  },
  /** Streams MAAI's progress (thinking, steps, reply text) and resolves with the final reply. `signal` abandons it (the screen was left). */
  send: async (text: string, lang: Lang, onEvent: (e: ChatEvent) => void, attachments: string[] = [], signal?: AbortSignal, voice?: Lang, spoken = false) =>
    acting(readStream(await request('POST', '/chat/stream', { text, lang, attachments, voice, spoken }, false, signal), onEvent)),
  /** What was said to the assistant, recorded by the app: written out on the user's own computer. Fails with the reason as the message. */
  hear: async (audio: ArrayBuffer, lang: Lang): Promise<string> => {
    const res = await acting(fetch(`/api/chat/hear?lang=${lang}`, { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: audio, signal: AbortSignal.timeout(60_000) }));
    const data = (await res.json().catch(() => ({}))) as { text?: string; error?: string; why?: string; kind?: string; face?: boolean };
    if (res.status === 401 && data.error === 'locked') window.dispatchEvent(new CustomEvent(LOCKED_EVENT, { detail: { kind: data.kind, face: data.face === true } }));
    // A code, not a sentence: the screen words it, and falls back to the phone's recogniser on some. MAAI itself answers
    // 503 with its reason (the computer is away); the same status without one is the host, while MAAI restarts.
    if (!res.ok || !data.text) throw new Error(data.why ?? (res.status === 401 ? 'locked' : RESTARTING.has(res.status) ? 'restarting' : 'error'));
    return data.text;
  },
  contacts: () => call<ContactCount>('GET', '/contacts'),
  // StockSmart
  trading: (background = false, market?: TradingMarket) => call<TradingState>('GET', onMarket('/trading', market), undefined, background),
  tradingHalt: (reason?: string) => call<TradingState>('POST', onMarket('/trading/halt'), { reason }),
  tradingResume: () => call<TradingState>('POST', onMarket('/trading/resume'), {}),
  tradingCautionEnd: () => call<TradingState>('POST', onMarket('/trading/caution/end'), {}),
  tradingStyle: (style: TradeStyle) => call<TradingState>('PUT', onMarket('/trading/style'), { style }),
  tradingCautionAuto: (on: boolean) => call<TradingState>('PUT', onMarket('/trading/caution-auto'), { on }),
  tradingDecider: (decider: Decider) => call<TradingState>('PUT', onMarket('/trading/decider'), { decider }),
  tradingResolve: (orderId: string, executed: boolean) => call<TradingState>('POST', onMarket(`/trading/orders/${encodeURIComponent(orderId)}/resolve`), { executed }),
  tradingMode: (mode: TradeMode, confirm?: string) => call<TradingState>('POST', onMarket('/trading/mode'), { mode, confirm }),
  tradingLimits: (limits: Partial<TradeLimits>) => call<TradingState>('PUT', onMarket('/trading/limits'), limits),
  tradingDirective: (text: string) => call<TradingState>('POST', onMarket('/trading/directives'), { text }),
  tradingRemoveDirective: (id: string) => call<TradingState>('DELETE', onMarket(`/trading/directives/${id}`)),
  tradingExcluded: (excluded: string[]) => call<TradingState>('PUT', onMarket('/trading/excluded'), { excluded }),
  tradingAgent: (id: AgentId, enabled: boolean) => call<TradingState>('POST', onMarket(`/trading/agents/${id}`), { enabled }),
  tradingAsk: (question: string, lang: Lang) => call<{ answer: string }>('POST', onMarket('/trading/ask'), { question, lang }),
  tradingRound: () => call<TradingState>('POST', onMarket('/trading/round'), {}),
  tradingReplay: () => call<TradingState>('POST', onMarket('/trading/replay'), {}),
  tradingReview: () => call<TradingState>('POST', onMarket('/trading/review'), {}),
  tradingShariahCheck: () => call<TradingState>('POST', onMarket('/trading/shariah/check'), {}),
  tradingBotKey: () => call<{ key: string; signSecret: string }>('POST', onMarket('/trading/bot/key'), {}),
  tradingRevokeBot: () => call<TradingState>('DELETE', onMarket('/trading/bot/key')),
  /** The cards were read from the file in the browser; only names, numbers, emails and companies are sent. */
  importContacts: async (cards: AddressCard[]): Promise<ContactCount> => {
    const res = await acting(fetch('/api/contacts/import', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(cards) }));
    if (!res.ok) await rawFailure(res, `Import failed (${res.status})`);
    return (await res.json()) as ContactCount;
  },
  clearContacts: () => call<ContactCount>('DELETE', '/contacts'),
  // Teams and follow-ups
  teams: () => call<TeamsView>('GET', '/teams'),
  people: () => call<PeopleView>('GET', '/people'),
  addTeam: (name: string) => call<Team>('POST', '/teams', { name }),
  updateTeam: (id: string, patch: { name?: string; offDays?: number[] }) => call<Team>('PATCH', `/teams/${encodeURIComponent(id)}`, patch),
  deleteTeam: (id: string) => call<void>('DELETE', `/teams/${encodeURIComponent(id)}`),
  saveMember: (member: { phone: string; name: string; teamIds: string[]; lang?: string; aka?: string[] }) => call<TeamMember>('PUT', '/team-members', member),
  deleteMember: (phone: string) => call<void>('DELETE', `/team-members/${encodeURIComponent(phone)}`),
  sent: () => call<{ messages: SentMessage[] }>('GET', '/sent', undefined, true),
  /** Why the microphone heard nothing, as the phone reported it (times and yes/no only), for the server log. */
  micTrace: (trace: string) => call<void>('POST', '/chat/mic-trace', { trace }, true),
  teamContacts: (q: string) => call<AddressCard[]>('GET', `/team-contacts?q=${encodeURIComponent(q)}`),
  addDuty: (duty: { title: string; phone: string; due: string; teamId?: string }) => call<Duty>('POST', '/duties', duty),
  updateDuty: (id: string, patch: { status?: 'done' | 'cancelled'; due?: string }) => call<Duty>('PATCH', `/duties/${encodeURIComponent(id)}`, patch),
  saveTeamSettings: (patch: Partial<TeamSettings>) => call<TeamSettings>('PUT', '/team-settings', patch),
  courier: () => call<{ settings: CourierSettings; log: CourierLogEntry[] }>('GET', '/courier'),
  saveCourier: (patch: Partial<CourierSettings>) => call<CourierSettings>('PUT', '/courier', patch),
  profile: () => call<ProfileInfo>('GET', '/profile'),
  addFact: (text: string, category: ProfileCategory) => call<ProfileFact>('POST', '/profile/facts', { text, category }),
  updateFact: (id: string, change: { text?: string; category?: ProfileCategory; pinned?: boolean }) => call<ProfileFact>('PATCH', `/profile/facts/${id}`, change),
  deleteFact: (id: string) => call<void>('DELETE', `/profile/facts/${id}`),
  useProfile: (enabled: boolean) => call<ProfileInfo>('PUT', '/profile/enabled', { enabled }),
  forgetProfile: () => call<void>('DELETE', '/profile'),
  approveRemember: (id: string, fact: { text: string; category: ProfileCategory }) => call<Proposal>('POST', `/proposals/${id}/approve`, fact),
  resetChat: () => call<void>('POST', '/chat/reset'),
  approveDevice: (id: string, task: string) => call<Proposal>('POST', `/proposals/${id}/approve`, { task }),
  approve: (id: string, start?: string) => call<Proposal>('POST', `/proposals/${id}/approve`, { start }),
  approveEmail: (id: string, mail: { to: string; subject: string; body: string; addMeeting?: boolean; calendarOnly?: boolean }) => call<Proposal>('POST', `/proposals/${id}/approve`, mail),
  approveWhatsApp: (id: string, reply: { body: string; addMeeting?: boolean; calendarOnly?: boolean }) => call<Proposal>('POST', `/proposals/${id}/approve`, reply),
  approveAsana: (id: string, change: { comment: string; complete: boolean; dueOn: string }) => call<Proposal>('POST', `/proposals/${id}/approve`, change),
  cancel: (id: string) => call<Proposal>('POST', `/proposals/${id}/cancel`, {}),

  inbox: () => call<InboxMessage[]>('GET', '/inbox'),
  addMessage: (m: { from: string; phone?: string; email?: string; text: string }) => call<InboxMessage>('POST', '/inbox', m),
  emailReply: (id: string, mail: { to: string; subject: string; body: string }) => call<InboxMessage>('POST', `/inbox/${id}/email`, mail),
  draft: (id: string, tone: Tone, lang: Lang) => call<{ draft: string; summary: string }>('POST', `/inbox/${id}/draft`, { tone, lang }),
  inboxFeed: (lang: Lang, refresh = false, background = false) => call<InboxFeed>('GET', `/inbox/feed?lang=${lang}${refresh ? '&refresh=1' : ''}`, undefined, background),
  labelFeedItem: (key: string, needsReply: 'yes' | 'no' | null) => call<void>('POST', '/inbox/feed/label', { key, needsReply }),
  sendWhatsApp: (id: string, body: string) => call<InboxMessage>('POST', `/inbox/${id}/whatsapp`, { body }),
  saveContact: (id: string, name: string) => call<{ name: string; onPhone: boolean }>('POST', `/inbox/${id}/contact`, { name }),
  replied: (id: string) => call<InboxMessage>('POST', `/inbox/${id}/replied`, {}),
  deleteMessage: (id: string) => call<void>('DELETE', `/inbox/${id}`),

  calendarFeed: () => call<{ https: string; webcal: string }>('GET', '/calendar/feed'),
  /** Re-reads calendars, Asana and Gmail on the server now. */
  sync: () => call<{ at: string; problems: string[] }>('POST', '/sync'),
  asana: () => call<AsanaOverview>('GET', '/asana'),
  asanaCheck: () => call<{ user: string; email?: string; workspaces: { name: string; open: number }[]; shown: number; cachedAt?: string; error?: string }>('GET', '/asana/check'),
  asanaProjects: () => call<AsanaProject[]>('GET', '/asana/projects'),
  asanaCreate: (task: NewAsanaTask) => call<AsanaTask>('POST', '/asana/tasks', task),
  asanaComplete: (gid: string, done: boolean) => call<void>('POST', `/asana/tasks/${gid}/complete`, { done }),
  asanaSetDue: (gid: string, dueOn: string) => call<void>('POST', `/asana/tasks/${gid}/due`, { dueOn }),
  asanaControls: (gid: string) => call<AsanaControl[]>('GET', `/asana/tasks/${gid}/controls`),
  asanaSetStatus: (gid: string, change: { type: AsanaControl['type']; optionGid: string; fieldGid?: string }) => call<void>('POST', `/asana/tasks/${gid}/status`, change),
  approveAsanaNew: (id: string, task: NewAsanaTask) => call<Proposal>('POST', `/proposals/${id}/approve`, task),
  /** Moves one inbox email to Gmail's Trash. */
  trashMail: (uid: number) => call<{ ok: boolean }>('POST', `/mail/${uid}/trash`),
  mailCount: () => call<{ unread: number | null; total?: number; unreadMail?: { key: string; at: string }[] }>('GET', '/mail/count', undefined, true),
  news: (lang: Lang) => call<NewsDigest>('GET', `/news?lang=${lang}`),
  refreshNews: (lang: Lang) => call<NewsDigest>('POST', '/news/refresh', { lang }),
  notify: () => call<NotifyStatus>('GET', '/notify'),
  setNotifyPrefs: (p: Partial<NotifyPrefs>) => call<NotifyPrefs>('PATCH', '/notify/prefs', p),
  subscribe: (subscription: PushSubscription, lang: Lang) => call<void>('POST', '/notify/subscribe', { subscription: subscription.toJSON(), lang }),
  unsubscribe: (endpoint: string) => call<void>('POST', '/notify/unsubscribe', { endpoint }),
  testNotify: () => call<void>('POST', '/notify/test'),
  sendBriefing: () => call<void>('POST', '/notify/briefing'),
  alerts: (since: string) => call<AppAlert[]>('GET', `/alerts?since=${encodeURIComponent(since)}`, undefined, true),

  /** «منصاتي»: the platforms the user added to follow. */
  platforms: (background = false) => call<{ platforms: PlatformView[] }>('GET', '/platforms', undefined, background),
  addPlatform: (p: PlatformInput) => call<{ platforms: PlatformView[] }>('POST', '/platforms', p),
  updatePlatform: (id: string, p: PlatformInput) => call<{ platforms: PlatformView[] }>('PATCH', `/platforms/${encodeURIComponent(id)}`, p),
  removePlatform: (id: string) => call<{ platforms: PlatformView[] }>('DELETE', `/platforms/${encodeURIComponent(id)}`),
  checkPlatform: (id: string) => call<{ platforms: PlatformView[] }>('POST', `/platforms/${encodeURIComponent(id)}/check`),
  platformNumbers: (id: string, days: number, fresh = false) => call<MonitorResult>('GET', `/platforms/${encodeURIComponent(id)}/numbers?days=${days}${fresh ? '&fresh=1' : ''}`),
  justice: (background = false) => call<JusticeView>('GET', '/admin/justice', undefined, background),
  setJustice: (change: { open?: boolean; perDay?: number; monthlyUsd?: number; otherDailyUsd?: number }) => call<JusticeView>('PATCH', '/admin/justice', change),
  justiceModels: () => call<{ models: string[] }>('GET', '/admin/justice/models'),
  setJusticeAnswerer: (model: string) => call<JusticeView>('PUT', '/admin/justice/answerer', { model }),
  addJusticePerson: (p: JusticePersonInput) => call<JusticeView>('POST', '/admin/justice/people', p),
  updateJusticePerson: (id: string, p: Partial<JusticePersonInput> & { enabled?: boolean }) => call<JusticeView>('PATCH', `/admin/justice/people/${encodeURIComponent(id)}`, p),
  removeJusticePerson: (id: string) => call<JusticeView>('DELETE', `/admin/justice/people/${encodeURIComponent(id)}`),
  endJusticeSessions: (id: string) => call<JusticeView>('POST', `/admin/justice/people/${encodeURIComponent(id)}/end-sessions`),
  uploadJusticeFiles: (zip: File) => call<JusticeView>('PUT', '/admin/justice/files', new Blob([zip], { type: 'application/zip' })),
  uploadJusticeSkill: (zip: File) => call<JusticeView>('PUT', '/admin/justice/skill', new Blob([zip], { type: 'application/zip' })),
  approveWhatsAppBudget: () => call<WhatsAppBudget>('POST', '/admin/whatsapp-budget/approve'),
  adminCloud: (refresh = false) => call<CloudUsage>('GET', `/admin/cloud${refresh ? '?refresh=1' : ''}`),
  adminKeys: () => call<ApiKeyView[]>('GET', '/admin/keys'),
  adminAddKey: (entry: Partial<ApiKeyEntry>) => call<ApiKeyView[]>('POST', '/admin/keys', entry),
  adminUpdateKey: (id: string, change: Partial<ApiKeyEntry> & { renewed?: boolean }) => call<ApiKeyView[]>('PUT', `/admin/keys/${encodeURIComponent(id)}`, change),
  adminRemoveKey: (id: string) => call<ApiKeyView[]>('DELETE', `/admin/keys/${encodeURIComponent(id)}`),
  adminRender: (refresh = false) => call<RenderUsage>('GET', `/admin/render${refresh ? '?refresh=1' : ''}`),
  admin: (background = false) => call<AdminOverview>('GET', '/admin', undefined, background),
  setAgent: (id: AgentSetting['id'], enabled: boolean) => call<AgentSetting>('PATCH', `/admin/agents/${id}`, { enabled }),
  health: (background = false) => call<HealthReport>('GET', '/admin/health', undefined, background),
  bot: (background = false) => call<BotOverview>('GET', '/admin/bot', undefined, background),
  botKey: () => call<BotOverview & { key: string }>('POST', '/admin/bot/key', {}),
  botDisconnect: () => call<BotOverview>('DELETE', '/admin/bot/key'),
  setReplyMode: (mode: ReplyMode) => call<BotOverview>('PATCH', '/admin/bot/mode', { mode }),
  setReplyWait: (seconds: number) => call<BotOverview>('PATCH', '/admin/bot/reply-wait', { seconds }),
  setReplyRules: (rules: Partial<ReplyRules>) => call<BotOverview>('PATCH', '/admin/bot/reply-rules', rules),
  orderUltron: (text: string) => call<BotOverview>('POST', '/admin/bot/ultron', { text }),
  answerLaptop: (id: string, yes: boolean) => call<BotOverview>('POST', `/admin/bot/ultron/${encodeURIComponent(id)}`, { yes }),
  restartBot: () => call<BotOverview>('POST', '/admin/bot/restart', {}),
  setOrderPhone: (phone: string) => call<BotOverview>('PUT', '/admin/bot/order-phone', { phone }),
  lockOrders: () => call<BotOverview>('POST', '/admin/bot/order-lock', {}),
  setOrderPin: (pin: string) => call<BotOverview>('PUT', '/admin/bot/order-pin', { pin }),
};
