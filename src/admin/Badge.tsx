const OUTCOME_STYLE: Record<string, string> = {
  approved: 'var(--success-soft);var(--success)',
  done: 'var(--tint-soft);var(--tint-text)',
  cancelled: 'var(--raised);var(--text2)',
  blocked: 'var(--danger-soft);var(--danger)',
  error: 'var(--danger-soft);var(--danger)',
};

export function Badge({ outcome, label }: { outcome: string; label?: string }) {
  const [bg, fg] = (OUTCOME_STYLE[outcome] ?? OUTCOME_STYLE.done).split(';');
  return <span className="badge" style={{ background: bg, color: fg }}>{label ?? outcome[0].toUpperCase() + outcome.slice(1)}</span>;
}
