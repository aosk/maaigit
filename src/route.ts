/** Moving between screens. Hash routes (#/assistant) so links work without any server setup. No browser globals here, so the routing can be tested on its own. */

export type Route = 'today' | 'assistant' | 'inbox' | 'stocks' | 'news' | 'settings' | 'profile';
const ROUTES: Route[] = ['today', 'assistant', 'inbox', 'stocks', 'news', 'settings', 'profile'];

/**
 * Addresses that moved: the admin portal is gone, and each of its sections is a section of the control centre. Old
 * links, old notifications and the desktop bot's "open the admin page" still open the right place.
 */
const MONITOR = '#/settings/monitor';
const JUSTICE = '#/settings/platforms/justice';
const BOT = '#/settings/whatsapp/bot-status';
const USAGE = '#/settings/monitor/usage-hosting';
const AGENTS = '#/settings/monitor/agents';
const LOG = '#/settings/alerts/audit';
const MOVED: Record<string, string> = {
  admin: MONITOR,
  'admin/platform': JUSTICE,
  platform: JUSTICE,
  'admin/bots': BOT,
  bots: BOT,
  'admin/device': BOT,
  device: BOT,
  'admin/usage': USAGE,
  usage: USAGE,
  'admin/cloud': '#/settings/monitor/usage-claude',
  'admin/agents': AGENTS,
  agents: AGENTS,
  'admin/audit': LOG,
  audit: LOG,
};
/** Where a moved address now is; nothing for an address that did not move. Anything else under the old portal opens Monitoring. */
export const movedHash = (hash: string): string | undefined => {
  const name = hash.replace(/^#\/?/, '').replace(/\/$/, '');
  return MOVED[name] ?? (name.startsWith('admin/') ? MONITOR : undefined);
};

/** The route a hash names. */
export function routeFromHash(hash: string): Route {
  const name = (movedHash(hash) ?? hash).replace(/^#\/?/, '');
  // The doors of the control centre (#/settings/people) are parts of the Settings screen.
  if (name.startsWith('settings/')) return 'settings';
  return ROUTES.includes(name as Route) ? (name as Route) : 'today';
}
