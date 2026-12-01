import React from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowUpRight, Lock, AlertTriangle, X } from 'lucide-react';
import { parseQuotaOrFeatureError, formatDateSafe } from '../../utils/quotaErrors';

/**
 * Reusable inline prompt displayed when backend enforces QUOTA_EXCEEDED,
 * RESOURCE_LIMIT_EXCEEDED, or FEATURE_NOT_AVAILABLE.
 */
export const QuotaUpgradePrompt = ({
  error,
  onDismiss,
  actionLabel = 'View Plans & Upgrade',
  compact = false,
  className = ''
}) => {
  const navigate = useNavigate();
  const parsed = parseQuotaOrFeatureError(error);

  if (!parsed.isQuotaOrFeatureError) {
    return null;
  }

  const isFeature = parsed.kind === 'feature';
  const Icon = isFeature ? Lock : AlertTriangle;
  const resetFormatted = parsed.resetDate ? formatDateSafe(parsed.resetDate) : null;

  return (
    <div
      role="alert"
      className={`rounded-2xl border border-amber-500/30 bg-amber-500/[0.07] ${
        compact ? 'p-3' : 'p-4'
      } text-xs ${className}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="w-7 h-7 rounded-xl bg-amber-500/15 border border-amber-500/25 flex items-center justify-center flex-shrink-0 text-amber-300 mt-0.5">
            <Icon className="w-4 h-4" />
          </div>
          <div className="space-y-1 min-w-0">
            <div className="font-semibold text-amber-200 flex items-center gap-2 flex-wrap">
              <span>
                {isFeature
                  ? `${parsed.featureLabel || 'Feature'} Not Included on Current Plan`
                  : `${parsed.metricLabel || 'Plan Quota'} Limit Reached`}
              </span>
              {parsed.current !== null && parsed.limit !== null && (
                <span className="px-2 py-0.5 rounded-full bg-black/30 border border-amber-500/25 font-mono text-[10px] text-amber-300">
                  {parsed.current} / {parsed.limit}
                </span>
              )}
            </div>
            <p className="text-text-secondary leading-relaxed">
              {parsed.message ||
                (isFeature
                  ? 'Upgrade your LINKORA plan to unlock this capability.'
                  : 'You have reached the limit for your current subscription plan.')}
            </p>
            {resetFormatted && (
              <p className="text-[11px] text-text-muted font-mono">
                Monthly quota resets on {resetFormatted}.
              </p>
            )}
          </div>
        </div>

        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            className="p-1 rounded-lg text-text-muted hover:text-text-primary hover:bg-white/[0.05] transition-colors flex-shrink-0"
            aria-label="Dismiss upgrade prompt"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      <div className="mt-3 flex items-center justify-end">
        <button
          type="button"
          onClick={() => navigate('/subscription')}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black font-semibold text-xs transition-colors shadow-glow-brand"
        >
          <span>{actionLabel}</span>
          <ArrowUpRight className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};

export default QuotaUpgradePrompt;
