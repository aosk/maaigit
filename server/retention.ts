/**
 * How much of each saved list is kept, in one place. Every number bounds something in the data file (see State in
 * server/store.ts). The trimming stays in the module that owns the list, which reads its limit from here, so this
 * table says how big the file can get and each module says when its list is cut.
 * Changing a number changes what is kept from then on; it never changes the shape of the file.
 */
export const RETENTION = {
  // ---------- Chat and approval cards ----------
  /** Finished approval cards (state.proposals); waiting ones are always kept. Oldest go first, at every save. */
  finishedProposals: 200,
  /** Conversations (state.conversations), newest first. Cut when a new chat is started. */
  conversations: 20,
  /** Turns shown in one conversation (turns), the newest. Cut at every save. */
  chatTurns: 300,
  /** Messages of one conversation resent to Claude (apiMessages); past this, whole old exchanges go before a new message. */
  apiMessages: 40,
  /** Card ids per conversation whose outcome Claude was already told (announced), the newest. */
  announcedCards: 200,

  // ---------- The admin's records ----------
  /** Audit lines (state.audit), newest first. Cut as each line is added. */
  audit: 200,
  /** Alerts for the banner in the open app (state.alerts), newest first. */
  alerts: 30,
  /** Keys of alerts already sent (state.sentAlerts): once there are more than this many… */
  sentAlertsMax: 500,
  /** …the list is cut back to this many, the newest. */
  sentAlertsKeep: 300,
  /** Days of token-use rows (state.usageLog). */
  usageLogDays: 90,
  /** Days of the day-load trend (state.stressDays), the latest. */
  stressDays: 30,

  // ---------- Messages ----------
  /** Messages the device bot delivered (state.inbox, via bot), the newest; the days the user chose apply first. */
  botMessages: 1000,
  /** Messages Twilio delivered (state.inbox, via twilio), the newest. */
  twilioMessages: 500,
  /** Messages pasted in by hand (state.inbox, no via), the newest. */
  pastedMessages: 500,
  /** MAAI's own replies remembered for one person in a round (state.intake[number].sent), the newest. */
  intakeSent: 20,
  /** Emails remembered as dealt with (state.handledMail), the newest. */
  handledMail: 500,
  /** The user's "needs a reply" corrections (state.feedLabels), the newest. */
  feedLabels: 500,
  /** Headlines (state.news.items), newest first. */
  newsItems: 300,

  // ---------- The device bot and the order number ----------
  /** Finished device-bot commands (state.bot.commands); waiting ones are always kept. Oldest go first. */
  botCommands: 200,
  /** Ids of orders already carried out (state.bot.orders), the newest. */
  orderIds: 200,
  /** Short numbers given to cards made from orders (state.bot.orderCards), the newest of the last day. */
  orderCards: 50,

  // ---------- Couriers, teams, the justice platform ----------
  /** Lines of the courier log (state.courierLog), the newest. Cut as each line is added, and when the file is loaded. */
  courierLog: 200,
  /** Days a finished duty is kept (state.duties); open ones are always kept. */
  closedDutyDays: 90,
  /** Sign-in attempts at the justice platform (state.justice.log), newest first. */
  justiceLog: 50,
} as const;
