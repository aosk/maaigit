import type { Person, Team } from '../shared/types';
import { latinDigits } from './digits';

/** The rules behind «People & numbers», kept free of React so they can be tested. */

export type PeopleFilter = 'all' | 'team' | 'quiet' | 'mine';

/** A number as the server keeps it (digits, a local 05… or 5… made international), or '' when it cannot be one. */
export function asPhone(raw: string): string {
  let digits = latinDigits(raw).replace(/\D/g, '');
  if (/^05\d{8}$/.test(digits)) digits = `966${digits.slice(1)}`;
  if (/^5\d{8}$/.test(digits)) digits = `966${digits}`;
  return digits.length >= 8 && digits.length <= 15 ? digits : '';
}

/** What was typed looks like a number being written, not a name. */
export const looksLikePhone = (raw: string): boolean => /^[\s+\d()٠-٩۰-۹.-]{5,}$/.test(raw.trim());

const fold = (s: string) => s.toLowerCase().replace(/[\u064B-\u0652\u0640]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه');

/** The rows a filter and a search leave; the search reads names, and numbers by their digits. */
export function filterPeople(people: Person[], filter: PeopleFilter, query: string, teamId = ''): Person[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  const digits = latinDigits(query).replace(/\D/g, '');
  return people.filter((p) => {
    if (filter === 'team' && (teamId ? !p.teamIds.includes(teamId) : p.teamIds.length === 0)) return false;
    if (filter === 'quiet' && !p.quiet) return false;
    if (filter === 'mine' && p.mine.length === 0) return false;
    if (!words.length) return true;
    const name = fold(p.name ?? '');
    return words.every((w) => name.includes(w)) || (digits.length >= 3 && p.phone.includes(digits.replace(/^0/, '')));
  });
}

/** How many rows each filter would show. */
export function countPeople(people: Person[]): Record<PeopleFilter, number> {
  return { all: people.length, team: people.filter((p) => p.teamIds.length > 0).length, quiet: people.filter((p) => p.quiet).length, mine: people.filter((p) => p.mine.length > 0).length };
}

/** The names of a person's teams, in the order of the teams. */
export const teamNames = (person: Person, teams: Team[]): string[] => teams.filter((t) => person.teamIds.includes(t.id)).map((t) => t.name);

/** The first letter of a name, for the round mark beside it. */
export const initial = (name?: string): string => [...(name ?? '').trim()][0]?.toUpperCase() ?? '#';

export interface PastedLine {
  line: number;
  name: string;
  phone: string;
  /** Why the line cannot be added as it is. */
  problem?: 'phone' | 'name' | 'twice';
}

/**
 * A pasted list, one person a line: a name and a number in either order, apart by a comma, a tab, a dash or just a
 * space ("Fahad, 0550000001", "0550000001 Fahad"). Empty lines are skipped; a line without a usable number, or
 * without a name, or with a number already seen above, says which.
 */
export function parsePeopleLines(text: string): PastedLine[] {
  const seen = new Set<string>();
  const out: PastedLine[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = latinDigits(raw).trim();
    if (!line) return;
    // The number is the longest run of digits, spaces, dashes and brackets, with its leading plus.
    const runs = line.match(/\+?\d[\d\s().-]{6,}\d/g) ?? [];
    const run = runs.sort((a, b) => b.replace(/\D/g, '').length - a.replace(/\D/g, '').length)[0] ?? '';
    const phone = asPhone(run);
    const name = line.replace(run, ' ').replace(/[,،;|\t]+/g, ' ').replace(/^[\s:-]+|[\s:-]+$/g, '').replace(/\s+/g, ' ').slice(0, 80);
    const problem = !phone ? 'phone' : seen.has(phone) ? 'twice' : !name ? 'name' : undefined;
    if (phone) seen.add(phone);
    out.push({ line: i + 1, name, phone, ...(problem ? { problem } : {}) });
  });
  return out;
}
