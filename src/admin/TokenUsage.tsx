import type { UsageDesk, UsagePurpose, UsageRow } from '../../shared/types';
import { compact } from './format';
import { tokenBreakdown, total } from './usageMath';

const LABELS: Record<UsagePurpose, string> = {
  chat: 'Assistant chat',
  'chat-route': 'Assistant chat · tool router',
  briefing: 'Daily briefing',
  'email-digest': 'Email summary',
  'email-draft': 'Reply drafts',
  whatsapp: 'WhatsApp summary',
  'team-replies': 'Team follow-up replies',
  'voice-fix': 'Voice notes: putting the text right',
  courier: 'Courier replies',
  'justice-ask': 'Platform visitors: مستشار المرفق العدلي',
  news: 'News picks',
  trading: 'maai Stocks agents (before the split)',
  'trading-news': 'Stocks · News agent',
  'trading-decision': 'Stocks · Decision agent',
  'trading-calendar': 'Stocks · Calendar',
  'trading-holders': 'Stocks · Major shareholders',
  'trading-review': 'Stocks · Weekly review',
  'trading-shariah': 'Stocks · Shariah check',
  'trading-ask': 'Stocks · Your questions',
  'trading-lessons': 'Stocks · Decision lessons',
  'trading-fundamentals': 'Stocks · Fundamentals',
  'trading-challenge': 'Stocks · Second opinion on big buys',
  'trading-shadow': 'Stocks · Cheaper model on trial (paper, not acted on)',
};
const DESKS: Record<UsageDesk, string> = { sa: 'Saudi', us: 'US', crypto: 'Crypto' };

/** How many tokens Claude has used: today, this week, this month, by feature, and day by day. */
export function TokenUsage({ rows, timeZone, allTime }: { rows: UsageRow[]; timeZone: string; allTime: { inputTokens: number; outputTokens: number; requests: number } }) {
  const { today, week, month, byPurpose, monthTotal, perDay, peak } = tokenBreakdown(rows, timeZone, (p) => Boolean(LABELS[p]));

  const tiles = [
    { label: 'Today', ...today },
    { label: 'Last 7 days', ...week },
    { label: 'Last 30 days', ...month },
  ];

  return (
    <section id="usage" aria-label="Token utilization" className="admin-card" style={{ gap: 20 }}>
      <div className="between wrap">
        <h2 className="h2" style={{ fontSize: 18 }}>Token utilization</h2>
        <span className="sub">All time: {compact(allTime.inputTokens + allTime.outputTokens)} tokens · {allTime.requests} requests</span>
      </div>

      <div className="metrics">
        {tiles.map((t) => (
          <div key={t.label} className="admin-card" style={{ background: 'transparent' }}>
            <span className="sub" style={{ fontWeight: 600 }}>{t.label}</span>
            <span style={{ fontSize: 26, fontWeight: 700 }}>{compact(total(t))}</span>
            <span className="sub">{t.requests} request{t.requests === 1 ? '' : 's'}{t.hits ? ` (+${t.hits} reused)` : ''} · {compact(t.input + t.cached)} in · {compact(t.output)} out</span>
          </div>
        ))}
      </div>

      <div>
        <h3 className="h2" style={{ fontSize: 15 }}>By feature · last 30 days</h3>
        {byPurpose.length === 0 ? (
          <p className="sub">No Claude requests recorded yet. Use the assistant and this fills in.</p>
        ) : (
          <div style={{ overflowX: 'auto' }} role="region" aria-label="Token use by feature" tabIndex={0}>
            <table className="admin-table">
              <thead><tr><th>Feature</th><th>Requests</th><th>Reused</th><th>Input</th><th>From cache</th><th>Output</th><th>Total</th><th>Share</th></tr></thead>
              <tbody>
                {byPurpose.map((r) => (
                  <tr key={r.key}>
                    <td>{LABELS[r.purpose]}{r.desk ? ` (${DESKS[r.desk]})` : ''}</td>
                    <td>{r.requests}</td>
                    <td>{r.hits}</td>
                    <td>{compact(r.input)}</td>
                    <td>{compact(r.cached)}</td>
                    <td>{compact(r.output)}</td>
                    <td><strong>{compact(total(r))}</strong></td>
                    <td>{Math.round((total(r) / monthTotal) * 100)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div>
        <h3 className="h2" style={{ fontSize: 15 }}>Per day · last 14 days</h3>
        <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 6 }}>
          {perDay.map((d) => (
            <li key={d.day} className="row" style={{ gap: 12 }}>
              <span className="sub" style={{ width: 84, flex: 'none', fontVariantNumeric: 'tabular-nums' }}>{d.day.slice(5)}</span>
              <span aria-hidden="true" style={{ flex: 1, height: 10, borderRadius: 5, background: 'var(--sep)', overflow: 'hidden' }}>
                <span style={{ display: 'block', height: '100%', width: `${(total(d) / peak) * 100}%`, background: 'var(--tint)', borderRadius: 5 }} />
              </span>
              <span style={{ width: 130, flex: 'none', textAlign: 'end', fontVariantNumeric: 'tabular-nums' }}>{compact(total(d))} · {d.requests} req</span>
            </li>
          ))}
        </ol>
      </div>
      <p className="sub">Reused = answers served from the saved copy because nothing had changed, so no tokens were spent. Input counts everything sent to Claude, including tokens it read from its cache (shown separately). Counts are kept for 90 days.</p>
    </section>
  );
}
