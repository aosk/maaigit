import { describe, expect, it } from 'vitest';
import type { Person, Team } from '../shared/types';
import { asPhone, countPeople, filterPeople, initial, looksLikePhone, parsePeopleLines, teamNames } from './people';

const person = (phone: string, more: Partial<Person> = {}): Person => ({ phone, teamIds: [], quiet: false, mine: [], ...more });
const people = [
  person('966500000001', { name: 'أحمد الأول', teamIds: ['t1'] }),
  person('966500000002', { name: 'Noura Second', teamIds: ['t1', 't2'], quiet: true }),
  person('966500000003', { quiet: true }),
  person('966500000004', { mine: ['orders', 'alerts'] }),
];

describe('people: a number as the server keeps it', () => {
  it('makes a local mobile number international, in any digits and with any spacing', () => {
    expect(['0550000001', '550000001', '+966 55 000 0001', '٠٥٥٠٠٠٠٠٠١', '۰۵۵۰۰۰۰۰۰۱', '(055) 000-0001'].map(asPhone)).toEqual(Array(6).fill('966550000001'));
  });

  it('keeps a foreign number as it is, and refuses what is too short or too long', () => {
    expect(asPhone('+44 20 7946 0000')).toBe('442079460000');
    expect([asPhone('12345'), asPhone('1234567890123456'), asPhone('abc')]).toEqual(['', '', '']);
  });

  it('tells a number being typed from a name', () => {
    expect(['0550', '+966 55', '٠٥٥٠٠'].map(looksLikePhone)).toEqual([false, true, true]);
    expect(['فهد', 'Fahad 2', ''].map(looksLikePhone)).toEqual([false, false, false]);
  });
});

describe('people: the list', () => {
  it('counts what each filter shows', () => {
    expect(countPeople(people)).toEqual({ all: 4, team: 2, quiet: 2, mine: 1 });
  });

  it('filters by team, by one team, by never answered, and by the user’s own numbers', () => {
    const phones = (list: Person[]) => list.map((p) => p.phone.slice(-1)).join('');
    expect(phones(filterPeople(people, 'all', ''))).toBe('1234');
    expect(phones(filterPeople(people, 'team', ''))).toBe('12');
    expect(phones(filterPeople(people, 'team', '', 't2'))).toBe('2');
    expect(phones(filterPeople(people, 'quiet', ''))).toBe('23');
    expect(phones(filterPeople(people, 'mine', ''))).toBe('4');
  });

  it('finds a name whatever the hamza, and a number by some of its digits, local or not', () => {
    expect(filterPeople(people, 'all', 'احمد').map((p) => p.phone)).toEqual(['966500000001']);
    expect(filterPeople(people, 'all', 'second noura').map((p) => p.phone)).toEqual(['966500000002']);
    expect(filterPeople(people, 'all', '0003').map((p) => p.phone)).toEqual(['966500000003']);
    expect(filterPeople(people, 'all', '050000000').length).toBe(4);
    expect(filterPeople(people, 'all', '٠٠٠٤').map((p) => p.phone)).toEqual(['966500000004']);
    expect(filterPeople(people, 'quiet', 'noura').map((p) => p.phone)).toEqual(['966500000002']);
    expect(filterPeople(people, 'all', 'nobody')).toEqual([]);
  });

  it('names a person’s teams in the order of the teams, and marks them by their first letter', () => {
    const teams = [{ id: 't2', name: 'Finance' }, { id: 't1', name: 'Projects' }] as Team[];
    expect(teamNames(people[1], teams)).toEqual(['Finance', 'Projects']);
    expect([initial('noura'), initial(' أحمد'), initial(undefined), initial('')]).toEqual(['N', 'أ', '#', '#']);
  });
});

describe('people: a pasted list', () => {
  it('reads a name and a number in either order, apart by a comma, a tab, a dash or a space', () => {
    const lines = parsePeopleLines('Fahad One, 0550000001\n0550000002\tSara Two\nKhalid Three - +966 55 000 0003\nمها الرابعة ٠٥٥٠٠٠٠٠٠٤\n\n  \n');
    expect(lines.map((l) => [l.name, l.phone, l.problem])).toEqual([
      ['Fahad One', '966550000001', undefined],
      ['Sara Two', '966550000002', undefined],
      ['Khalid Three', '966550000003', undefined],
      ['مها الرابعة', '966550000004', undefined],
    ]);
    expect(lines.map((l) => l.line)).toEqual([1, 2, 3, 4]);
  });

  it('says what is wrong with a line it cannot add', () => {
    const lines = parsePeopleLines('No Number Here\n0550000001\nFahad, 0550000001\nSara 12345');
    expect(lines.map((l) => l.problem)).toEqual(['phone', 'name', 'twice', 'phone']);
  });

  it('keeps a number inside a name out of the way of the real one', () => {
    expect(parsePeopleLines('Office 2 Riyadh, 0550000009')[0]).toMatchObject({ name: 'Office 2 Riyadh', phone: '966550000009' });
  });
});
