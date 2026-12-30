import type { PeopleView, Person, Team, TeamMember } from '../shared/types.js';
import { contactNameOf } from './contacts.js';
import { state } from './store.js';

/** Where the numbers MAAI treats in a special way are kept, each in its own part of the settings. */
interface Sources {
  members: TeamMember[];
  quiet: string[];
  orderPhone?: string;
  alertPhone?: string;
}

/**
 * Every such number once, with all it is used for: the people in the teams, the numbers never answered
 * automatically, and the user's own numbers. People with a name come first, by name; the rest by number.
 */
export function peopleFrom(from: Sources, nameOf: (phone: string) => string | undefined): Person[] {
  const byPhone = new Map<string, Person>();
  const at = (phone: string): Person => {
    let person = byPhone.get(phone);
    if (!person) byPhone.set(phone, (person = { phone, teamIds: [], quiet: false, mine: [] }));
    return person;
  };
  for (const m of from.members) Object.assign(at(m.phone), { name: m.name, teamIds: [...m.teamIds], lang: m.lang, ...(m.aka?.length ? { aka: [...m.aka] } : {}) });
  for (const phone of from.quiet) at(phone).quiet = true;
  if (from.orderPhone) at(from.orderPhone).mine.push('orders');
  if (from.alertPhone) at(from.alertPhone).mine.push('alerts');
  for (const person of byPhone.values()) if (!person.name) person.name = nameOf(person.phone) || undefined;
  return [...byPhone.values()].sort((a, b) => Number(!a.name) - Number(!b.name) || (a.name ?? '').localeCompare(b.name ?? '', 'ar') || a.phone.localeCompare(b.phone));
}

export function peopleView(): PeopleView {
  const teams: Team[] = state.teams;
  return {
    teams,
    people: peopleFrom({ members: state.teamMembers, quiet: state.replyRules.quiet, orderPhone: state.bot.orderPhone, alertPhone: state.teamSettings.alertPhone }, contactNameOf),
  };
}
