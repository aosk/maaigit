// ---------- The justice platform's front door (/justice/) ----------

/** Someone allowed into the platform. */
export interface JusticePerson {
  id: string;
  name: string;
  org: string;
  /** Digits only, international form. */
  phone: string;
  enabled: boolean;
  /** Last day they may enter (YYYY-MM-DD, Riyadh); absent: no end. */
  expiresOn?: string;
  lastLogin?: string;
  logins: number;
  /** Raised to end every session they have. */
  rev: number;
}

/** One line of the sign-in log. Never holds a code. */
export interface JusticeAttempt {
  at: string;
  phone: string;
  name?: string;
  what: 'sent' | 'not-allowed' | 'limited' | 'send-failed' | 'signed-in' | 'wrong-code';
}

export interface JusticeState {
  open: boolean;
  /** How long a visitor stays signed in. */
  sessionHours: number;
  people: JusticePerson[];
  log: JusticeAttempt[];
  /** Sessions signed out one by one: id → when it would have ended (ms). */
  revoked: Record<string, number>;
  ask: {
    perDay: number;
    monthlyUsd: number;
    used: Record<string, { day: string; count: number }>;
    /** The other company's model that answers in Claude's place (its key is JUSTICE_AI_KEY); absent: Claude. */
    model?: string;
    /** The most that model may cost in a day, by MAAI's estimate; past it Claude answers. */
    otherDailyUsd: number;
    /** What that model answered this month, and what it cost today, by MAAI's estimate. */
    other?: { month: string; questions: number; input: number; output: number; usd?: number; day?: string; dayUsd?: number };
    /** The last time it could not answer and Claude did, or nobody. */
    otherFailure?: { at: string; why: string };
  };
  lastFailure?: { at: string; why: string };
}

/** What My platforms → Justice platform shows. */
export interface JusticeView {
  open: boolean;
  sessionHours: number;
  /** inContacts: the number is saved in the user's phone. */
  people: (JusticePerson & { inContacts: boolean; active: boolean })[];
  log: JusticeAttempt[];
  /** ready: someone can answer. provider: whose key JUSTICE_AI_KEY is; absent when it is not set. */
  ask: { perDay: number; monthlyUsd: number; spent: number; ready: boolean; model?: string; provider?: { name: string; problem?: string; typed?: boolean; suggested?: string }; otherDailyUsd: number; other: { questions: number; tokens: number; usd: number; dayUsd: number }; choices?: { name: string; input: number; output: number }[]; otherFailure?: { at: string; why: string } };
  channel: { botOnline: boolean; twilio: boolean; lastFailure?: { at: string; why: string } };
  files: { ready: boolean; count: number; uploadedAt?: string; title?: string; kb?: number };
  /** The consultant's knowledge base (the uploaded skill): whether it is installed, its version and section count. */
  skill: { ready: boolean; version?: string; count?: number; uploadedAt?: string };
}
