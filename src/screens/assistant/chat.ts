import type { ChatChoice, ChatTurn, Lang, Proposal } from '../../../shared/types';
import { AttachError, type AttachKind } from '../../attach';
import type { Strings } from '../../i18n';

/** A photo or PDF chosen for the next message: shown at once, sent once the server has it (then it has an id). */
export interface Pending {
  key: number;
  name: string;
  kind: AttachKind;
  preview?: string;
  status: 'uploading' | 'ready';
  id?: string;
}

/** The approval cards of a chat, found by their id. */
export const proposalsById = (list: Proposal[]): Record<string, Proposal> => Object.fromEntries(list.map((p) => [p.id, p]));

/**
 * What is sent and what the bubble shows. Files alone are sent with the usual request, and their bubble has no words;
 * nothing typed and no files is an empty message, which is not sent.
 */
export function outgoing(text: string, hasFiles: boolean, defaultPrompt: string): { message: string; shown: string } {
  const message = text.trim() || (hasFiles ? defaultPrompt : '');
  const shown = text.trim() || (hasFiles ? '' : message);
  return { message, shown };
}

/** The user's bubble: the words, and the names of the files that went with them (never their contents). */
export const userTurn = (shown: string, files: Pending[]): ChatTurn => ({
  role: 'user',
  text: shown,
  attachments: files.length ? files.map((f) => ({ name: f.name, kind: f.kind })) : undefined,
});

/** After a dropped connection: the server holds the message and its answer, so the reply was made after all. */
export const replySaved = (savedTurns: number, turnsBefore: number): boolean => savedTurns >= turnsBefore + 2;

/** The file has reached the server. */
export const markUploaded = (list: Pending[], key: number, id: string): Pending[] =>
  list.map((p) => (p.key === key ? { ...p, status: 'ready', id } : p));

export const dropPending = (list: Pending[], key: number): Pending[] => list.filter((p) => p.key !== key);

/** Why a file could not be attached, in the user's language. */
export const attachProblem = (err: Error, t: Strings): string =>
  err instanceof AttachError ? (err.reason === 'too-big' ? t.attachTooBig : t.attachNotSupported) : t.attachFailed(err.message);

/** A picked contact goes after what is already typed, one space apart. */
export const addContact = (before: string, text: string): string => `${before}${before.trim() ? ' ' : ''}${text}`;

/** The user's own words are always shown. A reply that is read aloud is shown too only when captions are on. */
export const bubbleShown = (role: ChatTurn['role'], toggles: { captions: boolean; speakReplies: boolean }): boolean =>
  role === 'user' || toggles.captions || !toggles.speakReplies;

/** What an empty chat offers: the ideas loaded for this language, or the usual examples until they are there. */
export const offered = (ideas: { lang: Lang; list: string[] } | null, lang: Lang, examples: string[]): string[] =>
  ideas?.lang === lang ? ideas.list : examples;

/** The send button takes the microphone's place once there is something to send, but never while listening. */
export const sendReady = (input: string, pending: Pending[], live: boolean): boolean =>
  Boolean((input.trim() || pending.some((p) => p.id)) && !live);

/** The names offered with the last reply, while it is still the last thing said. */
export const offeredNames = (turns: ChatTurn[]): ChatChoice[] => {
  const last = turns[turns.length - 1];
  return last?.role === 'assistant' ? (last.choices ?? []) : [];
};
