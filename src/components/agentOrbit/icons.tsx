import type { ReactNode } from 'react';

export const ICON: Record<string, ReactNode> = {
  technical: <><path d="M3 3v18h18" /><path d="m7 15 4-4 3 3 6-7" /></>,
  news: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M7 9h6M7 13h10M7 16h7" /></>,
  decision: <><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="4" /><circle cx="12" cy="12" r=".6" /></>,
  risk: <><path d="M12 3 4.5 6v6c0 4.5 3.2 8 7.5 9 4.3-1 7.5-4.5 7.5-9V6z" /><path d="m9 12 2.2 2.2L15.5 10" /></>,
  executor: <path d="M13 3 5 14h6l-1 7 8-11h-6z" />,
  fundamentals: <path d="M5 20V11M12 20V5M19 20v-6" />,
  calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></>,
  second: <><path d="M4 5h11v8H9l-3 3v-3H4z" /><path d="M15 9h5v8h-2v3l-3-3h-4" /></>,
  holders: <><circle cx="9" cy="8" r="3.2" /><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6" /><path d="M16 5.5a3 3 0 0 1 0 5.6M18 14.5c1.9.7 3 2.6 3 5" /></>,
  scoring: <><circle cx="12" cy="12" r="8.5" /><path d="m8.5 12.5 2.5 2.5 4.5-5" /></>,
  review: <><rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 4h6v3H9zM9 12h6M9 16h4" /></>,
  shariah: <path d="M19 14.5A8 8 0 1 1 10 4a6.5 6.5 0 0 0 9 10.5z" />,
  market: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c3 3.2 3 14.8 0 18M12 3c-3 3.2-3 14.8 0 18" /></>,
  broker: <path d="M3 10 12 4l9 6M5 10v8M9.7 10v8M14.3 10v8M19 10v8M3 20.5h18" />,
};
