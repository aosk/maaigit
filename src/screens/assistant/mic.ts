import type { Strings } from '../../i18n';
import type { ListenProblem } from '../../speech';

/** How long a pause ends the listening: longer for someone who asked for more time to speak. */
export const silenceMs = (longListen: boolean): number => (longListen ? 5000 : 2500);

/** The server's reason for not writing out a recording, as one short safe word (letters and dashes only). */
export const hearWhy = (message: string): string => (message || 'error').replace(/[^a-z-]/gi, '').slice(0, 20);

/** The computer that writes out recordings is away: the phone's own recogniser is used from then on. */
export const computerAway = (why: string): boolean => why === 'bot-away' || why === 'not-ready' || why === 'timeout';

/** The lines sent for fixing the microphone: times and yes/no, never words. */
export const heardTrace = (trace: string, ms: number): string => `ok=1 ${trace} stt=${ms}`;
export const unheardTrace = (trace: string, ms: number, why: string): string => `ok=0 ${trace} stt=${ms} why=${why}`;
export const listenTrace = (trace: string, speakReplies: boolean, soundWas: string): string => `${trace} read=${speakReplies ? 1 : 0} out=${soundWas}`;

/** Why the voice did not work. The browser's own reason is shown too, in brackets, so a repeat can be told apart from plain silence. */
export const problemNote = (problem: ListenProblem, why: string | undefined, t: Strings): string =>
  `${problem === 'denied' ? t.micDenied : problem === 'no-speech' ? t.noSpeech : t.voiceUnsupported}${why && problem === 'no-speech' ? ` (${why})` : ''}`;

/** The look of the hint and the button: red once the microphone is really open, waiting until then. */
export const micClass = (live: boolean, micOpen: boolean): string => (live ? (micOpen ? ' live' : ' opening') : '');

/** The line above the message box: what the microphone is doing, else the last note about the voice, else how to start. */
export const hintText = (mic: { live: boolean; micOpen: boolean; writing: boolean; voiceNote: string }, t: Strings): string =>
  mic.live ? (mic.micOpen ? t.listening : t.micOpening) : mic.writing ? t.micWriting : mic.voiceNote || t.tapToSpeak;
