import { describe, expect, it } from 'vitest';
import type { TradingSummary } from '../../../../shared/trading';
import { strings } from '../../../i18n';
import { botState, commandLevel, digitsOf, keyLevel, keysDue, keyWhen, KEY_SERVICES, linkCode, pillOf, serviceName, tradingState, ultronView } from './summary';

const en = strings.en.bt;
const ar = strings.ar.bt;

describe('the WhatsApp bot in a word', () => {
  it('is grey with no key, whatever else is said about it', () => {
    expect(botState({ connected: false, stale: false })).toEqual({ level: 'off', word: 'off' });
    expect(botState({ connected: false, stale: true })).toEqual({ level: 'off', word: 'off' });
  });

  it('is red when it has a key and has been silent for over two hours', () => {
    expect(botState({ connected: true, stale: true })).toEqual({ level: 'bad', word: 'stale' });
  });

  it('is green when it is checking in', () => {
    expect(botState({ connected: true, stale: false })).toEqual({ level: 'ok', word: 'ok' });
  });

  it('has a word for every state in both languages', () => {
    for (const s of [{ connected: false, stale: false }, { connected: true, stale: true }, { connected: true, stale: false }]) {
      expect(en.bot.state[botState(s).word]).toBeTruthy();
      expect(ar.bot.state[botState(s).word]).toBeTruthy();
    }
    expect(en.bot.state[botState({ connected: true, stale: true }).word]).toBe('Silent over 2 hours');
    expect(ar.bot.state[botState({ connected: true, stale: false }).word]).toBe('شغال');
  });
});

describe('the trading bot in a word', () => {
  const bot = (over: Partial<TradingSummary['bot']> = {}): TradingSummary['bot'] => ({ connected: true, stale: false, brokerSession: true, practice: false, ...over });

  it('is grey when it is not connected and the desk is on paper: paper trading runs without it', () => {
    expect(tradingState({ mode: 'paper', bot: bot({ connected: false }) })).toEqual({ level: 'off', word: 'off' });
  });

  it('is red when the desk trades real money and no bot is connected', () => {
    expect(tradingState({ mode: 'live', bot: bot({ connected: false }) })).toEqual({ level: 'bad', word: 'off' });
  });

  it('is red when it is connected but not heard from, on paper too', () => {
    expect(tradingState({ mode: 'paper', bot: bot({ stale: true }) })).toEqual({ level: 'bad', word: 'stale' });
    // Silence is said before anything else that is known about it.
    expect(tradingState({ mode: 'live', bot: bot({ stale: true, brokerSession: false, practice: true }) }).word).toBe('stale');
  });

  it('is red when it runs but is logged out at the broker', () => {
    expect(tradingState({ mode: 'live', bot: bot({ brokerSession: false }) })).toEqual({ level: 'bad', word: 'loggedOut' });
    expect(tradingState({ mode: 'paper', bot: bot({ brokerSession: false, practice: true }) }).word).toBe('loggedOut');
  });

  it('is green in practice mode and when it is logged in', () => {
    expect(tradingState({ mode: 'paper', bot: bot({ practice: true }) })).toEqual({ level: 'ok', word: 'practice' });
    expect(tradingState({ mode: 'live', bot: bot() })).toEqual({ level: 'ok', word: 'on' });
  });
});

describe('the colours', () => {
  it('name the red pill "fail" and leave the others as they are', () => {
    expect(['ok', 'warn', 'bad', 'off'].map((l) => pillOf(l as Parameters<typeof pillOf>[0]))).toEqual(['ok', 'warn', 'fail', 'off']);
  });

  it('show a command done in green, failed in red, with the bot in amber, and waiting or expired in grey', () => {
    expect((['queued', 'sent', 'done', 'failed', 'expired'] as const).map(commandLevel)).toEqual(['off', 'warn', 'ok', 'bad', 'off']);
  });

  it('follow a key’s level, grey when it has no date', () => {
    expect((['low', 'medium', 'high', 'none'] as const).map((level) => keyLevel({ level }))).toEqual(['ok', 'warn', 'bad', 'off']);
  });
});

describe('what is typed and shown', () => {
  it('shows the linking code in two halves', () => {
    expect(linkCode('ABCD1234')).toBe('ABCD-1234');
  });

  it('keeps only the digits of a number', () => {
    expect(digitsOf('+966 50 000-0001')).toBe('966500000001');
    expect(digitsOf('')).toBe('');
  });
});

