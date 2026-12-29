import { useCallback, useEffect, useState } from 'react';
import type { AdminOverview } from '../../../../shared/types';
import { api } from '../../../api';
import { useOnRefresh } from '../../../refresh';

/**
 * What the server keeps for the control centre's usage, agents, audit and monitoring sections: read when the section
 * opens, then again every ten seconds while the screen is showing and whenever the app is refreshed, quietly.
 * `reload` reads it again now (quietly when asked to).
 */
export function useOverview(): { data: AdminOverview | null; error: string; reload: (background?: boolean) => void } {
  const [data, setData] = useState<AdminOverview | null>(null);
  const [error, setError] = useState('');
  const reload = useCallback((background = false) => {
    api.admin(background).then((d) => { setData(d); setError(''); }).catch((e: Error) => setError(e.message));
  }, []);
  useEffect(() => {
    reload();
    const timer = setInterval(() => document.hidden || reload(true), 10_000);
    return () => clearInterval(timer);
  }, [reload]);
  useOnRefresh(() => reload(true));
  return { data, error, reload };
}
