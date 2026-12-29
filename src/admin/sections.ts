import { ChartUp, Chat, Gear, Key, Person, Sun } from '../components/Icons';

/**
 * The admin portal, six sections picked in the side menu (#/admin/<section>). Overview is health first: what needs
 * you, then every part by area. The menu shows how many things need you, so a glance tells whether to open it.
 */
export const SECTIONS = [
  { id: '', label: 'Overview', short: 'Overview', icon: Sun },
  { id: 'usage', label: 'Usage & cost', short: 'Usage', icon: ChartUp },
  { id: 'bots', label: 'Bots', short: 'Bots', icon: Chat },
  { id: 'platform', label: 'Platform access', short: 'Platform', icon: Person },
  { id: 'agents', label: 'Agents', short: 'Agents', icon: Gear },
  { id: 'audit', label: 'Keys & audit', short: 'Keys', icon: Key },
];

/** The app screen the portal was opened from, to go back to (or «يومك»). */
export const backTo = () => {
  try {
    const r = sessionStorage.getItem('maai.beforeAdmin');
    return r && r !== 'admin' ? `#/${r}` : '#/today';
  } catch {
    return '#/today';
  }
};
/** Old addresses, from before the sections were merged. */
const MOVED: Record<string, string> = { health: '', integrations: '', device: 'bots', cloud: 'usage' };

/** Which admin section the address points at: #/admin/bots (or an old #/admin/device link). */
export const readSection = () => {
  const name = window.location.hash.replace(/^#\/?(admin\/?)?/, '');
  if (name in MOVED) return MOVED[name];
  return SECTIONS.some((s) => s.id === name) ? name : '';
};
