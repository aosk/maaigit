import { pushRecent } from './doors';

/** The settings opened lately, kept on this device only. */
const KEY = 'maai.cc.recent';

export function readRecent(): string[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function noteRecent(id: string): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(pushRecent(readRecent(), id)));
  } catch {
    // private mode: nothing is remembered
  }
}
