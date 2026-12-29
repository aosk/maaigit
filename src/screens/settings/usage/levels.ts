import type { UsageLevel } from '../../../../shared/types';

/** Low, medium and high use: green, amber, red, the same everywhere they are shown. */
export const levelOf = (value: number, medium: number, high: number): UsageLevel => (value >= high ? 'high' : value >= medium ? 'medium' : 'low');
const RANK: Record<UsageLevel, number> = { low: 0, medium: 1, high: 2 };
export const worstLevel = (levels: (UsageLevel | undefined)[]): UsageLevel => levels.reduce<UsageLevel>((w, l) => (l && RANK[l] > RANK[w] ? l : w), 'low');
