/**
 * The same thing said in more than one way. Fixed texts (reminders to the team, the busy note, the address for a
 * courier) are written by hand in several wordings, and the one sent changes from message to message, so a person
 * does not get the very same lines again and again. No model writes them.
 */

/** A small steady number from a text (a phone number, a day): the same input always gives the same number. */
export function steady(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** One of the wordings. With a turn (how many went out before), they are used one after another; without, any of them. */
export const oneOf = <T>(list: readonly T[], turn?: number): T => list[turn === undefined ? Math.floor(Math.random() * list.length) : ((Math.trunc(turn) % list.length) + list.length) % list.length];
