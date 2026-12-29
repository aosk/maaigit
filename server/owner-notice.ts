import { queueCommand } from './bot.js';
import { state } from './store.js';

/**
 * A notice to the user's own WhatsApp (the alert number in the team settings), sent by the device bot as one of
 * MAAI's own messages. False when no alert number is set. It throws, as queueCommand does, when the bot is not
 * connected: each caller decides whether to check first, to catch, or to let it through.
 */
export function queueOwnerNotice(text: string, toName: '' | 'MAAI' = '', now = Date.now()): boolean {
  const to = state.teamSettings.alertPhone;
  if (!to) return false;
  queueCommand({ kind: 'reply', phone: to, toName, text, automatic: true, tag: 'self' }, now);
  return true;
}
