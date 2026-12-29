import { describe, expect, it } from 'vitest';
import { RETENTION } from './retention';

describe('how much of each saved list is kept', () => {
  // Every limit is written out again here on purpose: a number changed by accident in the table fails this test,
  // and a limit added or removed has to be added or removed here too.
  it('keeps every limit at the number it has always had', () => {
    expect(RETENTION).toEqual({
      finishedProposals: 200,
      conversations: 20,
      chatTurns: 300,
      apiMessages: 40,
      announcedCards: 200,
      audit: 200,
      alerts: 30,
      sentAlertsMax: 500,
      sentAlertsKeep: 300,
      usageLogDays: 90,
      stressDays: 30,
      botMessages: 1000,
      twilioMessages: 500,
      pastedMessages: 500,
      intakeSent: 20,
      handledMail: 500,
      feedLabels: 500,
      newsItems: 300,
      botCommands: 200,
      orderIds: 200,
      orderCards: 50,
      courierLog: 200,
      closedDutyDays: 90,
      justiceLog: 50,
    });
  });

  it('holds only whole numbers above zero, so no list is emptied or cut at a fraction', () => {
    for (const [name, limit] of Object.entries(RETENTION)) expect(Number.isInteger(limit) && limit > 0, name).toBe(true);
  });

  it('cuts the sent-alert keys back to fewer than the number that sets off the cut', () => {
    expect(RETENTION.sentAlertsKeep).toBeLessThan(RETENTION.sentAlertsMax);
  });
});
