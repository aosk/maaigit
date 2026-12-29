import { describe, expect, it } from 'vitest';
import { peopleFrom } from './people.js';

const names: Record<string, string> = { '966500000003': 'Known Caller' };
const nameOf = (phone: string) => names[phone];
const member = (phone: string, name: string, teamIds: string[], lang = 'ar') => ({ phone, name, teamIds, lang });

describe('people and numbers: one row per number', () => {
  it('lists a team member with their teams and language', () => {
    expect(peopleFrom({ members: [member('966500000001', 'Team One', ['t1', 't2'], 'en')], quiet: [] }, nameOf)).toEqual([
      { phone: '966500000001', name: 'Team One', teamIds: ['t1', 't2'], lang: 'en', quiet: false, mine: [] },
    ]);
  });

  it('puts everything a number is used for on the same row', () => {
    const people = peopleFrom({ members: [member('966500000001', 'Team One', ['t1'])], quiet: ['966500000001'], orderPhone: '966500000001', alertPhone: '966500000001' }, nameOf);
    expect(people).toHaveLength(1);
    expect(people[0]).toMatchObject({ teamIds: ['t1'], quiet: true, mine: ['orders', 'alerts'] });
  });

  it('names a number that is only on the never-answer list from the contacts, when it is there', () => {
    const people = peopleFrom({ members: [], quiet: ['966500000003', '966500000004'] }, nameOf);
    expect(people.map((p) => [p.phone, p.name])).toEqual([['966500000003', 'Known Caller'], ['966500000004', undefined]]);
  });

  it('keeps the name from the team list over the one in the contacts', () => {
    expect(peopleFrom({ members: [member('966500000003', 'As The Team Knows', ['t1'])], quiet: [] }, nameOf)[0].name).toBe('As The Team Knows');
  });

  it('shows the named first, by name, then the rest by number', () => {
    const people = peopleFrom({ members: [member('966500000009', 'Zed', ['t1']), member('966500000008', 'Abe', ['t1'])], quiet: ['966500000007', '966500000002'] }, nameOf);
    expect(people.map((p) => p.name ?? p.phone)).toEqual(['Abe', 'Zed', '966500000002', '966500000007']);
  });

  it('does not share the team list with the row it hands out', () => {
    const m = member('966500000001', 'Team One', ['t1']);
    peopleFrom({ members: [m], quiet: [] }, nameOf)[0].teamIds.push('t9');
    expect(m.teamIds).toEqual(['t1']);
  });

  it('is empty when nothing is set', () => {
    expect(peopleFrom({ members: [], quiet: [] }, nameOf)).toEqual([]);
  });
});
