import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, { MAAI_DATA_DIR: '/tmp/claude-0/trading-news', MAAI_TRADING_FILE: '/tmp/claude-0/trading-news/trading.json', MAAI_TRADING_QUOTES: 'sim' });
});

/** Claude, replaced by what it would answer after reading the exchange's announcements page. */
const create = vi.hoisted(() => vi.fn());
const shadowCreate = vi.hoisted(() => vi.fn());
vi.mock('../ai/claude.js', async (original) => ({ ...(await original<typeof import('../ai/claude')>()), client: {}, create, shadowCreate }));

import { DECISION_PROMPT_VERSION, decisionRound, lastDecisionRecord, marketContext, newsRound, officialAnnouncements, resetAgentMemory } from './agents';
import { injectQuote, resetQuotes } from './market';
import { resetTrading, trading } from './store';
import { shadowSummary } from './shadow';

const OPEN = new Date('2026-11-01T08:00:00Z');
const reply = (fetched: unknown[], items: unknown[]) => ({
  content: [...fetched, { type: 'text', text: JSON.stringify({ items }) }],
});
const page = (url: string) => ({ type: 'web_fetch_tool_result', tool_use_id: 't1', content: { type: 'web_fetch_result', url, content: {} } });
const asked = (url: string, id = 't2') => ({ type: 'server_tool_use', id, name: 'web_fetch', input: { url } });
/** As the API really answers a failed fetch: an error code only, the address being in the request before it. */
const refused = (id = 't2') => ({ type: 'web_fetch_tool_result', tool_use_id: id, content: { type: 'web_fetch_tool_result_error', error_code: 'url_not_accessible' } });

beforeEach(() => {
  resetTrading();
  trading.style = 'conservative'; // the desk's own rules; the styles have their own tests
  resetAgentMemory();
  resetQuotes();
  create.mockReset();
  shadowCreate.mockReset();
});