describe('the keys to renew', () => {
  it('counts the amber and the red ones, and none before the list is read', () => {
    expect(keysDue([{ level: 'low' }, { level: 'medium' }, { level: 'high' }, { level: 'none' }])).toBe(2);
    expect(keysDue([])).toBe(0);
    expect(keysDue(null)).toBe(0);
  });

  it('says how long a key has, in English', () => {
    const w = en.keys.when;
    expect(keyWhen({}, w)).toBe('No expiry date');
    expect(keyWhen({ daysLeft: 0 }, w)).toBe('Expires today');
    expect(keyWhen({ daysLeft: 1 }, w)).toBe('1 day left');
    expect(keyWhen({ daysLeft: 12 }, w)).toBe('12 days left');
    expect(keyWhen({ daysLeft: -1 }, w)).toBe('Expired 1 day ago');
    expect(keyWhen({ daysLeft: -5 }, w)).toBe('Expired 5 days ago');
  });

  it('says it in Arabic with the right plural', () => {
    const w = ar.keys.when;
    expect(keyWhen({}, w)).toBe('بدون تاريخ انتهاء');
    expect(keyWhen({ daysLeft: 0 }, w)).toBe('ينتهي اليوم');
    expect(keyWhen({ daysLeft: 1 }, w)).toBe('باقي يوم واحد');
    expect(keyWhen({ daysLeft: 2 }, w)).toBe('باقي يومين');
    expect(keyWhen({ daysLeft: 7 }, w)).toBe('باقي 7 أيام');
    expect(keyWhen({ daysLeft: 14 }, w)).toBe('باقي 14 يوم');
    expect(keyWhen({ daysLeft: -2 }, w)).toBe('انتهى من يومين');
    expect(keyWhen({ daysLeft: -30 }, w)).toBe('انتهى من 30 يوم');
  });

  it('counts the keys and the ones due in both languages', () => {
    expect([0, 1, 5].map(en.keys.count)).toEqual(['No keys yet', 'One key', '5 keys']);
    expect([0, 1, 2, 5, 11].map(ar.keys.count)).toEqual(['ما فيه مفاتيح للحين', 'مفتاح واحد', 'مفتاحين', '5 مفاتيح', '11 مفتاح']);
    expect([1, 3].map(en.keys.due)).toEqual(['1 key to renew soon.', '3 keys to renew soon.']);
    expect(ar.keys.due(2)).toBe('مفتاحين يحتاجون تجديد قريب.');
  });

  it('names every service, the last one in the user’s language', () => {
    expect(KEY_SERVICES).toHaveLength(10);
    expect(KEY_SERVICES[0]).toBe('anthropic');
    expect(KEY_SERVICES.at(-1)).toBe('other');
    expect(serviceName('anthropic', en.keys.other)).toBe('Anthropic (Claude)');
    expect(serviceName('other', ar.keys.other)).toBe('غيرها');
    for (const service of KEY_SERVICES) expect(serviceName(service, en.keys.other)).toBeTruthy();
  });
});

describe('the sentences with commands in them', () => {
  /** Every second part is a command or a file name, and both languages show the same ones. */
  const commands = (parts: string[]) => parts.filter((_, i) => i % 2 === 1).sort();

  it('keep the same commands in both languages, and start and end in words', () => {
    const pairs: [string[], string[]][] = [
      [en.link.qrByCode, ar.link.qrByCode],
      [en.key.docs, ar.key.docs],
      [en.pin.how, ar.pin.how],
      [en.pin.unlock, ar.pin.unlock],
      [en.trading.howTo, ar.trading.howTo],
    ];
    for (const [english, arabic] of pairs) {
      expect(commands(arabic)).toEqual(commands(english));
      expect(english.length % 2).toBe(1);
      expect(arabic.length % 2).toBe(1);
    }
  });

  it('teach the words the bot answers to', () => {
    expect(commands(en.pin.how)).toEqual(['approve 3 PIN', 'cancel 3', 'موافق 3 PIN'].sort());
    expect(commands(en.pin.unlock)).toEqual(['unlock PIN', 'فتح PIN', 'قفل'].sort());
    expect(commands(en.trading.howTo)).toEqual(['STOCKSMART_KEY', 'STOCKSMART_SECRET']);
  });

  it('ask before taking orders from a number, with the number in it', () => {
    expect(en.order.confirm('966500000001')).toContain('+966500000001');
    expect(ar.order.confirm('966500000001')).toContain('+966500000001');
  });
});

describe('Ultron on the laptop', () => {
  const at = Date.parse('2026-12-30T12:00:00Z');
  const order = (status: 'queued' | 'sent' | 'done', minutesAgo: number) => ({ id: `u${minutesAgo}`, kind: 'ultron' as const, text: 'open notepad', status, createdAt: new Date(at - minutesAgo * 60_000).toISOString() });

  it('is away when the bot says nothing of it, and has words for every state in both languages', () => {
    expect(ultronView({ status: {}, commands: [] }, at)).toEqual({ word: 'away', level: 'off', waiting: false, orders: [] });
    expect(ultronView({ status: { ultron: 'on' }, commands: [] }, at).level).toBe('ok');
    expect(ultronView({ status: { ultron: 'mouse' }, commands: [] }, at).level).toBe('ok');
    expect(ultronView({ status: { ultron: 'on' }, commands: [{ ...order('queued', 1), needsYes: true }] }, at).waiting).toBe(false);
    for (const word of ['away', 'none', 'off', 'starting', 'on', 'mouse'] as const) for (const w of [en, ar]) expect(w.ultron.state[word] && w.ultron.fix[word]).toBeTruthy();
  });

  it('waits for the order on its way, but not for one lost long ago', () => {
    expect(ultronView({ status: { ultron: 'on' }, commands: [order('sent', 1)] }, at).waiting).toBe(true);
    expect(ultronView({ status: { ultron: 'on' }, commands: [order('sent', 6)] }, at).waiting).toBe(false);
    expect(ultronView({ status: { ultron: 'on' }, commands: [order('done', 1), { ...order('done', 2), kind: 'reply' as const }] }, at)).toMatchObject({ waiting: false, orders: [{ kind: 'ultron' }] });
  });
});
