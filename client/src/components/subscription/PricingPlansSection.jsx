import React from 'react';
import { Check, Sparkles } from 'lucide-react';
import {
  formatInr,
  formatLimitNumber,
  calculateAnnualSavings
} from '../../utils/quotaErrors';

const PLAN_ORDER = ['free', 'starter', 'growth', 'agency'];

export const PricingPlansSection = ({
  plans = [],
  currentPlanId = 'free',
  billingCycle = 'monthly',
  onBillingCycleChange,
  onSelectPlan,
  loading = false
}) => {
  const orderedPlans = [...plans].sort(
    (a, b) => PLAN_ORDER.indexOf(a.id) - PLAN_ORDER.indexOf(b.id)
  );

  // Representative savings percentage derived strictly from paid plans in backend payload
  const maxDiscountPercent = orderedPlans.reduce((max, plan) => {
    const savings = calculateAnnualSavings(plan.pricing?.monthly, plan.pricing?.annual);
    return savings && savings.discountPercent > max ? savings.discountPercent : max;
  }, 0);

  return (
    <section
      id="pricing-plans"
      aria-label="Subscription Pricing Plans"
      className="space-y-5"
    >
      {/* Header + Billing Cycle Toggle */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h3 className="text-lg font-bold text-text-primary tracking-tight">
            Available Plans & Pricing
          </h3>
          <p className="text-xs text-text-muted mt-0.5">
            Transparent INR pricing scaled to your backlink campaigns and monthly volume.
          </p>
        </div>

        <div
          className="inline-flex items-center bg-[#15191E] border border-white/[0.08] p-1 rounded-xl self-start sm:self-auto"
          role="group"
          aria-label="Billing cycle toggle"
        >
          <button
            type="button"
            onClick={() => onBillingCycleChange('monthly')}
            aria-pressed={billingCycle === 'monthly'}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
              billingCycle === 'monthly'
                ? 'bg-emerald-500 text-black shadow-glow-brand'
                : 'text-text-secondary hover:text-text-primary'
            }`}
          >
            Monthly
          </button>
          <button
            type="button"
            onClick={() => onBillingCycleChange('annual')}
            aria-pressed={billingCycle === 'annual'}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors flex items-center gap-1.5 ${
              billingCycle === 'annual'
                ? 'bg-emerald-500 text-black shadow-glow-brand'
                : 'text-text-secondary hover:text-text-primary'
            }`}
          >
            <span>Annually</span>
            {maxDiscountPercent > 0 && (
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${
                  billingCycle === 'annual'
                    ? 'bg-black/20 text-black font-bold'
                    : 'bg-emerald-500/15 text-emerald-400'
                }`}
              >
                Save {maxDiscountPercent}%
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Pricing Cards Grid */}
      {loading && orderedPlans.length === 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div
              key={i}
              className="h-96 rounded-2xl bg-[#15191E] border border-white/[0.06] animate-pulse"
            />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
          {orderedPlans.map((plan) => {
            const isCurrent = plan.id === currentPlanId;
            const currentIdx = PLAN_ORDER.indexOf(currentPlanId);
            const planIdx = PLAN_ORDER.indexOf(plan.id);
            const isUpgrade = planIdx > currentIdx;

            const monthlyPrice = plan.pricing?.monthly ?? 0;
            const annualPrice = plan.pricing?.annual ?? 0;
            const displayPrice = billingCycle === 'annual' ? annualPrice : monthlyPrice;
            const annualSavings = calculateAnnualSavings(monthlyPrice, annualPrice);

            const highlights = [
              `${formatLimitNumber(plan.limits?.websites)} Website${
                plan.limits?.websites === 1 ? '' : 's'
              }`,
              `${formatLimitNumber(plan.limits?.campaigns)} Campaign${
                plan.limits?.campaigns === 1 ? '' : 's'
              }`,
              `${formatLimitNumber(plan.limits?.savedProspects)} Saved Prospects`,
              `${formatLimitNumber(plan.limits?.seoAnalyses)} SEO Analyses / mo`,
              `${formatLimitNumber(plan.limits?.backlinkRows)} Backlink Rows / mo`,
              `${formatLimitNumber(plan.limits?.competitorAnalyses)} Competitor Analyses / mo`,
              `${formatLimitNumber(plan.limits?.aiEmailGenerations)} AI Emails / mo`,
              `${formatLimitNumber(plan.limits?.bulkEmailRecipients)} Email Recipients / mo`
            ];

            return (
              <div
                key={plan.id}
                className={`rounded-2xl p-5 flex flex-col justify-between transition-colors ${
                  isCurrent
                    ? 'bg-[#15191E] border-2 border-emerald-500/70 shadow-glow-brand'
                    : plan.id === 'growth'
                      ? 'bg-[#15191E] border border-emerald-500/25 hover:border-emerald-500/45'
                      : 'bg-[#15191E] border border-white/[0.07] hover:border-white/[0.15]'
                }`}
              >
                <div className="space-y-4">
                  {/* Top Badges */}
                  <div className="flex items-center justify-between gap-2 min-h-[24px]">
                    <h4 className="text-base font-bold text-text-primary">{plan.name}</h4>
                    {isCurrent ? (
                      <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
                        Current Plan
                      </span>
                    ) : plan.id === 'growth' ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/25">
                        <Sparkles className="w-3 h-3" />
                        Popular
                      </span>
                    ) : null}
                  </div>

                  <p className="text-xs text-text-muted min-h-[34px]">
                    {plan.description}
                  </p>

                  {/* Price Block */}
                  <div className="pb-4 border-b border-white/[0.06]">
                    <div className="flex items-baseline gap-1.5">
                      <span className="text-3xl font-extrabold font-mono text-text-primary tracking-tight">
                        {formatInr(displayPrice)}
                      </span>
                      <span className="text-xs text-text-muted">
                        {billingCycle === 'annual' ? '/ year' : '/ month'}
                      </span>
                    </div>

                    {billingCycle === 'annual' && annualSavings ? (
                      <div className="mt-1.5 flex items-center gap-2 text-[11px] font-mono">
                        <span className="text-emerald-400 font-semibold">
                          {formatInr(annualSavings.equivalentMonthly)}/mo billed annually
                        </span>
                        <span className="text-text-muted">
                          (Save {formatInr(annualSavings.savingsAmount)})
                        </span>
                      </div>
                    ) : (
                      <div className="mt-1.5 text-[11px] text-text-muted">
                        {monthlyPrice === 0
                          ? 'Free forever • No card required'
                          : 'Billed monthly in INR'}
                      </div>
                    )}
                  </div>

                  {/* Limits List */}
                  <ul className="space-y-2 text-xs text-text-secondary">
                    {highlights.map((item) => (
                      <li key={item} className="flex items-center gap-2">
                        <Check className="w-3.5 h-3.5 text-emerald-400 flex-shrink-0" />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                {/* Action Button */}
                <div className="pt-5 mt-5 border-t border-white/[0.06]">
                  {isCurrent ? (
                    <button
                      type="button"
                      disabled
                      className="w-full py-2.5 px-4 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-semibold text-xs cursor-default"
                    >
                      Active Plan
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onSelectPlan(plan)}
                      className={`w-full py-2.5 px-4 rounded-xl font-semibold text-xs transition-colors ${
                        isUpgrade
                          ? 'bg-emerald-500 hover:bg-emerald-400 text-black shadow-glow-brand'
                          : 'bg-[#101318] hover:bg-white/[0.06] border border-white/[0.1] text-text-primary'
                      }`}
                    >
                      {isUpgrade ? `Select ${plan.name}` : `Switch to ${plan.name}`}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};

export default PricingPlansSection;