describe('the news agent and the Saudi Exchange announcements', () => {
  it('sends an agent back once when it answers without using its tools, and keeps the second answer', async () => {
    const empty = { content: [{ type: 'text', text: JSON.stringify({ items: [], market: [] }) }] };
    const searched = { type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: 'x' } };
    create.mockResolvedValueOnce(empty).mockResolvedValueOnce({ content: [searched, { type: 'text', text: JSON.stringify({ items: [{ symbol: '2222', headline: 'أرامكو توزع أرباحاً', tone: 'positive', source: 'Argaam', official: false }], market: [] }) }] });
    const items = await newsRound(OPEN);
    expect(create).toHaveBeenCalledTimes(2);
    const retry = create.mock.calls[1][0] as { messages: { role: string; content: unknown }[]; effort: string };
    expect(retry.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(retry.messages[2].content).toMatch(/without using your search/);
    expect(retry.effort).toBe('low'); // the rule and the retry make it search; no extra thinking is paid for
    expect(items.map((i) => i.symbol)).toEqual(['2222']);
  });

  it('asks only twice at most: a second answer with no search is taken as it is', async () => {
    const empty = { content: [{ type: 'text', text: JSON.stringify({ items: [], market: [] }) }] };
    create.mockResolvedValue(empty);
    await newsRound(OPEN);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('tells every news reader that today is not in its memory', async () => {
    create.mockResolvedValue({ content: [{ type: 'server_tool_use', id: 's1', name: 'web_search', input: {} }, { type: 'text', text: JSON.stringify({ items: [], market: [] }) }] });
    await newsRound(OPEN);
    const req = create.mock.calls[0][0] as { system: string; tools: { name: string; max_uses?: number }[] };
    expect(req.system).toMatch(/MUST use your tools/);
    // the Saudi desk gets two searches and two pages a round (each search is paid for)
    expect(req.tools.find((t) => t.name === 'web_search')?.max_uses).toBe(2);
    expect(req.tools.find((t) => t.name === 'web_fetch')?.max_uses).toBe(2);
    // and it is the cheaper reading model's work
    expect(create.mock.calls[0][0]).toMatchObject({ purpose: 'trading-news', reader: true });
  });

  it('looks for official announcements first, on Argaam and the exchange only, and marks official items', async () => {
    create.mockResolvedValue(reply([page('https://www.saudiexchange.sa/wps/portal/saudiexchange/newsandreports/issuer-news?locale=ar')], [
      { symbol: '2222', headline: 'أرامكو تعلن نتائج الربع الثالث', tone: 'positive', source: 'saudiexchange.sa', official: true },
      { symbol: '1120', headline: 'تقرير عن الراجحي', tone: 'neutral', source: 'Argaam', official: false },
      { symbol: '9999', headline: 'سهم غير متابع', tone: 'neutral', source: 'x', official: true },
    ]));
    const items = await newsRound(OPEN);
    const req = create.mock.calls[0][0] as { system: string; tools: { name: string; allowed_domains?: string[] }[] };
    expect(req.system).toMatch(/FIRST find today's official company announcements/);
    expect(req.system).toMatch(/start with Argaam/);
    // web_fetch only opens addresses in the messages, not in the system prompt.
    expect((create.mock.calls[0][0] as { messages: { content: string }[] }).messages[0].content).toContain('saudiexchange.sa/wps/portal/saudiexchange/newsandreports/issuer-news?locale=ar');
    expect(req.tools.map((t) => t.name)).toEqual(['web_fetch', 'web_search']);
    expect(req.tools[0].allowed_domains).toEqual(['saudiexchange.sa', 'www.saudiexchange.sa', 'argaam.com', 'www.argaam.com']);
    expect(items.map((i) => [i.symbol, i.official])).toEqual([['2222', true], ['1120', false]]); // a stock not followed is dropped
    expect(trading.events.find((e) => e.text.includes('أرامكو'))?.text).toMatch(/^📢 إعلان رسمي/);
    expect(trading.events.find((e) => e.text.includes('الراجحي'))?.text).not.toMatch(/إعلان رسمي/);
    expect(officialAnnouncements()).toMatchObject({ ok: true, detail: '1 page(s) read (saudiexchange.sa)' });
  });

  it('counts an announcement read on Argaam when the exchange refuses, and says so when neither opens', async () => {
    create.mockResolvedValue(reply([asked('https://www.saudiexchange.sa/x'), refused(), asked('https://www.argaam.com/ar/company/announcements', 't3'), { ...page('https://www.argaam.com/ar/company/announcements'), tool_use_id: 't3' }], []));
    await newsRound(new Date(OPEN.getTime() + 2 * 3_600_000));
    expect(officialAnnouncements()).toMatchObject({ ok: true, detail: '1 page(s) read (argaam.com)' });
    create.mockResolvedValue(reply([asked('https://www.saudiexchange.sa/x'), refused()], []));
    await newsRound(new Date(OPEN.getTime() + 3 * 3_600_000));
    expect(officialAnnouncements()).toMatchObject({ ok: false, detail: 'not read (saudiexchange.sa url_not_accessible)' });
  });

  it('treats a missing "official" as not official', async () => {
    create.mockResolvedValue(reply([], [{ symbol: '2222', headline: 'خبر', tone: 'neutral', source: 'Reuters' }]));
    const items = await newsRound(new Date(OPEN.getTime() + 4 * 3_600_000));
    expect(items[0].official).toBe(false);
    expect(officialAnnouncements().detail).toBe('not tried');
  });
});

describe('the decision agent with Claude', () => {
  const reads = [{ symbol: '2222', price: 27.4, changePct: 1, trend: 'up' as const, score: 0.6, signal: 'buy' as const }];

  it('places nothing when Claude fails this round, and the record says why', async () => {
    create.mockRejectedValue(new Error('timeout'));
    expect(await decisionRound(reads, [], 200, OPEN)).toEqual([]);
    expect(lastDecisionRecord()).toMatchObject({ source: 'claude', error: 'timeout', promptVersion: DECISION_PROMPT_VERSION, decisions: [] });
    expect(lastDecisionRecord().input).toContain('"symbol":"2222"');
  });

  it('keeps Claude\'s exact answer and the prompt version with the decisions it made', async () => {
    const answer = JSON.stringify({ summary: 'اختراق مع حجم', decisions: [{ symbol: '2222', side: 'buy', qty: 50, limitPrice: 27.45, confidence: 0.7, rationale: 'اختراق' }] });
    create.mockResolvedValue({ model: 'test-model', content: [{ type: 'text', text: answer }] });
    const made = await decisionRound(reads, [], 200, OPEN);
    expect(made).toHaveLength(1);
    expect(lastDecisionRecord()).toMatchObject({ source: 'claude', model: 'test-model', raw: answer, summary: 'اختراق مع حجم', decisions: [{ id: made[0].id }] });
  });
});

describe('the decision agent asks Claude only when something changed', () => {
  const read = (signal: 'buy' | 'hold' | 'sell', trend: 'up' | 'down' = 'up') => [{ symbol: '2222', price: 27.4, changePct: 1, trend, score: 0.6, signal }];
  const nothing = { model: 'test-model', content: [{ type: 'text', text: JSON.stringify({ summary: 'لا شي', decisions: [] }) }] };
  const later = (minutes: number) => new Date(OPEN.getTime() + minutes * 60_000);

  it('does not ask again for the same picture within the hour, and asks at least hourly', async () => {
    create.mockResolvedValue(nothing);
    await decisionRound(read('buy'), [], 200, OPEN);
    expect(create).toHaveBeenCalledTimes(1);
    // the next rounds, 15 minutes apart, with the price a little different but the same signal: not asked
    for (const m of [15, 30, 45]) {
      expect(await decisionRound([{ ...read('buy')[0], price: 27.4 + m / 100 }], [], 200 - m, later(m))).toEqual([]);
      expect(lastDecisionRecord()).toMatchObject({ source: 'none', unchanged: true });
    }
    expect(create).toHaveBeenCalledTimes(1);
    // an hour on: asked again whatever happened
    await decisionRound(read('buy'), [], 140, later(60));
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('asks at once when a signal, the news, a holding or an instruction changes', async () => {
    create.mockResolvedValue(nothing);
    await decisionRound(read('buy'), [], 200, OPEN);
    await decisionRound(read('sell', 'down'), [], 195, later(5)); // the signal turned
    expect(create).toHaveBeenCalledTimes(2);
    const news = [{ symbol: '2222', headline: 'إعلان نتائج', tone: 'positive' as const, source: 'Argaam', official: true, published: '' }];
    await decisionRound(read('sell', 'down'), news, 190, later(10)); // news arrived
    expect(create).toHaveBeenCalledTimes(3);
    trading.books.paper.positions = [{ symbol: '2222', qty: 100, avgCost: 27.4 }];
    await decisionRound(read('sell', 'down'), news, 185, later(15)); // something is held now
    expect(create).toHaveBeenCalledTimes(4);
    await decisionRound(read('sell', 'down'), news, 180, later(20)); // nothing changed
    expect(create).toHaveBeenCalledTimes(4);
    trading.directives.push({ id: 'd1', text: 'لا تبيع أرامكو', at: OPEN.toISOString() });
    await decisionRound(read('sell', 'down'), news, 175, later(25)); // a new instruction from the user
    expect(create).toHaveBeenCalledTimes(5);
    await decisionRound(read('sell', 'down'), news, 25, later(30)); // the close is near
    expect(create).toHaveBeenCalledTimes(6);
  });

  it('asks when a holding comes near its stop or its target, not for every small move between them', async () => {
    create.mockResolvedValue(nothing);
    const held = (cost: number) => (trading.books.paper.positions = [{ symbol: '2222', qty: 100, avgCost: cost }]);
    injectQuote({ symbol: '2222', price: 27.4, prevClose: 27.2, asOf: OPEN.toISOString(), receivedAt: OPEN.toISOString(), source: 'sim' });
    held(27.0); // up about 1.5%: between
    await decisionRound(read('hold'), [], 200, OPEN);
    held(26.9); // up about 1.9%: still between
    await decisionRound(read('hold'), [], 195, later(5));
    expect(create).toHaveBeenCalledTimes(1);
    held(28.3); // down about 3.2%: within 1.5 points of the -4% stop
    await decisionRound(read('hold'), [], 190, later(10));
    expect(create).toHaveBeenCalledTimes(2);
    held(26.1); // up about 5%: within 1.5 points of the +6% target
    await decisionRound(read('hold'), [], 185, later(15));
    expect(create).toHaveBeenCalledTimes(3);
  });

  it('asks again next round after a failed call, and the stop-loss sells in a skipped round too', async () => {
    create.mockRejectedValueOnce(new Error('timeout'));
    await decisionRound(read('buy'), [], 200, OPEN);
    create.mockResolvedValue(nothing);
    await decisionRound(read('buy'), [], 195, later(5));
    expect(create).toHaveBeenCalledTimes(2); // the failure did not count as an answer
    expect(await decisionRound(read('buy'), [], 190, later(10))).toEqual([]);
    expect(create).toHaveBeenCalledTimes(2);
    // a new day starts fresh
    await decisionRound(read('buy'), [], 200, new Date(OPEN.getTime() + 24 * 3_600_000 + 60_000));
    expect(create).toHaveBeenCalledTimes(3);
  });
});

describe('what counts as a change worth asking about', () => {
  const nothing = { model: 'test-model', content: [{ type: 'text', text: JSON.stringify({ summary: 'لا شي', decisions: [] }) }] };
  const later = (minutes: number) => new Date(OPEN.getTime() + minutes * 60_000);
  const two = (aramcoTrend: 'up' | 'down', sabicShort: 'up' | 'down' = 'up') => [
    { symbol: '2222', price: 27.4, changePct: 1, trend: aramcoTrend, trendShort: aramcoTrend, score: 0.2, signal: 'hold' as const },
    { symbol: '2010', price: 60, changePct: 0, trend: 'up' as const, trendShort: sabicShort, score: 0.1, signal: 'hold' as const },
  ];

  it('lets the trends of stocks not held wait for the hourly ask', async () => {
    create.mockResolvedValue(nothing);
    await decisionRound(two('up'), [], 200, OPEN);
    await decisionRound(two('down', 'down'), [], 195, later(5)); // both trends flicked; nothing is held
    await decisionRound(two('up', 'up'), [], 190, later(10)); // and back
    expect(create).toHaveBeenCalledTimes(1);
    await decisionRound(two('down'), [], 140, later(60)); // the hour is up
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('asks at once when the trend of a stock held turns, or any stock gets a buy signal or a breakout', async () => {
    create.mockResolvedValue(nothing);
    trading.books.paper.positions = [{ symbol: '2222', qty: 100, avgCost: 27.4 }];
    await decisionRound(two('up'), [], 200, OPEN);
    await decisionRound(two('up', 'down'), [], 195, later(5)); // SABIC, not held: waits
    expect(create).toHaveBeenCalledTimes(1);
    await decisionRound(two('down', 'down'), [], 190, later(10)); // Aramco, held, turned down
    expect(create).toHaveBeenCalledTimes(2);
    const signal = two('down', 'down');
    signal[1] = { ...signal[1], signal: 'buy' } as never;
    await decisionRound(signal, [], 185, later(15)); // SABIC turned to buy
    expect(create).toHaveBeenCalledTimes(3);
    signal[1] = { ...signal[1], breakout: 'up' } as never;
    await decisionRound(signal, [], 180, later(20)); // and broke out
    expect(create).toHaveBeenCalledTimes(4);
  });
});

describe('the cheaper model on trial beside the decision agent', () => {
  const reads = [{ symbol: '2222', price: 27.4, changePct: 1, trend: 'up' as const, score: 0.6, signal: 'buy' as const }];
  const answer = (model: string, decisions: unknown[]) => ({ model, content: [{ type: 'text', text: JSON.stringify({ summary: 's', decisions }) }] });
  const buy = { symbol: '2222', side: 'buy', qty: 10, limitPrice: 27.4, confidence: 0.7, rationale: 'r' };
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it('is asked the same input on a paper desk when Claude answered, and its answer is kept, not acted on', async () => {
    create.mockResolvedValue(answer('claude-opus-5-5', [buy]));
    shadowCreate.mockResolvedValue(answer('claude-haiku-5-5', []));
    const made = await decisionRound(reads, [], 200, OPEN);
    await settle();
    expect(made.map((d) => d.side)).toEqual(['buy']); // Claude's decision stands
    expect(shadowCreate).toHaveBeenCalledTimes(1);
    const asked = shadowCreate.mock.calls[0][0] as { purpose: string; messages: { content: string }[] };
    expect(asked.purpose).toBe('trading-shadow');
    expect(asked.messages[0].content).toBe(lastDecisionRecord().input);
    expect(trading.shadow).toEqual([expect.objectContaining({ agree: false, model: 'claude-haiku-5-5', claude: [expect.objectContaining({ symbol: '2222', side: 'buy' })], cheaper: [] })]);
    expect(shadowSummary()).toMatchObject({ rounds: 1, agreePct: 0, onlyClaude: { picks: 1 }, onlyCheaper: { picks: 0 } });
  });

  it('counts the same choices as agreement, and a failure apart', async () => {
    create.mockResolvedValue(answer('claude-opus-5-5', [buy]));
    shadowCreate.mockResolvedValueOnce(answer('claude-haiku-5-5', [{ ...buy, qty: 3 }]));
    await decisionRound(reads, [], 200, OPEN);
    shadowCreate.mockRejectedValueOnce(new Error('credit balance is too low'));
    await decisionRound(reads, [], 140, new Date(OPEN.getTime() + 61 * 60_000));
    await settle();
    expect(shadowSummary()).toMatchObject({ rounds: 1, failed: 1, agreePct: 100 });
  });

  it('is not asked with real money, nor when the stand-in answered for Claude', async () => {
    create.mockResolvedValue(answer('grok-4.7', [buy]));
    await decisionRound(reads, [], 200, OPEN);
    trading.mode = 'live';
    create.mockResolvedValue(answer('claude-opus-5-5', [buy]));
    await decisionRound(reads, [], 140, new Date(OPEN.getTime() + 61 * 60_000));
    await settle();
    expect(shadowCreate).not.toHaveBeenCalled();
  });
});

describe('market-wide developments', () => {
  it('are reported apart from company news, and an unconfirmed "high" counts as medium', async () => {
    create.mockResolvedValue({ content: [{ type: 'text', text: JSON.stringify({ items: [], market: [
      { headline: 'هجوم على منشأة', severity: 'high', sectors: ['energy', 'nonsense'], source: 'Reuters', confirmed: true },
      { headline: 'مصادر: تصعيد محتمل', severity: 'high', sectors: [], source: 'X', confirmed: false },
    ] }) }] });
    await newsRound(new Date(OPEN.getTime() + 8 * 3_600_000));
    expect(marketContext()).toEqual([
      expect.objectContaining({ severity: 'high', sectors: ['energy'], confirmed: true }),
      expect.objectContaining({ severity: 'medium', confirmed: false }),
    ]);
    const req = create.mock.calls.at(-1)![0] as { system: string };
    expect(req.system).toMatch(/market-wide developments/);
    expect(trading.events.some((e) => e.text.startsWith('سياق السوق · خطورة عالية'))).toBe(true);
  });
});
