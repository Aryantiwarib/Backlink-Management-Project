import React, { useState } from 'react';
import {
  Ticket,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Clock,
  Infinity as InfinityIcon,
  Sparkles,
  X
} from 'lucide-react';
import { discountTokenService } from '../../api/discountTokenService';
import { formatDateSafe, formatInr } from '../../utils/quotaErrors';

const PLAN_LABELS = {
  starter: 'Starter',
  growth: 'Growth',
  agency: 'Agency'
};

export const DiscountTokenRedemptionCard = ({
  plans = [],
  billingCycle: defaultBillingCycle = 'monthly',
  onRedemptionSuccess,
  onProceedToCheckout
}) => {
  const [tokenInput, setTokenInput] = useState('');
  const [selectedPlan, setSelectedPlan] = useState('');
  const [tokenBillingCycle, setTokenBillingCycle] = useState(
    defaultBillingCycle === 'annual' ? 'annual' : 'monthly'
  );
  const [validating, setValidating] = useState(false);
  const [redeeming, setRedeeming] = useState(false);
  const [validationResult, setValidationResult] = useState(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [successMessage, setSuccessMessage] = useState('');

  const handleValidate = async (e) => {
    e.preventDefault();
    const cleaned = tokenInput.trim().toUpperCase();
    if (!cleaned) {
      setErrorMessage('Please enter a discount token code.');
      return;
    }

    setValidating(true);
    setErrorMessage('');
    setSuccessMessage('');
    try {
      const preview = await discountTokenService.validateToken({
        token: cleaned,
        ...(selectedPlan ? { plan: selectedPlan } : {}),
        billingCycle: tokenBillingCycle
      });
      setValidationResult(preview);
      setSelectedPlan(preview.selectedPlan || preview.applicablePlans?.[0] || '');
      if (preview.billingCycle) {
        setTokenBillingCycle(preview.billingCycle);
      }
    } catch (err) {
      setValidationResult(null);
      setErrorMessage(err.message || 'Unable to validate discount token.');
    } finally {
      setValidating(false);
    }
  };

  const handlePreviewSelectionChange = async ({ nextPlan, nextCycle }) => {
    const planArg = nextPlan ?? (selectedPlan || validationResult?.selectedPlan);
    const cycleArg = nextCycle ?? tokenBillingCycle;
    if (nextPlan) setSelectedPlan(nextPlan);
    if (nextCycle) setTokenBillingCycle(nextCycle);

    if (!validationResult?.token) return;
    setValidating(true);
    setErrorMessage('');
    try {
      const updated = await discountTokenService.validateToken({
        token: validationResult.token,
        ...(planArg ? { plan: planArg } : {}),
        billingCycle: cycleArg
      });
      setValidationResult(updated);
    } catch (err) {
      setErrorMessage(err.message || 'Unable to recalculate discounted pricing.');
    } finally {
      setValidating(false);
    }
  };

  const handleClear = () => {
    setTokenInput('');
    setSelectedPlan('');
    setValidationResult(null);
    setErrorMessage('');
    setSuccessMessage('');
  };

  const handleRedeem = async () => {
    if (!validationResult || redeeming) return;
    const planToActivate = selectedPlan || validationResult.selectedPlan;

    // 1%–99% partial discount tokens proceed through Razorpay Checkout for the remaining payable amount
    if (validationResult.requiresPayment || validationResult.discountPercentage < 100) {
      if (onProceedToCheckout) {
        onProceedToCheckout({
          planKey: planToActivate,
          billingCycle: tokenBillingCycle,
          appliedToken: validationResult
        });
      }
      return;
    }

    setRedeeming(true);
    setErrorMessage('');
    try {
      const res = await discountTokenService.redeemToken({
        token: validationResult.token,
        plan: planToActivate
      });
      setValidationResult(null);
      setTokenInput('');
      setSelectedPlan('');
      setSuccessMessage(
        `${res.planName || PLAN_LABELS[planToActivate] || planToActivate} plan activated with 100% complimentary access (₹0 payable).`
      );
      if (onRedemptionSuccess) {
        await onRedemptionSuccess(res);
      }
    } catch (err) {
      setErrorMessage(err.message || 'Failed to redeem discount token.');
    } finally {
      setRedeeming(false);
    }
  };

  const activePlanForPreview = selectedPlan || validationResult?.selectedPlan;
  const isPartialDiscount = Boolean(
    validationResult &&
      (validationResult.requiresPayment || validationResult.discountPercentage < 100)
  );
  const foundPlan = plans.find((p) => p.id === activePlanForPreview);
  const originalPriceInr =
    validationResult?.originalPriceInr ??
    (tokenBillingCycle === 'annual' ? foundPlan?.pricing?.annual : foundPlan?.pricing?.monthly) ??
    0;
  const payableAmountInr =
    validationResult?.payableAmountInr ?? (isPartialDiscount ? originalPriceInr : 0);
  const discountAmountInr =
    validationResult?.discountAmountInr ?? Math.max(0, originalPriceInr - payableAmountInr);

  return (
    <section
      aria-label="Redeem Discount Token"
      className="bg-[#15191E] border border-white/[0.07] rounded-2xl p-5 sm:p-6 shadow-card space-y-4"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-center text-emerald-400">
            <Ticket className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-text-primary">Have a discount token?</h3>
            <p className="text-xs text-text-muted">
              Apply a 100% token for instant complimentary access, or a 1%–99% token for a discounted Razorpay Checkout.
            </p>
          </div>
        </div>
      </div>

      <form onSubmit={handleValidate} className="flex flex-col sm:flex-row gap-2.5">
        <div className="relative flex-1">
          <input
            type="text"
            value={tokenInput}
            onChange={(e) => {
              setTokenInput(e.target.value.toUpperCase());
              if (errorMessage) setErrorMessage('');
            }}
            placeholder="Enter token code (e.g. LNK-XXXX-XXXX-XXXX)"
            className="w-full px-3.5 py-2.5 rounded-xl bg-[#101318] border border-white/[0.08] text-xs font-mono text-text-primary placeholder:text-text-subtle focus:outline-none focus:border-emerald-500/50 pr-9"
            disabled={validating || redeeming}
          />
          {tokenInput && !validating && !redeeming && (
            <button
              type="button"
              onClick={handleClear}
              aria-label="Clear discount token"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-text-muted hover:text-text-primary"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
        <button
          type="submit"
          disabled={validating || redeeming || !tokenInput.trim()}
          className="inline-flex items-center justify-center gap-1.5 px-5 py-2.5 rounded-xl bg-[#101318] hover:bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 font-semibold text-xs transition-colors disabled:opacity-50"
        >
          {validating && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          <span>{validating ? 'Validating...' : 'Apply'}</span>
        </button>
      </form>

      {errorMessage && (
        <div
          role="alert"
          className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200 flex items-start gap-2.5"
        >
          <AlertCircle className="w-4 h-4 text-rose-400 flex-shrink-0 mt-0.5" />
          <span>{errorMessage}</span>
        </div>
      )}

      {successMessage && (
        <div
          role="status"
          className="p-3.5 rounded-xl bg-emerald-500/15 border border-emerald-500/35 text-xs text-emerald-200 flex items-start gap-2.5"
        >
          <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0 mt-0.5" />
          <span>{successMessage}</span>
        </div>
      )}

      {validationResult && (
        <div className="p-4 rounded-xl bg-[#101318] border border-emerald-500/35 space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] pb-3">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-emerald-400" />
              <span className="font-bold text-text-primary font-mono">
                {validationResult.token}
              </span>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                {validationResult.discountPercentage}% OFF
              </span>
            </div>
            <span className="inline-flex items-center gap-1.5 text-[11px] text-emerald-300 font-mono">
              {isPartialDiscount ? (
                <>
                  <Clock className="w-3.5 h-3.5" />
                  <span>First Billing Period • Razorpay Checkout</span>
                </>
              ) : validationResult.durationType === 'permanent' ? (
                <>
                  <InfinityIcon className="w-3.5 h-3.5" />
                  <span>Permanent Access</span>
                </>
              ) : (
                <>
                  <Clock className="w-3.5 h-3.5" />
                  <span>Fixed • {validationResult.durationDays} Days</span>
                </>
              )}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label
                htmlFor="token-plan-select"
                className="block text-[11px] text-text-muted mb-1"
              >
                Plan to Activate
              </label>
              {validationResult.applicablePlans?.length > 1 ? (
                <select
                  id="token-plan-select"
                  value={activePlanForPreview}
                  onChange={(e) => handlePreviewSelectionChange({ nextPlan: e.target.value })}
                  disabled={redeeming || validating}
                  className="w-full px-3 py-2 rounded-lg bg-[#15191E] border border-white/[0.1] text-xs font-semibold text-text-primary focus:outline-none focus:border-emerald-500/50"
                >
                  {validationResult.applicablePlans.map((pKey) => (
                    <option key={pKey} value={pKey}>
                      {PLAN_LABELS[pKey] || pKey}
                    </option>
                  ))}
                </select>
              ) : (
                <div className="px-3 py-2 rounded-lg bg-[#15191E] border border-white/[0.06] font-semibold text-text-primary">
                  {PLAN_LABELS[activePlanForPreview] || activePlanForPreview}
                </div>
              )}
            </div>

            <div>
              <div className="text-[11px] text-text-muted mb-1">
                {isPartialDiscount ? 'Billing Cycle' : 'Access Duration'}
              </div>
              {isPartialDiscount ? (
                <div className="grid grid-cols-2 gap-1.5">
                  {['monthly', 'annual'].map((cycle) => (
                    <button
                      key={cycle}
                      type="button"
                      disabled={validating}
                      onClick={() => handlePreviewSelectionChange({ nextCycle: cycle })}
                      className={`px-2.5 py-2 rounded-lg border text-[11px] font-semibold capitalize transition-colors ${
                        tokenBillingCycle === cycle
                          ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                          : 'bg-[#15191E] border-white/[0.07] text-text-secondary hover:border-white/[0.15]'
                      }`}
                    >
                      {cycle}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="px-3 py-2 rounded-lg bg-[#15191E] border border-white/[0.06] font-mono text-text-primary">
                  {validationResult.durationType === 'permanent'
                    ? 'Permanent (Until Revoked)'
                    : `${validationResult.durationDays} days (Ends ${formatDateSafe(validationResult.accessEndsAt) || 'auto'})`}
                </div>
              )}
            </div>

            <div>
              <div className="text-[11px] text-text-muted mb-1">
                {isPartialDiscount ? 'Discounted First Payment' : 'Amount Due Today'}
              </div>
              <div className="px-3 py-2 rounded-lg bg-[#15191E] border border-emerald-500/25 flex flex-wrap items-baseline gap-2 font-mono">
                <span className="text-text-muted line-through">
                  {formatInr(originalPriceInr)}
                </span>
                <span className="text-base font-extrabold text-emerald-400">
                  {formatInr(payableAmountInr)}
                </span>
                <span className="text-[10px] text-emerald-300">
                  (-{formatInr(discountAmountInr)} • {validationResult.discountPercentage}% off)
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
            <p className="text-[11px] text-text-muted">
              {isPartialDiscount ? (
                <>
                  First {tokenBillingCycle} period billed at{' '}
                  <strong className="text-emerald-300">{formatInr(payableAmountInr)}</strong> via Razorpay Checkout. Renews at regular{' '}
                  <strong className="text-text-primary">{formatInr(originalPriceInr)}</strong>/{tokenBillingCycle === 'annual' ? 'year' : 'month'}.
                </>
              ) : (
                <>
                  No Razorpay checkout required. Confirm below to activate{' '}
                  <strong className="text-text-primary">
                    {PLAN_LABELS[activePlanForPreview] || activePlanForPreview}
                  </strong>{' '}
                  complimentary access immediately.
                </>
              )}
            </p>
            <button
              type="button"
              onClick={handleRedeem}
              disabled={redeeming || validating}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black font-semibold text-xs transition-colors shadow-glow-brand whitespace-nowrap disabled:opacity-50"
            >
              {redeeming && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>
                {isPartialDiscount
                  ? `Proceed to Razorpay Checkout (${formatInr(payableAmountInr)})`
                  : redeeming
                    ? 'Activating Plan...'
                    : 'Confirm & Redeem Token (₹0)'}
              </span>
            </button>
          </div>
        </div>
      )}
    </section>
  );
};

export default DiscountTokenRedemptionCard;
