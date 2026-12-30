// ---------- Admin: what MAAI costs and uses, and the keys it holds ----------

import type { DeskId } from './trading.js';
import type { AgentSetting, AuditEntry, StatusInfo } from './types.js';

/** What a Claude request was for, so token use can be split by feature. */
export type UsagePurpose =
  | 'chat'
  /** The cheap first pass that picks which chat tools to offer this turn (see server/ai/route.ts). */
  | 'chat-route'
  /** Orders to the user's laptop, turned into steps (see server/laptop.ts). */
  | 'laptop'
  | 'briefing'
  | 'email-digest'
  | 'email-draft'
  | 'whatsapp'
  | 'team-replies'
  | 'courier'
  /** A platform visitor's question to «مستشار المرفق العدلي» (see server/justice/ask.ts). */
  | 'justice-ask'
  | 'voice-fix'
  | 'news'
  /** Before the trading agents were counted one by one (kept for older rows). */
  | 'trading'
  | 'trading-news'
  | 'trading-decision'
  | 'trading-calendar'
  | 'trading-holders'
  | 'trading-review'
  | 'trading-shariah'
  | 'trading-ask'
  | 'trading-lessons'
  | 'trading-fundamentals'
  | 'trading-challenge'
  /** The cheaper model asked the same as the decision agent on a paper desk, to compare (never acted on). */
  | 'trading-shadow';

/** The trading desk a request was made for. */
export type UsageDesk = DeskId;

/** One day's Claude use for one feature. `input` excludes tokens read from the cache, which are in `cached`. */
export interface UsageRow {
  /** YYYY-MM-DD in the app's time zone. */
  day: string;
  purpose: UsagePurpose;
  /** Trading agents only: which desk (Saudi, US, crypto) the request was for. */
  desk?: UsageDesk;
  input: number;
  cached: number;
  output: number;
  requests: number;
  /** Times the saved answer was reused because nothing had changed (no tokens spent). */
  hits?: number;
  /** Estimated cost in US dollars (tokens and web searches), and how many web searches were run. */
  cost?: number;
  searches?: number;
}

/** What Anthropic reports about a rate limit, from the headers of the latest answer. */
export interface RateLimitInfo {
  limit?: number;
  remaining?: number;
  /** When the window resets (ISO). */
  resetAt?: string;
}

/** The Anthropic account's own numbers for the key MAAI uses, read from Anthropic's cloud. */
export interface CloudUsage {
  fetchedAt: string;
  /** The key MAAI uses, never in full: how it ends, and what Anthropic calls it if it could be matched. */
  key: { hint: string; matched: boolean; name?: string; id?: string; status?: string; scope?: string };
  /** Latest rate limits Anthropic reported (from the last request MAAI made). */
  limits?: { updatedAt: string; requests?: RateLimitInfo; tokens?: RateLimitInfo; inputTokens?: RateLimitInfo; outputTokens?: RateLimitInfo };
  /** Whether the Admin API could be read (usage and cost). */
  reports: 'ok' | 'needs-admin-key' | 'error';
  /** Tokens per day for the last 30 days, for this key when it could be matched, otherwise the whole organization. */
  days: { day: string; uncachedInput: number; cacheRead: number; cacheWrite: number; output: number }[];
  scope: 'key' | 'organization';
  /** Cost in US dollars for the whole organization (Anthropic does not split cost by key). */
  cost?: { last30: number; today: number; days: { day: string; usd: number }[] };
  message?: string;
}

/** The services MAAI knows keys for (where to renew them, and whose expiry emails to trust). */
export type KeyService = 'anthropic' | 'xai' | 'render' | 'openai' | 'groq' | 'google' | 'asana' | 'twilio' | 'github' | 'other';

/** A reminder to renew an API key: its name and expiry, never the key itself. */
export interface ApiKeyEntry {
  id: string;
  name: string;
  service: KeyService;
  /** Where it is used: the environment variable on Render (e.g. ANTHROPIC_API_KEY). */
  envVar?: string;
  /** The day it expires (YYYY-MM-DD); none when it does not expire or is not known. */
  expiresOn?: string;
  note?: string;
  /** Added by the user, found in an expiry email, or detected from MAAI's own settings. */
  source: 'user' | 'email' | 'detected';
  /** The email it was found in, by number. */
  emailUid?: number;
  addedAt: string;
  renewedAt?: string;
}

/** A key as the control centre shows it. */
export interface ApiKeyView extends ApiKeyEntry {
  daysLeft?: number;
  /** Green beyond 14 days, amber within 14, red within 3 or expired; none without a date. */
  level: 'low' | 'medium' | 'high' | 'none';
  /** Its environment variable is set on this server. */
  inUse: boolean;
  renewUrl?: string;
}

/** How heavy a use is: green, amber or red in the control centre. */
export type UsageLevel = 'low' | 'medium' | 'high';

/** One measure of use against its limit. */
export interface Gauge {
  used: number;
  limit?: number;
  /** Used as a share of the limit (for CPU and memory, the peak of the period). */
  pct?: number;
  level?: UsageLevel;
  unit: string;
  /** Recent values, oldest first, for a small chart. */
  series?: number[];
}

/** One service in the Render workspace and what it costs a month (estimated from Render's prices). */
export interface RenderService {
  id: string;
  name: string;
  type: string;
  plan: string;
  suspended: boolean;
  diskGB?: number;
  computeUsd: number;
  diskUsd: number;
  monthlyUsd: number;
  url?: string;
  dashboardUrl?: string;
  /** This is the service MAAI runs on. */
  self: boolean;
  note?: string;
}

/** Render, where MAAI runs: this machine now, and (with RENDER_API_KEY) the workspace's services, cost and traffic. */
export interface RenderUsage {
  checkedAt: string;
  local: { memory: Gauge; cpu: Gauge; disk?: Gauge; uptimeSec: number; node: string };
  reports: 'ok' | 'needs-key' | 'error';
  message?: string;
  services?: RenderService[];
  monthly?: { usd: number; level: UsageLevel; running: number; suspended: number; free: number; idleUsd: number };
  self?: {
    cpu?: Gauge;
    memory?: Gauge;
    bandwidth?: { last30MB: number; projectedMonthMB: number; includedMB: number; level: UsageLevel; series: number[] };
    requests?: { total24h: number; errors24h: number; errorRate: number; level: UsageLevel; series: number[] };
  };
}

/** The monthly limit on what the AI costs for WhatsApp (estimated dollars). */
export interface WhatsAppBudget {
  /** YYYY-MM. */
  month: string;
  spent: number;
  /** Told at `first` and `second`; stops at `stop` until approved, then at `max`. */
  first: number;
  second: number;
  stop: number;
  max: number;
  /** Where it stops now: `stop`, or `max` once approved. */
  cap: number;
  approved: boolean;
  paused: boolean;
  /** Stopped at `stop`, waiting for the user to agree to `max`. */
  needsApproval: boolean;
}

export interface AdminOverview {
  counts: {
    events: number;
    reminders: number;
    proposals: number;
    approved: number;
    cancelled: number;
    drafts: number;
    chats: number;
  };
  approvalRate: number | null;
  agents: AgentSetting[];
  audit: AuditEntry[];
  status: StatusInfo;
  usage: { inputTokens: number; outputTokens: number; requests: number };
  /** Claude use per day and feature, the last 30 days. */
  usageLog: UsageRow[];
  whatsappBudget: WhatsAppBudget;
}
