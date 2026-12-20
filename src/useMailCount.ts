import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import { SEEN_CHANGED, emailStillUnread } from './inboxSeen';
import { useOnRefresh } from './refresh';

type Count = { unread: number | null; unreadMail?: { key: string; at: string }[] };

/** What the tab shows: Gmail's unread emails, less the ones opened in maai on this phone. */
const shownCount = (c: Count): number | null => (c.unread === null ? null : c.unreadMail ? c.unreadMail.filter((m) => emailStillUnread(m.key, m.at)).length : c.unread);

/**
 * Unread Gmail count (null when Gmail isn't connected), checked every 5 minutes, and again at once when an email
 * is opened, marked or deleted in maai. No AI involved.
 */
export function useMailCount(): number | null {
  const [count, setCount] = useState<Count | null>(null);
  const check = useCallback(() => api.mailCount().then(setCount).catch(() => {}), []);
  const [, setTick] = useState(0);
  useEffect(() => {
    void check();
    const timer = setInterval(check, 5 * 60_000);
    // Opening one changes the number here and now; a deletion is asked of the server again.
    const changed = () => {
      setTick((x) => x + 1);
      void check();
    };
    window.addEventListener(SEEN_CHANGED, changed);
    return () => {
      clearInterval(timer);
      window.removeEventListener(SEEN_CHANGED, changed);
    };
  }, [check]);
  useOnRefresh(() => void check());
  return count ? shownCount(count) : null;
}
