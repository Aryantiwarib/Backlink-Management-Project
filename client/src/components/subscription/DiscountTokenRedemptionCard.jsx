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
  onRedemptionSuccess
}) => {
  const [tokenInput, setTokenInput] = useState('');
  const [selectedPlan, setSelectedPlan] = useState('');
  const [validating, setValidating] = useState(false);
  const [redeeming, setRedeeming] = useState(false);
  const [validationResult, setValidationResult] = useState(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [successMessage, setSuccessMessage] = useState('');

  const getOriginalPlanPrice = (planKey) => {
    const found = plans.find((p) => p.id === planKey);
    return found?.pricing?.monthly ?? validationResult?.originalPriceInr ?? 0;
  };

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
        ...(selectedPlan ? { plan: selectedPlan } : {})
      });
      setValidationResult(preview);
      setSelectedPlan(preview.selectedPlan || preview.applicablePlans?.[0] || '');
    } catch (err) {
      setValidationResult(null);
      setErrorMessage(err.message || 'Unable to validate discount token.');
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
  const originalPriceInr = activePlanForPreview
    ? getOriginalPlanPrice(activePlanForPreview)
    : validationResult?.originalPriceInr ?? 0;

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
              Redeem an official 100% LINKORA token to activate a paid plan without Razorpay payment.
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
              {validationResult.durationType === 'permanent' ? (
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
                  onChange={(e) => setSelectedPlan(e.target.value)}
                  disabled={redeeming}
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
              <div className="text-[11px] text-text-muted mb-1">Access Duration</div>
              <div className="px-3 py-2 rounded-lg bg-[#15191E] border border-white/[0.06] font-mono text-text-primary">
                {validationResult.durationType === 'permanent'
                  ? 'Permanent (Until Revoked)'
                  : `${validationResult.durationDays} days (Ends ${formatDateSafe(validationResult.accessEndsAt) || 'auto'})`}
              </div>
            </div>

            <div>
              <div className="text-[11px] text-text-muted mb-1">Amount Due Today</div>
              <div className="px-3 py-2 rounded-lg bg-[#15191E] border border-emerald-500/25 flex items-baseline gap-2 font-mono">
                <span className="text-text-muted line-through">
                  {formatInr(originalPriceInr)}
                </span>
                <span className="text-base font-extrabold text-emerald-400">₹0</span>
                <span className="text-[10px] text-emerald-300">(100% discount)</span>
              </div>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
            <p className="text-[11px] text-text-muted">
              No Razorpay checkout required. Confirm below to activate{' '}
              <strong className="text-text-primary">
                {PLAN_LABELS[activePlanForPreview] || activePlanForPreview}
              </strong>{' '}
              complimentary access immediately.
            </p>
            <button
              type="button"
              onClick={handleRedeem}
              disabled={redeeming}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black font-semibold text-xs transition-colors shadow-glow-brand whitespace-nowrap disabled:opacity-50"
            >
              {redeeming && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>
                {redeeming ? 'Activating Plan...' : 'Confirm & Redeem Token (₹0)'}
              </span>
            </button>
          </div>
        </div>
      )}
    </section>
  );
};

export default DiscountTokenRedemptionCard;
