/** Opening the «add a person or a number» sheet from anywhere, and telling the lists when people changed. */

export interface QuickAddStart {
  name?: string;
  phone?: string;
}

const OPEN = 'maai:quick-add';
const CHANGED = 'maai:people-changed';

export const openQuickAdd = (start: QuickAddStart = {}): void => {
  window.dispatchEvent(new CustomEvent<QuickAddStart>(OPEN, { detail: start }));
};

export function onQuickAdd(fn: (start: QuickAddStart) => void): () => void {
  const heard = (e: Event) => fn((e as CustomEvent<QuickAddStart>).detail ?? {});
  window.addEventListener(OPEN, heard);
  return () => window.removeEventListener(OPEN, heard);
}

export const peopleChanged = (): void => {
  window.dispatchEvent(new Event(CHANGED));
};

export function onPeopleChanged(fn: () => void): () => void {
  window.addEventListener(CHANGED, fn);
  return () => window.removeEventListener(CHANGED, fn);
}
