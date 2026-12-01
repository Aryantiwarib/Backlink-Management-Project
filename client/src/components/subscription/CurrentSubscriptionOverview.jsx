import React from 'react';
import {
  CheckCircle2,
  XCircle,
  Calendar,
  ShieldCheck,
  ArrowUpRight,
  Clock,
  AlertTriangle,
  RefreshCw,
  Ban,
  Ticket,
  Infinity as InfinityIcon
} from 'lucide-react';
import { formatDateSafe, formatInr } from '../../utils/quotaErrors';

const STATUS_STYLES = {
  active: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
  pending: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  past_due: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  paused: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  halted: 'bg-rose-500/15 text-rose-400 border-rose-500/30',
  cancelled: 'bg-rose-500/15 text-rose-400 border-rose-500/30',
  expired: 'bg-rose-500/15 text-rose-400 border-rose-500/30'
};

export const CurrentSubscriptionOverview = ({
  summary,
  plans = [],
  onUpgradeClick,
  onCancelClick,
  onReconcileClick,
  reconciling = false
}) => {
  if (!summary) return null;

  const { plan, subscription, period, features } = summary;
  const planId = (plan?.id || 'free').toLowerCase();
  const subscribedPlanId = (subscription?.subscribedPlan || planId).toLowerCase();
  const matchedPlan = plans.find((p) => p.id === planId);
  const status = (subscription?.status || 'active').toLowerCase();
  const statusClass = STATUS_STYLES[status] || STATUS_STYLES.active;
  const cancelAtPeriodEnd = Boolean(subscription?.cancelAtPeriodEnd);
  const pendingCheckout = subscription?.pendingCheckout;
  const billingWarning = subscription?.billingWarning;
  const complimentary = subscription?.complimentary;

  const isComplimentaryActive =
    subscription?.subscriptionSource === 'complimentary_token' &&
    Boolean(complimentary?.active) &&
    planId !== 'free';

  const isPermanentComplimentary =
    isComplimentaryActive && complimentary?.durationType === 'permanent';

  const sourceLabel = isComplimentaryActive
    ? 'Complimentary Token'
    : subscription?.gateway === 'razorpay' || subscription?.subscriptionSource === 'razorpay'
      ? 'Razorpay Recurring'
      : 'Free Tier';

  const isFreeFallbackActive = subscribedPlanId !== 'free' && planId === 'free';

  const cycleLabel = isComplimentaryActive
    ? isPermanentComplimentary
      ? 'Permanent Access'
      : `${complimentary?.durationDays || 30}-Day Complimentary`
    : planId === 'free' && !isFreeFallbackActive
      ? 'Free Tier'
      : subscription?.billingCycle === 'annual'
        ? 'Annual Billing'
        : subscription?.billingCycle === 'monthly'
          ? 'Monthly Billing'
          : null;

  const startDate = formatDateSafe(
    isComplimentaryActive
      ? complimentary?.accessStartsAt || subscription?.currentPeriodStart
      : subscription?.currentPeriodStart || period?.start
  );
  const endDate = isPermanentComplimentary
    ? null
    : formatDateSafe(
        isComplimentaryActive
          ? complimentary?.accessEndsAt || subscription?.currentPeriodEnd
          : subscription?.currentPeriodEnd || period?.end
      );

  const monthlyPrice = plan?.price?.monthly ?? matchedPlan?.pricing?.monthly;
  const annualPrice = plan?.price?.annual ?? matchedPlan?.pricing?.annual;
  const displayedPrice = isComplimentaryActive
    ? 0
    : subscription?.billingCycle === 'annual'
      ? annualPrice
      : monthlyPrice;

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
  const canCancelRecurring =
    !isComplimentaryActive &&
    subscribedPlanId !== 'free' &&
    subscription?.gateway === 'razorpay' &&
    Boolean(subscription?.gatewaySubscriptionId) &&
    ['active', 'pending', 'past_due', 'halted', 'paused'].includes(status);

  return (
    <section
      aria-label="Current Subscription Overview"
      className="bg-[#15191E] border border-white/[0.07] rounded-2xl p-5 sm:p-6 shadow-card space-y-4"
    >
      {/* Pending Checkout Awaiting Webhook Confirmation Banner */}
      {pendingCheckout && ['authenticated', 'pending', 'created'].includes(pendingCheckout.status) && (
        <div
          role="status"
          className="p-3.5 rounded-xl bg-amber-500/[0.08] border border-amber-500/25 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2.5">
            <Clock className="w-4 h-4 text-amber-300 flex-shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold text-amber-200">
                {pendingCheckout.status === 'authenticated' || pendingCheckout.status === 'pending'
                  ? `Pending Razorpay Confirmation (${pendingCheckout.plan} • ${pendingCheckout.billingCycle})`
                  : `Checkout Initiated (${pendingCheckout.plan} • ${pendingCheckout.billingCycle})`}
              </div>
              <p className="text-text-secondary mt-0.5">
                {pendingCheckout.status === 'authenticated' || pendingCheckout.status === 'pending'
                  ? 'Your authorization was received. Paid limits activate automatically once Razorpay confirms the charge.'
                  : 'Complete checkout authorization to activate this subscription.'}
              </p>
            </div>
          </div>
          {onReconcileClick && (
            <button
              type="button"
              onClick={onReconcileClick}
              disabled={reconciling}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 font-semibold whitespace-nowrap transition-colors self-start sm:self-auto disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${reconciling ? 'animate-spin' : ''}`} />
              <span>{reconciling ? 'Checking...' : 'Check Status'}</span>
            </button>
          )}
        </div>
      )}

      {/* Halted / Past Due / Billing Warning Banner */}
      {(billingWarning || ['halted', 'past_due', 'paused'].includes(status)) && (
        <div
          role="alert"
          className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs flex items-start gap-2.5 text-rose-200"
        >
          <AlertTriangle className="w-4 h-4 text-rose-400 flex-shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold capitalize">
              Subscription {status.replace('_', ' ')} — Action Needed
            </div>
            <p className="text-rose-200/90 mt-0.5 leading-relaxed">
              {billingWarning ||
                'Your recurring payment could not be processed. Free plan quotas apply while your workspace data remains preserved.'}
            </p>
          </div>
        </div>
      )}

      {/* Scheduled Cancellation Notice */}
      {cancelAtPeriodEnd && status === 'active' && (
        <div
          role="status"
          className="p-3.5 rounded-xl bg-amber-500/[0.08] border border-amber-500/25 text-xs flex items-start gap-2.5 text-amber-200"
        >
          <Ban className="w-4 h-4 text-amber-300 flex-shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold">Cancellation Scheduled for Period End</div>
            <p className="text-text-secondary mt-0.5">
              Your {plan?.name} benefits remain active until{' '}
              <span className="font-mono text-text-primary">{endDate || 'period end'}</span>, then
              your account will revert to Free limits without deleting any data.
            </p>
          </div>
        </div>
      )}

      {/* Complimentary Token Notice Banner */}
      {isComplimentaryActive && (
        <div
          role="status"
          className="p-3.5 rounded-xl bg-emerald-500/[0.08] border border-emerald-500/25 text-xs flex flex-wrap items-center justify-between gap-2 text-emerald-200"
        >
          <div className="flex items-center gap-2">
            <Ticket className="w-4 h-4 text-emerald-400 flex-shrink-0" />
            <span>
              Activated via <strong>100% Discount Token</strong>{' '}
              <code className="px-1.5 py-0.5 rounded bg-black/30 font-mono text-emerald-300">
                {complimentary?.tokenCode}
              </code>{' '}
              — no recurring Razorpay charges are scheduled.
            </span>
          </div>
          {isPermanentComplimentary && (
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 font-mono text-[11px] text-emerald-300">
              <InfinityIcon className="w-3.5 h-3.5" />
              <span>Permanent Until Revoked</span>
            </span>
          )}
        </div>
      )}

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
            <span className="px-2.5 py-1 rounded-full text-[11px] font-medium bg-[#101318] text-emerald-300 border border-white/[0.08]">
              Source: {sourceLabel}
            </span>
            {cancelAtPeriodEnd && (
              <span className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">
                Cancels at Period End
              </span>
            )}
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
                  {isComplimentaryActive ? (
                    <>
                      <span>₹0</span>{' '}
                      <span className="text-xs text-emerald-300/80">(100% Complimentary)</span>
                    </>
                  ) : (
                    <>
                      {formatInr(displayedPrice)}
                      {planId !== 'free' &&
                        (subscription?.billingCycle === 'annual' ? ' / year' : ' / month')}
                    </>
                  )}
                </span>
              )}
              {isFreeFallbackActive && (
                <span className="text-xs text-rose-300 font-medium">
                  (Free fallback active — previous {subscribedPlanId} subscription is{' '}
                  {status.replace('_', ' ')})
                </span>
              )}
            </div>
            {matchedPlan?.description && (
              <p className="text-xs text-text-secondary mt-1 max-w-2xl">
                {matchedPlan.description}
              </p>
            )}
          </div>

          {/* Dates row */}
          {(startDate || endDate || isPermanentComplimentary) && (
            <div className="flex flex-wrap items-center gap-4 text-xs text-text-secondary pt-1">
              {startDate && (
                <div className="flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-emerald-400" />
                  <span className="text-text-muted">
                    {isComplimentaryActive ? 'Access Start:' : 'Period Start:'}
                  </span>
                  <span className="font-mono text-text-primary">{startDate}</span>
                </div>
              )}
              {isPermanentComplimentary ? (
                <div className="flex items-center gap-1.5">
                  <InfinityIcon className="w-3.5 h-3.5 text-emerald-400" />
                  <span className="text-text-muted">Access Expiry:</span>
                  <span className="font-mono text-emerald-300 font-semibold">
                    Permanent (No Auto-Expiry)
                  </span>
                </div>
              ) : (
                endDate && (
                  <div className="flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-emerald-400" />
                    <span className="text-text-muted">
                      {isComplimentaryActive
                        ? 'Access Ends:'
                        : planId === 'free'
                          ? 'Monthly Quota Resets:'
                          : cancelAtPeriodEnd
                            ? 'Access Ends:'
                            : 'Renews / Period End:'}
                    </span>
                    <span className="font-mono text-text-primary">{endDate}</span>
                  </div>
                )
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

        {/* Right: Upgrade & Cancel Actions */}
        <div className="flex flex-col sm:flex-row lg:flex-col items-stretch sm:items-center lg:items-end justify-between gap-3 pt-4 lg:pt-0 border-t lg:border-t-0 lg:border-l border-white/[0.06] lg:pl-6 lg:min-w-[230px]">
          <div className="text-left lg:text-right">
            <div className="text-xs font-semibold text-text-primary">
              {isTopPlan ? 'Highest Plan Active' : 'Need Higher Capacity?'}
            </div>
            <p className="text-[11px] text-text-muted mt-0.5">
              {isTopPlan
                ? 'You have full access to Agency tier quotas and features.'
                : 'Compare paid plans below or redeem a discount token to unlock higher limits.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center lg:flex-col lg:items-end gap-2">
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
            {canCancelRecurring && onCancelClick && (
              <button
                type="button"
                onClick={onCancelClick}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#101318] hover:bg-rose-500/10 border border-white/[0.08] hover:border-rose-500/30 text-text-secondary hover:text-rose-300 font-medium text-xs transition-colors whitespace-nowrap"
              >
                <span>Cancel Subscription</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
};

export default CurrentSubscriptionOverview;
