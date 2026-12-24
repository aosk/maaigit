/**
 * Moves an open MAAI to a new version. A phone keeps the app in memory for days, so a release would only show after
 * closing it. On coming back to the app, the page the server has now is compared with the one running, and the app
 * reloads on the same screen: at once when nothing would be lost, else at the next change of screen.
 */

/** What the person did on a screen (a draft made, a key shown once) is kept on it for this long. */
const KEEP_MS = 60 * 60_000;
/** The version last moved to: a page that still comes back old is not reloaded again and again. */
const TRIED = 'maai.updatedTo';

/** The built files a page loads: their names change with their content. Empty in development. */
export const versionOf = (html: string): string => [...new Set(html.match(/\/assets\/[\w.-]+\.(?:js|css)/g) ?? [])].sort().join(' ');

export interface Now {
  /** Text typed and still on the screen. */
  typed: boolean;
  /** A message, a sheet or a dialog is open. */
  viewOpen: boolean;
  /** Something is being sent or saved. */
  sending: boolean;
  speaking: boolean;
  /** Since the last thing done on this screen. */
  sinceActionMs: number;
}
export const safeToUpdate = (n: Now): boolean => !n.typed && !n.viewOpen && !n.sending && !n.speaking && n.sinceActionMs > KEEP_MS;

let sending = 0;
let actedAt = -Infinity;

/** Wraps anything that sends or saves: the app does not reload during it, nor soon after on the same screen. */
export async function acting<T>(work: Promise<T>): Promise<T> {
  sending += 1;
  actedAt = Date.now();
  try {
    return await work;
  } finally {
    sending -= 1;
    actedAt = Date.now();
  }
}

export function watchForUpdates(): void {
  const running = versionOf(document.documentElement.outerHTML);
  if (!running) return;
  let waiting = '';
  const typedIn = new Set<HTMLInputElement | HTMLTextAreaElement>();

  const now = (): Now => ({
    typed: [...typedIn].some((el) => el.isConnected && el.value !== ''),
    viewOpen: Boolean((window.history.state as { maaiSub?: string } | null)?.maaiSub) || document.querySelector('[role="dialog"]') !== null,
    sending: sending > 0,
    speaking: 'speechSynthesis' in window && window.speechSynthesis.speaking,
    sinceActionMs: Date.now() - actedAt,
  });
  const update = () => {
    if (!waiting || document.hidden || !safeToUpdate(now())) return;
    try {
      if (sessionStorage.getItem(TRIED) === waiting) return;
      sessionStorage.setItem(TRIED, waiting);
    } catch {
      return; // without a note of it, a reload could repeat for ever
    }
    window.location.reload();
  };
  const check = async () => {
    if (document.hidden) return;
    try {
      const res = await fetch('/', { cache: 'no-store', signal: AbortSignal.timeout(10_000) });
      const latest = res.ok ? versionOf(await res.text()) : '';
      waiting = latest && latest !== running ? latest : '';
    } catch {
      return; // offline or restarting: asked again next time
    }
    update();
  };

  document.addEventListener('visibilitychange', () => void check());
  document.addEventListener('input', (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) typedIn.add(e.target);
  });
  window.addEventListener('hashchange', () => {
    actedAt = -Infinity;
    // These two may open with something to do (a question to send, one source to show), which a reload would lose.
    if (/^#\/?(assistant|inbox)/.test(window.location.hash)) return;
    // After the new screen is drawn, so what was typed on the one left no longer counts.
    setTimeout(update, 0);
  });
}
