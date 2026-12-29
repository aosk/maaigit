import type { ReactNode } from 'react';
import type { UsageLevel } from '../../../../shared/types';
import { useSettings } from '../../../settings';
import { barWidth, sparkLine } from './numbers';

/** The small pieces the usage and monitoring pages share: the level in a word, a bar, a small chart and a number. */

/** Low, medium or high, in a word and a colour (colour alone is not enough to read it). */
export function LevelPill({ level, label }: { level: UsageLevel; label?: string }) {
  const { t } = useSettings();
  return <span className={`md-pill lv-${level}`}>{label ?? t.cc.mo.level[level]}</span>;
}

/** The legend, so the colours mean the same thing everywhere. */
export function Legend() {
  const { t } = useSettings();
  return (
    <span className="us-legend">
      <LevelPill level="low" label={t.us.legend.low} />
      <LevelPill level="medium" label={t.us.legend.medium} />
      <LevelPill level="high" label={t.us.legend.high} />
    </span>
  );
}

/** A bar filled to `pct` in the level's colour, with the thresholds marked faintly. */
export function Meter({ pct, level, marks = [] }: { pct: number; level: UsageLevel; marks?: number[] }) {
  const { t } = useSettings();
  return (
    <span className={`us-meter lv-${level}`} role="img" aria-label={t.us.meter(Math.round(pct), t.cc.mo.level[level])}>
      <span style={{ width: `${barWidth(pct)}%` }} />
      {marks.map((m) => <i key={m} style={{ insetInlineStart: `${m}%` }} />)}
    </span>
  );
}

/** A small line chart of recent values (oldest on the left), in the level's colour. */
export function Spark({ values, level = 'low', height = 28 }: { values?: number[]; level?: UsageLevel; height?: number }) {
  const line = sparkLine(values, height);
  if (!line) return null;
  return (
    <svg className={`us-spark lv-${level}`} viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" style={{ height }} aria-hidden="true">
      <polygon points={`0,${height} ${line} 100,${height}`} fill="currentColor" opacity="0.12" />
      <polyline points={line} fill="none" stroke="currentColor" strokeWidth="1.6" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

/** One number with what it is, its level when it has one, a line under it, and how it moved. */
export function Tile({ label, value, sub, level, series }: { label: string; value: string | number; sub?: ReactNode; level?: UsageLevel; series?: number[] }) {
  return (
    <div className="md-num">
      <span className="sub">{label}</span>
      <strong dir="ltr">{value}</strong>
      {level && <LevelPill level={level} />}
      {sub && <span className="sub">{sub}</span>}
      {series && <Spark values={series} level={level} />}
    </div>
  );
}
