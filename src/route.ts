/** Moving between screens. Hash routes (#/assistant) so links work without any server setup. No browser globals here, so the routing can be tested on its own. */

export type Route = 'today' | 'assistant' | 'inbox' | 'stocks' | 'news' | 'settings' | 'profile' | 'admin';
const ROUTES: Route[] = ['today', 'assistant', 'inbox', 'stocks', 'news', 'settings', 'profile', 'admin'];

/** Sections of the admin portal; their links (#/admin/agents, or plain #agents) open the portal there. Keep in step with Admin.tsx SECTIONS. */
const ADMIN_SECTIONS = ['usage', 'agents', 'audit'] as const;

/** Addresses that moved out of the admin portal into the control centre (old links and old notifications still open the right place). */
const BOT = '#/settings/whatsapp/bot-status';
const MOVED: Record<string, string> = {
  'admin/platform': '#/settings/platforms/justice',
  platform: '#/settings/platforms/justice',
  'admin/bots': BOT,
  bots: BOT,
  'admin/device': BOT,
  device: BOT,
};
/** Where a moved address now is; nothing for an address that did not move. */
export const movedHash = (hash: string): string | undefined => MOVED[hash.replace(/^#\/?/, '')];

/** The route a hash names. */
export function routeFromHash(hash: string): Route {
  const name = (movedHash(hash) ?? hash).replace(/^#\/?/, '');
  if (name.startsWith('admin/') || (ADMIN_SECTIONS as readonly string[]).includes(name)) return 'admin';
  // The doors of the control centre (#/settings/people) are parts of the Settings screen.
  if (name.startsWith('settings/')) return 'settings';
  return ROUTES.includes(name as Route) ? (name as Route) : 'today';
}
