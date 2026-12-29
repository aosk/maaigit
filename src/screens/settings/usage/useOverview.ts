import { useSyncExternalStore } from 'react';
import type { AdminOverview } from '../../../../shared/types';
import { api } from '../../../api';
import { useOnRefresh } from '../../../refresh';

/**
 * What the server keeps for the control centre's usage, agents, audit and monitoring sections. One reader for however
 * many sections show it: read when the first one opens, then every ten seconds while the screen is showing and
 * whenever the app is refreshed, quietly. A section opened later starts from what was last read. `reload` reads it
 * again now (quietly when asked to).
 */
interface Overview {
  data: AdminOverview | null;
  error: string;
}
let last: Overview = { data: null, error: '' };
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
let reading: Promise<void> | undefined;

function reload(background = false): void {
  // Several sections asking at once are one read.
  reading ??= api
    .admin(background)
    .then(
      (data) => void (last = { data, error: '' }),
      (e: Error) => void (last = { data: last.data, error: e.message }),
    )
    .finally(() => {
      reading = undefined;
      listeners.forEach((tell) => tell());
    });
}

function subscribe(tell: () => void): () => void {
  listeners.add(tell);
  if (listeners.size === 1) {
    reload();
    timer = setInterval(() => document.hidden || reload(true), 10_000);
  }
  return () => {
    listeners.delete(tell);
    if (!listeners.size) clearInterval(timer);
  };
}

export function useOverview(): Overview & { reload: (background?: boolean) => void } {
  const now = useSyncExternalStore(subscribe, () => last);
  useOnRefresh(() => reload(true));
  return { ...now, reload };
}
