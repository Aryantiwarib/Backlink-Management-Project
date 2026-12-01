import React from 'react';
import {
  CheckCircle2,
  XCircle,
  Calendar,
  ShieldCheck,
  ArrowUpRight,
  Clock
} from 'lucide-react';
import { formatDateSafe, formatInr } from '../../utils/quotaErrors';

const STATUS_STYLES = {
  active: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
  pending: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  past_due: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  cancelled: 'bg-rose-500/15 text-rose-400 border-rose-500/30',
  expired: 'bg-rose-500/15 text-rose-400 border-rose-500/30'
};

export const CurrentSubscriptionOverview = ({
  summary,
  plans = [],
  onUpgradeClick
}) => {
  if (!summary) return null;

  const { plan, subscription, period, features } = summary;
  const planId = (plan?.id || 'free').toLowerCase();
  const matchedPlan = plans.find((p) => p.id === planId);
  const status = (subscription?.status || 'active').toLowerCase();
  const statusClass = STATUS_STYLES[status] || STATUS_STYLES.active;

  const cycleLabel =
    planId === 'free'
      ? 'Free Tier'
      : subscription?.billingCycle === 'annual'
        ? 'Annual Billing'
        : subscription?.billingCycle === 'monthly'
          ? 'Monthly Billing'
          : null;

  const startDate = formatDateSafe(subscription?.currentPeriodStart || period?.start);
  const endDate = formatDateSafe(subscription?.currentPeriodEnd || period?.end);

  const monthlyPrice = plan?.price?.monthly ?? matchedPlan?.pricing?.monthly;
  const annualPrice = plan?.price?.annual ?? matchedPlan?.pricing?.annual;
  const displayedPrice =
    subscription?.billingCycle === 'annual' ? annualPrice : monthlyPrice;

  const featureItems = [
    {
      label: `${features?.historicalAnalyticsDays ?? 7}-Day Analytics History`,
      enabled: true
    },
    { label: 'CSV Export', enabled: Boolean(features?.exportCsv) },
    { label: 'Executive PDF Export', enabled: Boolean(features?.exportPdf) },
    { label: 'Advanced SEO Insights', enabled: Boolean(features?.advancedAnalytics) }
  ];

  const isTopPlan = planId === 'agency';

  return (
    <section
      aria-label="Current Subscription Overview"
      className="bg-[#15191E] border border-white/[0.07] rounded-2xl p-5 sm:p-6 shadow-card"
    >
      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-6">
        {/* Left: Active Plan Summary */}
        <div className="space-y-4 flex-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/25">
              <ShieldCheck className="w-3.5 h-3.5" />
              Current Plan
            </span>
            <span
              className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border capitalize ${statusClass}`}
            >
              {status.replace('_', ' ')}
            </span>
            {cycleLabel && (
              <span className="px-2.5 py-1 rounded-full text-[11px] font-medium bg-[#101318] text-text-secondary border border-white/[0.08]">
                {cycleLabel}
              </span>
            )}
          </div>

          <div>
            <div className="flex items-baseline gap-3 flex-wrap">
              <h2 className="text-2xl font-bold text-text-primary tracking-tight">
                {plan?.name || 'Free'} Plan
              </h2>
              {displayedPrice !== undefined && displayedPrice !== null && (
                <span className="text-sm font-mono font-semibold text-emerald-400">
                  {formatInr(displayedPrice)}
                  {planId !== 'free' &&
                    (subscription?.billingCycle === 'annual' ? ' / year' : ' / month')}
                </span>
              )}
            </div>
            {matchedPlan?.description && (
              <p className="text-xs text-text-secondary mt-1 max-w-2xl">
                {matchedPlan.description}
              </p>
            )}
          </div>

          {/* Dates row - render strictly when provided by backend */}
          {(startDate || endDate) && (
            <div className="flex flex-wrap items-center gap-4 text-xs text-text-secondary pt-1">
              {startDate && (
                <div className="flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-emerald-400" />
                  <span className="text-text-muted">Period Start:</span>
                  <span className="font-mono text-text-primary">{startDate}</span>
                </div>
              )}
              {endDate && (
                <div className="flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-emerald-400" />
                  <span className="text-text-muted">
                    {planId === 'free' ? 'Monthly Quota Resets:' : 'Period End:'}
                  </span>
                  <span className="font-mono text-text-primary">{endDate}</span>
                </div>
              )}
            </div>
          )}

          {/* Active Plan Features */}
          <div className="pt-2">
            <div className="text-[11px] uppercase tracking-wider font-semibold text-text-muted mb-2.5">
              Included Features
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              {featureItems.map((feat) => (
                <div
                  key={feat.label}
                  className={`flex items-center gap-2 px-3 py-2 rounded-xl border text-xs ${
                    feat.enabled
                      ? 'bg-[#101318] border-emerald-500/20 text-text-primary'
                      : 'bg-[#101318]/60 border-white/[0.05] text-text-muted'
                  }`}
                >
                  {feat.enabled ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 flex-shrink-0" />
                  ) : (
                    <XCircle className="w-3.5 h-3.5 text-text-subtle flex-shrink-0" />
                  )}
                  <span className="truncate">{feat.label}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Right: Upgrade Action */}
        <div className="flex flex-col sm:flex-row lg:flex-col items-stretch sm:items-center lg:items-end justify-between gap-3 pt-4 lg:pt-0 border-t lg:border-t-0 lg:border-l border-white/[0.06] lg:pl-6 lg:min-w-[220px]">
          <div className="text-left lg:text-right">
            <div className="text-xs font-semibold text-text-primary">
              {isTopPlan ? 'Highest Plan Active' : 'Need Higher Capacity?'}
            </div>
            <p className="text-[11px] text-text-muted mt-0.5">
              {isTopPlan
                ? 'You have full access to Agency tier quotas and features.'
                : 'Compare paid plans below to increase websites, AI credits, and exports.'}
            </p>
          </div>
          {!isTopPlan && (
            <button
              type="button"
              onClick={onUpgradeClick}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black font-semibold text-xs transition-colors shadow-glow-brand whitespace-nowrap"
            >
              <span>Upgrade Plan</span>
              <ArrowUpRight className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>
    </section>
  );
};

export default CurrentSubscriptionOverview;
