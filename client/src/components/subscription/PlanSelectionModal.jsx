import React, { useState, useEffect, useCallback } from 'react';
import {
  X,
  ArrowRight,
  Info,
  CheckCircle2,
  CreditCard,
  AlertCircle,
  Clock,
  Loader2,
  RefreshCw,
  ShieldCheck
} from 'lucide-react';
import {
  formatInr,
  formatLimitNumber,
  calculateAnnualSavings,
  METRIC_METADATA,
  FEATURE_LABELS
} from '../../utils/quotaErrors';
import { subscriptionService } from '../../api/subscriptionService';
import { openRazorpaySubscriptionCheckout } from '../../utils/razorpayCheckout';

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
  user = null,
  paymentGateway = null,
  onSubscriptionUpdated,
  onCancelCurrentPaidClick
}) => {
  const [flowState, setFlowState] = useState('idle');
  // 'idle' | 'creating' | 'awaiting_checkout' | 'verifying' | 'pending_confirmation' | 'confirmed' | 'dismissed' | 'error'
  const [statusMessage, setStatusMessage] = useState('');
  const [activeSubId, setActiveSubId] = useState(null);

  useEffect(() => {
    setFlowState('idle');
    setStatusMessage('');
    setActiveSubId(null);
  }, [isOpen, selectedPlan?.id, billingCycle]);

  const handleCheckActivation = useCallback(async () => {
    setFlowState('verifying');
    setStatusMessage('Checking authoritative subscription status with Razorpay...');
    try {
      const result = await subscriptionService.reconcileSubscription();
      if (result.activated || result.state === 'active') {
        setFlowState('confirmed');
        setStatusMessage(
          `Subscription confirmed! Your ${selectedPlan?.name || 'paid'} plan is now active.`
        );
        if (onSubscriptionUpdated) {
          await onSubscriptionUpdated(result);
        }
      } else if (['halted', 'cancelled', 'expired', 'failed'].includes(result.state)) {
        setFlowState('error');
        setStatusMessage(
          `Subscription status is ${result.state}. Your active plan was not upgraded.`
        );
      } else {
        setFlowState('pending_confirmation');
        setStatusMessage(
          'Payment is authorized and awaiting Razorpay confirmation. Please check again shortly.'
        );
        if (onSubscriptionUpdated) {
          await onSubscriptionUpdated(result);
        }
      }
    } catch (err) {
      setFlowState('error');
      setStatusMessage(err.message || 'Unable to verify subscription status right now.');
    }
  }, [selectedPlan?.name, onSubscriptionUpdated]);

  if (!isOpen || !selectedPlan) return null;

  const isFreeSelection = selectedPlan.id === 'free';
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

  const isBusy =
    flowState === 'creating' || flowState === 'awaiting_checkout' || flowState === 'verifying';

  const handleCheckoutClick = async () => {
    if (isBusy || isFreeSelection) return;

    setFlowState('creating');
    setStatusMessage('Initializing recurring Razorpay subscription...');

    try {
      const checkout = await subscriptionService.createCheckout({
        planId: selectedPlan.id,
        billingCycle
      });

      setActiveSubId(checkout.subscriptionId);
      setFlowState('awaiting_checkout');
      setStatusMessage('Complete payment authorization in Razorpay Checkout...');

      const rzpOutcome = await openRazorpaySubscriptionCheckout({
        keyId: checkout.keyId,
        subscriptionId: checkout.subscriptionId,
        planName: selectedPlan.name,
        billingCycle,
        prefill: {
          name: user?.name,
          email: user?.email
        }
      });

      if (rzpOutcome.status === 'dismissed') {
        setFlowState('dismissed');
        setStatusMessage(
          'Razorpay checkout was closed before authorization completed. Your current plan has not been changed.'
        );
        return;
      }

      if (rzpOutcome.status === 'failed') {
        setFlowState('error');
        setStatusMessage(
          rzpOutcome.error?.description ||
            'Payment failed inside Razorpay Checkout. No plan changes were applied.'
        );
        return;
      }

      if (rzpOutcome.status !== 'authorized' || !rzpOutcome.payload) {
        setFlowState('error');
        setStatusMessage('Did not receive a valid authorization payload from Razorpay.');
        return;
      }

      // Never trust client modal handler alone — verify signature & state on backend
      setFlowState('verifying');
      setStatusMessage('Verifying payment signature with LINKORA server...');

      const verifyResult = await subscriptionService.verifyPayment(rzpOutcome.payload);

      if (verifyResult.activated && verifyResult.state === 'active') {
        setFlowState('confirmed');
        setStatusMessage(
          verifyResult.message ||
            `Payment verified! Your ${selectedPlan.name} plan is now active.`
        );
        if (onSubscriptionUpdated) {
          await onSubscriptionUpdated(verifyResult);
        }
      } else {
        setFlowState('pending_confirmation');
        setStatusMessage(
          verifyResult.message ||
            'Payment signature verified. Waiting for Razorpay activation webhook confirmation.'
        );
        if (onSubscriptionUpdated) {
          await onSubscriptionUpdated(verifyResult);
        }
      }
    } catch (err) {
      setFlowState('error');
      setStatusMessage(
        err.message || 'Unable to start or verify subscription checkout. Please try again.'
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
                Review plan differences and authorize recurring billing via Razorpay
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={flowState === 'verifying'}
            className="p-1.5 rounded-lg text-text-muted hover:text-text-primary hover:bg-white/[0.05] transition-colors disabled:opacity-50"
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
              <div className="text-[11px] uppercase tracking-wider text-text-muted font-semibold flex items-center gap-2">
                <span>Billing Summary ({billingCycle === 'annual' ? 'Annual' : 'Monthly'})</span>
                {paymentGateway?.testMode && (
                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/25 text-emerald-300 text-[10px] font-mono">
                    Test Mode
                  </span>
                )}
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

          {/* Free Plan Notice */}
          {isFreeSelection && (
            <div className="p-3.5 rounded-xl bg-amber-500/[0.08] border border-amber-500/25 flex items-start gap-2.5 text-amber-200">
              <Info className="w-4 h-4 text-amber-300 flex-shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="font-semibold">Switching to Free Tier</div>
                <p className="text-text-secondary leading-relaxed">
                  To downgrade from a paid recurring subscription back to Free, cancel your
                  current paid subscription so recurring billing stops safely.
                </p>
                {onCancelCurrentPaidClick && currentPlan?.id !== 'free' && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onCancelCurrentPaidClick();
                    }}
                    className="mt-1 inline-flex items-center gap-1 text-amber-300 hover:text-amber-200 font-semibold underline"
                  >
                    Open Cancellation Options
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Backend Gateway Not Configured Warning */}
          {!isFreeSelection && paymentGateway && !paymentGateway.checkoutConfigured && (
            <div className="p-3.5 rounded-xl bg-amber-500/[0.08] border border-amber-500/25 flex items-start gap-2.5 text-amber-200">
              <Info className="w-4 h-4 text-amber-300 flex-shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="font-semibold">Razorpay Configuration Pending</div>
                <p className="text-text-secondary leading-relaxed">
                  Server Razorpay test credentials or plan IDs have not been configured in the
                  environment yet. Your active plan cannot be upgraded until gateway keys are set.
                </p>
              </div>
            </div>
          )}

          {/* Interactive Checkout Status States */}
          {(flowState === 'creating' ||
            flowState === 'awaiting_checkout' ||
            flowState === 'verifying') && (
            <div
              role="status"
              className="p-3.5 rounded-xl bg-emerald-500/[0.07] border border-emerald-500/25 flex items-center gap-2.5 text-emerald-200"
            >
              <Loader2 className="w-4 h-4 text-emerald-400 animate-spin flex-shrink-0" />
              <span>{statusMessage}</span>
            </div>
          )}

          {flowState === 'pending_confirmation' && (
            <div
              role="status"
              className="p-3.5 rounded-xl bg-amber-500/[0.09] border border-amber-500/30 space-y-2 text-amber-200"
            >
              <div className="flex items-start gap-2.5">
                <Clock className="w-4 h-4 text-amber-300 flex-shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">Awaiting Razorpay Confirmation</div>
                  <p className="text-text-secondary mt-0.5 leading-relaxed">{statusMessage}</p>
                  {activeSubId && (
                    <p className="text-[11px] font-mono text-text-muted mt-1">
                      Ref: {activeSubId}
                    </p>
                  )}
                </div>
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handleCheckActivation}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 font-semibold transition-colors"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Check Activation Status</span>
                </button>
              </div>
            </div>
          )}

          {flowState === 'confirmed' && (
            <div
              role="status"
              className="p-3.5 rounded-xl bg-emerald-500/15 border border-emerald-500/35 flex items-start gap-2.5 text-emerald-200"
            >
              <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">Subscription Activated</div>
                <p className="text-emerald-100/90 mt-0.5">{statusMessage}</p>
              </div>
            </div>
          )}

          {flowState === 'dismissed' && (
            <div
              role="status"
              className="p-3.5 rounded-xl bg-white/[0.04] border border-white/[0.1] flex items-start gap-2.5 text-text-secondary"
            >
              <Info className="w-4 h-4 text-text-muted flex-shrink-0 mt-0.5" />
              <span>{statusMessage}</span>
            </div>
          )}

          {flowState === 'error' && (
            <div
              role="alert"
              className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 flex items-start gap-2.5 text-rose-200"
            >
              <AlertCircle className="w-4 h-4 text-rose-400 flex-shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">Checkout Could Not Complete</div>
                <p className="text-rose-200/90 mt-0.5 leading-relaxed">{statusMessage}</p>
              </div>
            </div>
          )}

          {/* Security Footer Note */}
          {!isFreeSelection && (
            <div className="flex items-center gap-2 text-[11px] text-text-muted">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 flex-shrink-0" />
              <span>
                Pricing is enforced server-side in INR and verified via Razorpay HMAC signature +
                webhook confirmation.
              </span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-white/[0.06] bg-[#101318] flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            disabled={flowState === 'verifying'}
            className="px-4 py-2 rounded-xl text-xs font-medium text-text-secondary hover:text-text-primary hover:bg-white/[0.05] transition-colors disabled:opacity-50"
          >
            {flowState === 'confirmed' ? 'Done' : 'Close'}
          </button>

          {!isFreeSelection && flowState !== 'confirmed' && (
            <button
              type="button"
              onClick={handleCheckoutClick}
              disabled={isBusy || flowState === 'pending_confirmation'}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black font-semibold text-xs transition-colors shadow-glow-brand disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>
                {flowState === 'creating'
                  ? 'Preparing Checkout...'
                  : flowState === 'verifying'
                    ? 'Verifying Payment...'
                    : flowState === 'error' || flowState === 'dismissed'
                      ? 'Retry Checkout'
                      : 'Proceed to Checkout'}
              </span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default PlanSelectionModal;
