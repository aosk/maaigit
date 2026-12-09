import type { StatusInfo } from '../shared/types.js';
import { MODEL, client, standInStatus } from './ai/claude.js';
import { mailConfigured, mailFrom } from './mail.js';
import { inboxConfigured } from './gmail-inbox.js';
import { calendarStatus } from './gcal.js';
import { asanaStatus } from './asana.js';
import { googleWriteStatus } from './gwrite.js';
import { whatsappStatus } from './whatsapp.js';
import { botStatus } from './bot.js';
import { newsStatus } from './news/index.js';
import { config } from './config.js';
import { canHear } from './stt.js';
import { monitorConfigured } from './monitor.js';
import { state } from './store.js';
import { dataIsPersistent } from './storage.js';
import { tradingSummary } from './trading/health.js';

/** What is connected, for Settings → Connections and the admin portal. */
export function status(): StatusInfo {
  return {
    aiConfigured: Boolean(client),
    standIn: standInStatus(),
    monitor: monitorConfigured(),
    mail: { configured: mailConfigured, from: mailFrom, inbox: inboxConfigured },
    calendar: { ...calendarStatus(), write: googleWriteStatus() },
    asana: asanaStatus(),
    whatsapp: whatsappStatus(),
    bot: botStatus(),
    voiceIn: canHear(),
    news: newsStatus(),
    // Only online: on a computer at home the data folder is the computer's own disk.
    storage: config.production ? { persistent: dataIsPersistent(config.dataDir), dir: config.dataDir } : undefined,
    trading: tradingSummary(),
    lockMinutes: state.lockMinutes ?? config.lockMinutes,
    model: MODEL,
    location: { latitude: config.latitude, longitude: config.longitude, timezone: config.timezone, name: config.placeName },
  };
}
