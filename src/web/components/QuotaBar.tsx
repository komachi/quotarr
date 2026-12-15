import type { QuotaMetric } from '../../shared/types.js';
import { Countdown } from './Countdown.js';

const fmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });

export function QuotaBar({ metric }: { metric: QuotaMetric }) {
  const hasLimit =
    typeof metric.limit === 'number' && metric.limit > 0 && typeof metric.used === 'number';
  const pct = hasLimit
    ? Math.min(100, Math.round(((metric.used as number) / (metric.limit as number)) * 100))
    : typeof metric.percentage === 'number'
      ? Math.min(100, Math.max(0, Math.round(metric.percentage)))
      : null;
  const level = pct === null ? 'ok' : pct >= 90 ? 'danger' : pct >= 70 ? 'warn' : 'ok';

  return (
    <div class="metric">
      <div class="metric-head">
        <span>{metric.label}</span>
        <span class="muted">
          {hasLimit
            ? `${fmt.format(metric.used as number)} / ${fmt.format(metric.limit as number)} ${metric.unit}`
            : pct !== null
              ? `${pct}% used`
              : metric.remaining !== undefined
                ? `${fmt.format(metric.remaining)} ${metric.unit} left`
                : '—'}
        </span>
      </div>
      {pct !== null && (
        <div class="bar">
          <div class={`bar-fill ${level}`} style={{ width: `${pct}%` }} />
        </div>
      )}
      <div class="metric-foot muted small">
        {metric.remaining !== undefined && (
          <span>
            {fmt.format(metric.remaining)} {metric.unit} remaining
          </span>
        )}
        {metric.resetsAt && <Countdown resetsAt={metric.resetsAt} />}
      </div>
    </div>
  );
}
