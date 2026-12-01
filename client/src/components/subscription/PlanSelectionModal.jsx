import React, { useState, useEffect } from 'react';
import {
  X,
  ArrowRight,
  Info,
  CheckCircle2,
  CreditCard
} from 'lucide-react';
import {
  formatInr,
  formatLimitNumber,
  calculateAnnualSavings,
  METRIC_METADATA,
  FEATURE_LABELS
} from '../../utils/quotaErrors';

const ALL_COMPARE_METRICS = [
  'websites',
  'campaigns',
  'savedProspects',
  'seoAnalyses',
  'backlinkRows',
  'competitorAnalyses',
  'aiEmailGenerations',
  'bulkEmailRecipients'
];

export const PlanSelectionModal = ({
  isOpen,
  onClose,
  selectedPlan,
  currentPlan,
  billingCycle = 'monthly',
  onComingSoonAcknowledge
}) => {
  const [checkoutNoticeVisible, setCheckoutNoticeVisible] = useState(false);

  useEffect(() => {
    setCheckoutNoticeVisible(false);
  }, [isOpen, selectedPlan?.id, billingCycle]);

  if (!isOpen || !selectedPlan) return null;

  const monthlyPrice = selectedPlan.pricing?.monthly ?? 0;
  const annualPrice = selectedPlan.pricing?.annual ?? 0;
  const selectedPrice = billingCycle === 'annual' ? annualPrice : monthlyPrice;
  const annualSavings =
    billingCycle === 'annual' ? calculateAnnualSavings(monthlyPrice, annualPrice) : null;

  const currentLimits = currentPlan?.limits || {};
  const nextLimits = selectedPlan.limits || {};
  const currentFeatures = currentPlan?.features || {};
  const nextFeatures = selectedPlan.features || {};

  const limitChanges = ALL_COMPARE_METRICS.map((key) => ({
    key,
    label: METRIC_METADATA[key]?.label || key,
    from: currentLimits[key],
    to: nextLimits[key]
  }));

  const featureChanges = Object.entries(FEATURE_LABELS).map(([key, label]) => ({
    key,
    label,
    from: Boolean(currentFeatures[key]),
    to: Boolean(nextFeatures[key])
  }));

  const handleCheckoutClick = () => {
    setCheckoutNoticeVisible(true);
    if (onComingSoonAcknowledge) {
      onComingSoonAcknowledge(
        'Subscription checkout is coming soon. Your current plan has not been changed.'
      );
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="plan-selection-modal-title"
    >
      <div className="bg-[#15191E] border border-white/[0.1] rounded-2xl w-full max-w-xl shadow-elevated overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-6 py-4 border-b border-white/[0.06] flex items-center justify-between bg-[#101318]">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-center text-emerald-400">
              <CreditCard className="w-4 h-4" />
            </div>
            <div>
              <h3 id="plan-selection-modal-title" className="text-sm font-bold text-text-primary">
                Selected Plan: {selectedPlan.name}
              </h3>
              <p className="text-[11px] text-text-muted">
                Review plan differences before checkout
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-text-muted hover:text-text-primary hover:bg-white/[0.05] transition-colors"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-5 text-xs">
          {/* Selected Price Summary */}
          <div className="p-4 rounded-xl bg-[#101318] border border-white/[0.06] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="text-[11px] uppercase tracking-wider text-text-muted font-semibold">
                Billing Summary ({billingCycle === 'annual' ? 'Annual' : 'Monthly'})
              </div>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="text-2xl font-extrabold font-mono text-emerald-400">
                  {formatInr(selectedPrice)}
                </span>
                <span className="text-text-muted">
                  {billingCycle === 'annual' ? '/ year' : '/ month'}
                </span>
              </div>
              {annualSavings && (
                <div className="text-[11px] text-emerald-300 font-mono mt-0.5">
                  {formatInr(annualSavings.equivalentMonthly)}/mo • Saves{' '}
                  {formatInr(annualSavings.savingsAmount)} ({annualSavings.discountPercent}%)
                </div>
              )}
            </div>
            <div className="text-left sm:text-right">
              <div className="text-[11px] text-text-muted">Plan Transition</div>
              <div className="mt-0.5 font-semibold text-text-primary flex items-center sm:justify-end gap-1.5">
                <span>{currentPlan?.name || 'Current'}</span>
                <ArrowRight className="w-3.5 h-3.5 text-emerald-400" />
                <span className="text-emerald-400">{selectedPlan.name}</span>
              </div>
            </div>
          </div>

          {/* What Changes */}
          <div className="space-y-2.5">
            <h4 className="text-[11px] uppercase tracking-wider font-semibold text-text-muted">
              Changes Compared to Your Current Plan
            </h4>
            <div className="bg-[#101318] border border-white/[0.06] rounded-xl divide-y divide-white/[0.05]">
              {limitChanges.map((item) => (
                <div
                  key={item.key}
                  className="px-3.5 py-2 flex items-center justify-between gap-2"
                >
                  <span className="text-text-secondary">{item.label}</span>
                  <div className="flex items-center gap-2 font-mono">
                    <span className="text-text-muted">{formatLimitNumber(item.from)}</span>
                    <ArrowRight className="w-3 h-3 text-text-muted" />
                    <span className="text-emerald-400 font-semibold">
                      {formatLimitNumber(item.to)}
                    </span>
                  </div>
                </div>
              ))}
              <div className="px-3.5 py-2 flex items-center justify-between gap-2">
                <span className="text-text-secondary">Analytics History</span>
                <div className="flex items-center gap-2 font-mono">
                  <span className="text-text-muted">
                    {currentFeatures.historicalAnalyticsDays ?? 7}d
                  </span>
                  <ArrowRight className="w-3 h-3 text-text-muted" />
                  <span className="text-emerald-400 font-semibold">
                    {nextFeatures.historicalAnalyticsDays ?? 7}d
                  </span>
                </div>
              </div>
              {featureChanges.map((feat) => (
                <div
                  key={feat.key}
                  className="px-3.5 py-2 flex items-center justify-between gap-2"
                >
                  <span className="text-text-secondary">{feat.label}</span>
                  <div className="flex items-center gap-2 font-mono">
                    <span className="text-text-muted">{feat.from ? 'Yes' : 'No'}</span>
                    <ArrowRight className="w-3 h-3 text-text-muted" />
                    <span
                      className={
                        feat.to ? 'text-emerald-400 font-semibold' : 'text-text-muted'
                      }
                    >
                      {feat.to ? 'Yes' : 'No'}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Payment Availability Notice */}
          <div className="p-3.5 rounded-xl bg-amber-500/[0.08] border border-amber-500/25 flex items-start gap-2.5 text-amber-200">
            <Info className="w-4 h-4 text-amber-300 flex-shrink-0 mt-0.5" />
            <div className="space-y-1">
              <div className="font-semibold">Payment Integration Unavailable</div>
              <p className="text-text-secondary leading-relaxed">
                Online checkout is not enabled yet. Selecting a plan will not charge you or
                modify your active subscription.
              </p>
            </div>
          </div>

          {checkoutNoticeVisible && (
            <div
              role="status"
              className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-start gap-2.5 text-emerald-200"
            >
              <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0 mt-0.5" />
              <span className="font-medium">
                Subscription checkout is coming soon. Your current plan has not been changed.
              </span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-white/[0.06] bg-[#101318] flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-xs font-medium text-text-secondary hover:text-text-primary hover:bg-white/[0.05] transition-colors"
          >
            Close
          </button>
          <button
            type="button"
            onClick={handleCheckoutClick}
            className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black font-semibold text-xs transition-colors shadow-glow-brand"
          >
            Proceed to Checkout
          </button>
        </div>
      </div>
    </div>
  );
};

export default PlanSelectionModal;
