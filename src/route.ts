/** Moving between screens. Hash routes (#/assistant) so links work without any server setup. No browser globals here, so the routing can be tested on its own. */

export type Route = 'today' | 'assistant' | 'inbox' | 'stocks' | 'news' | 'settings' | 'profile' | 'admin';
const ROUTES: Route[] = ['today', 'assistant', 'inbox', 'stocks', 'news', 'settings', 'profile', 'admin'];

/** Sections of the admin portal; their links (#/admin/agents, or plain #agents) open the portal there. Keep in step with Admin.tsx SECTIONS. */
const ADMIN_SECTIONS = ['usage', 'bots', 'platform', 'agents', 'audit'] as const;

/** The route a hash names. */
export function routeFromHash(hash: string): Route {
  const name = hash.replace(/^#\/?/, '');
  if (name.startsWith('admin/') || (ADMIN_SECTIONS as readonly string[]).includes(name)) return 'admin';
  // The doors of the control centre (#/settings/people) are parts of the Settings screen.
  if (name.startsWith('settings/')) return 'settings';
  return ROUTES.includes(name as Route) ? (name as Route) : 'today';
}
