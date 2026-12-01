import React from 'react';
import {
  Activity,
  RefreshCw,
  AlertCircle,
  Clock,
  Layers
} from 'lucide-react';
import {
  CUMULATIVE_METRIC_KEYS,
  MONTHLY_METRIC_KEYS,
  METRIC_METADATA,
  normalizeUsageMetric,
  formatLimitNumber,
  formatDateSafe
} from '../../utils/quotaErrors';

function MetricCard({ meta, stats }) {
  const norm = normalizeUsageMetric(stats);
  const remainingDisplay = norm.unlimited
    ? 'Unlimited'
    : `${new Intl.NumberFormat('en-IN').format(norm.remaining)} left`;

  let barColor = 'bg-emerald-500';
  let percentTextClass = 'text-emerald-400';

  if (norm.isOverLimit || norm.isExceeded) {
    barColor = 'bg-rose-500';
    percentTextClass = 'text-rose-400';
  } else if (norm.percentage >= 75) {
    barColor = 'bg-amber-400';
    percentTextClass = 'text-amber-300';
  }

  return (
    <div className="bg-[#101318] border border-white/[0.06] rounded-xl p-4 flex flex-col justify-between gap-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h4 className="text-xs font-semibold text-text-primary">{meta.label}</h4>
          <p className="text-[11px] text-text-muted mt-0.5">{meta.description}</p>
        </div>
        <span
          className={`text-xs font-mono font-bold px-2 py-0.5 rounded-md bg-white/[0.04] border border-white/[0.06] ${
            norm.unlimited ? 'text-emerald-400' : percentTextClass
          }`}
        >
          {norm.unlimited ? 'Unlimited' : `${norm.percentage}%`}
        </span>
      </div>

      {/* Progress Bar */}
      <div className="space-y-1.5">
        <div
          className="h-2 w-full rounded-full bg-white/[0.06] overflow-hidden"
          role="progressbar"
          aria-label={meta.label}
          aria-valuenow={norm.unlimited ? 0 : norm.percentage}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div
            className={`h-full rounded-full transition-all duration-300 ${
              norm.unlimited ? 'bg-emerald-500/40 w-full' : barColor
            }`}
            style={norm.unlimited ? undefined : { width: `${norm.barWidth}%` }}
          />
        </div>

        <div className="flex items-center justify-between text-[11px] font-mono">
          <span className="text-text-secondary">
            Used:{' '}
            <strong className="text-text-primary">
              {new Intl.NumberFormat('en-IN').format(norm.used)}
            </strong>{' '}
            / {formatLimitNumber(stats?.limit)}
          </span>
          <span className={norm.isOverLimit ? 'text-rose-400 font-semibold' : 'text-text-muted'}>
            {norm.isOverLimit
              ? `Exceeds limit (+${new Intl.NumberFormat('en-IN').format(
                  norm.used - (norm.limit || 0)
                )})`
              : remainingDisplay}
          </span>
        </div>
      </div>
    </div>
  );
}

export const UsageDashboard = ({
  summary,
  loading,
  fetching,
  error,
  onRetry
}) => {
  const usageMap = summary?.usage || null;
  const resetDate = formatDateSafe(summary?.period?.end || summary?.subscription?.currentPeriodEnd);

  return (
    <section
      aria-label="Subscription Usage Dashboard"
      className="bg-[#15191E] border border-white/[0.07] rounded-2xl p-5 sm:p-6 shadow-card space-y-5"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-white/[0.06] pb-4">
        <div>
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-emerald-400" />
            <h3 className="text-base font-bold text-text-primary">
              Usage & Quota Consumption
            </h3>
          </div>
          <p className="text-xs text-text-muted mt-0.5">
            Live workspace resource counts and current billing-cycle usage from your account.
          </p>
        </div>

        <div className="flex items-center gap-3">
          {resetDate && (
            <span className="inline-flex items-center gap-1.5 text-[11px] font-mono text-text-secondary bg-[#101318] border border-white/[0.06] px-2.5 py-1.5 rounded-xl">
              <Clock className="w-3.5 h-3.5 text-emerald-400" />
              Resets {resetDate}
            </span>
          )}
          <button
            type="button"
            onClick={onRetry}
            disabled={loading || fetching}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#101318] hover:bg-white/[0.04] border border-white/[0.08] text-xs font-medium text-text-secondary hover:text-text-primary transition-colors disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${fetching ? 'animate-spin text-emerald-400' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {loading && !usageMap ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3.5">
          {Array.from({ length: 8 }).map((_, i) => (
            <div
              key={i}
              className="h-28 rounded-xl bg-[#101318] border border-white/[0.05] animate-pulse p-4"
            />
          ))}
        </div>
      ) : error && !usageMap ? (
        <div className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-300 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-400 flex-shrink-0" />
            <span>{error.message || 'Unable to load usage statistics.'}</span>
          </div>
          <button
            type="button"
            onClick={onRetry}
            className="px-3 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 font-semibold transition-colors self-start sm:self-auto"
          >
            Retry
          </button>
        </div>
      ) : !usageMap ? (
        <div className="p-6 text-center text-xs text-text-muted bg-[#101318] rounded-xl border border-white/[0.05]">
          No usage telemetry is currently available for your account.
        </div>
      ) : (
        <div className="space-y-6">
          {/* Cumulative Active Resources */}
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-text-secondary">
              <Layers className="w-3.5 h-3.5 text-emerald-400" />
              <span>Workspace Resource Capacity (Cumulative)</span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
              {CUMULATIVE_METRIC_KEYS.map((key) => (
                <MetricCard
                  key={key}
                  meta={METRIC_METADATA[key]}
                  stats={usageMap[key]}
                />
              ))}
            </div>
          </div>

          {/* Monthly Consumable Quotas */}
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-text-secondary">
              <Clock className="w-3.5 h-3.5 text-emerald-400" />
              <span>Monthly Consumable Quotas</span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
              {MONTHLY_METRIC_KEYS.map((key) => (
                <MetricCard
                  key={key}
                  meta={METRIC_METADATA[key]}
                  stats={usageMap[key]}
                />
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
};

export default UsageDashboard;
