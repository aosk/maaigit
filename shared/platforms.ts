// ---------- «منصاتي»: the platforms the user added to follow ----------

/** Why a check got no good answer. */
type PlatformWhy = 'bad-address' | 'refused-address' | 'unreachable' | 'timeout' | 'server-error' | 'too-many-redirects';

/** A platform the user added: is it answering, how fast, and (when set up) its own numbers. */
export interface PlatformView {
  id: string;
  name: string;
  url: string;
  addedAt: string;
  /** Tell the user when it stops answering, and when it answers again. */
  alert: boolean;
  /** unknown: not checked yet. */
  state: 'up' | 'down' | 'unknown';
  /** The last check: the answer's HTTP status, how long it took, and when. */
  status?: number;
  ms?: number;
  why?: PlatformWhy;
  checkedAt?: string;
  /** Since when it has not answered. */
  downSince?: string;
  /** The last day's checks, oldest first; `ms` is null where it did not answer. Kept in memory, so fewer after a restart. */
  checks: { at: string; ms: number | null }[];
  /** The share of those checks that got an answer, 0 to 100. */
  uptime?: number;
  /** Its own monitoring page, read with a key kept on the server under this name. */
  numbers?: { url: string; keyName: string; keySet: boolean };
}

export interface PlatformInput {
  name?: string;
  url?: string;
  alert?: boolean;
  /** The monitoring page's address; empty takes it away. */
  numbersUrl?: string;
}

/** What the server keeps for an added platform. */
export interface StoredPlatform {
  id: string;
  name: string;
  url: string;
  addedAt: string;
  alert: boolean;
  /** Since when it has not answered, and whether the user was told: kept so a restart does not tell them twice. */
  downSince?: string;
  alerted?: boolean;
  numbersUrl?: string;
  /** The name of the environment variable holding the key for its numbers: PLATFORM_KEY_<n>, given by the server. */
  keyName?: string;
}
