// ---------- Teams: reminders to the user's people, with their answers tracked ----------

/** A group the user follows up with (Najiz, estates, lawyers…). */
export interface Team {
  id: string;
  name: string;
  /** Days it is never messaged, 0 = Sunday … 6 = Saturday (Friday and Saturday unless the user changes it). */
  offDays: number[];
}

/** Someone in one or more teams: a contact card with the teams they follow. */
export interface TeamMember {
  /** International form, digits only (9665XXXXXXXX). */
  phone: string;
  name: string;
  teamIds: string[];
  /** The language they are written to: Arabic, or the one they last wrote in. */
  lang: string;
  /** Other ways the user writes this name (in Arabic when it is stored in English, a short name): found like the name itself. */
  aka?: string[];
}

type DutyStatus = 'open' | 'acknowledged' | 'done' | 'blocked' | 'cancelled';
export type DutyIntent = 'done' | 'need_time' | 'blocked' | 'question' | 'ack' | 'other';

/** Something a person owes by a date, which MAAI reminds them of and follows up. */
export interface Duty {
  id: string;
  title: string;
  phone: string;
  name: string;
  teamId?: string;
  /** When it is due (ISO). */
  due: string;
  status: DutyStatus;
  createdAt: string;
  /** What MAAI sent them, in order. */
  reminders: { at: string; n: number; text: string }[];
  /** What they answered, with what MAAI understood it to mean. */
  replies: { at: string; text: string; intent: DutyIntent }[];
  /** When the user was told they did not answer (after two reminders). */
  escalatedAt?: string;
  /** The WhatsApp copy of that alert could not be queued yet (the device bot was not connected): tried again each minute. */
  alertUnsent?: boolean;
  closedAt?: string;
  source: 'manual' | 'assistant';
}

export interface TeamSettings {
  /** The reminders are switched on. */
  enabled: boolean;
  /** The user's own WhatsApp number (digits) that is told when someone does not answer, or asks for a payment. */
  alertPhone?: string;
  /** Messages go out only between these hours (Riyadh), outside the teams' days off. */
  fromHour: number;
  toHour: number;
  /** Hours to wait for an answer before the next reminder. */
  hoursBetween: number;
}

export interface TeamsView {
  teams: Team[];
  members: TeamMember[];
  duties: Duty[];
  settings: TeamSettings;
}

/** One number MAAI treats in a special way, with everything it is used for: the row of «People & numbers». */
export interface Person {
  /** International form, digits only. */
  phone: string;
  /** From the team list, else from the contacts; missing when the number is not known by name. */
  name?: string;
  /** The teams they follow (empty: in no team). */
  teamIds: string[];
  /** The language a team member is written to. */
  lang?: string;
  /** Other ways the user writes a team member's name. */
  aka?: string[];
  /** Never answered automatically. */
  quiet: boolean;
  /** The user's own numbers: the one whose messages are orders, and the one that is told about the teams. */
  mine: ('orders' | 'alerts')[];
}

export interface PeopleView {
  people: Person[];
  teams: Team[];
}
