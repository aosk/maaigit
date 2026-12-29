/** Date and number formats the admin pages share (the portal is in English only). */

/** A day and a time: "3 Jan, 14:05". */
export const when = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

/** The same, or a dash when there is no time yet. */
export const whenOrDash = (iso?: string) => (iso ? when(iso) : '—');

/** A token count in short: 1234 is "1.2k", 2500000 is "2.50M". */
export const compact = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
