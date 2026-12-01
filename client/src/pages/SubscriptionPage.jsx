import React, { useState, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CreditCard, RefreshCw, AlertCircle, Loader2 } from 'lucide-react';
import { subscriptionService } from '../api/subscriptionService';
import { useToast } from '../context/ToastContext';
import { CurrentSubscriptionOverview } from '../components/subscription/CurrentSubscriptionOverview';
import { UsageDashboard } from '../components/subscription/UsageDashboard';
import { PricingPlansSection } from '../components/subscription/PricingPlansSection';
import { PlanComparisonTable } from '../components/subscription/PlanComparisonTable';
import { PlanSelectionModal } from '../components/subscription/PlanSelectionModal';

export const SubscriptionPage = () => {
  const { addToast } = useToast();
  const [billingCycle, setBillingCycle] = useState('monthly');
  const [cycleInitialized, setCycleInitialized] = useState(false);
  const [selectedPlan, setSelectedPlan] = useState(null);

  const {
    data: summary,
    isLoading: loadingSummary,
    isFetching: fetchingSummary,
    error: summaryError,
    refetch: refetchSummary
  } = useQuery({
    queryKey: ['subscription', 'summary'],
    queryFn: () => subscriptionService.getSubscription(),
    staleTime: 1000 * 60
  });

  const {
    data: plans = [],
    isLoading: loadingPlans,
    isFetching: fetchingPlans,
    error: plansError,
    refetch: refetchPlans
  } = useQuery({
    queryKey: ['subscription', 'plans'],
    queryFn: () => subscriptionService.getPlans(),
    staleTime: 1000 * 60 * 10
  });

  useEffect(() => {
    if (!cycleInitialized && summary?.subscription?.billingCycle) {
      if (summary.subscription.billingCycle === 'annual') {
        setBillingCycle('annual');
      }
      setCycleInitialized(true);
    }
  }, [summary, cycleInitialized]);

  const handleRefresh = () => {
    refetchSummary();
    refetchPlans();
  };

  const handleScrollToPlans = () => {
    const el = document.getElementById('pricing-plans');
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const currentPlanId = (summary?.plan?.id || 'free').toLowerCase();
  const currentPlanFull =
    plans.find((p) => p.id === currentPlanId) ||
    (summary
      ? {
          id: currentPlanId,
          name: summary.plan?.name || 'Free',
          pricing: summary.plan?.price,
          limits: Object.fromEntries(
            Object.entries(summary.usage || {}).map(([k, v]) => [k, v?.limit])
          ),
          features: summary.features || {}
        }
      : null);

  const isRefreshing = fetchingSummary || fetchingPlans;

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-text-muted mb-1 font-mono">
            <span>SYSTEM</span>
            <span>/</span>
            <span className="text-emerald-400">SUBSCRIPTION & BILLING</span>
          </div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-text-primary flex items-center gap-2">
              <CreditCard className="w-5 h-5 text-emerald-400" />
              <span>Subscription & Billing</span>
            </h1>
          </div>
          <p className="text-xs text-text-muted mt-1">
            Monitor live quota usage across workspaces and compare available LINKORA subscription tiers.
          </p>
        </div>

        <button
          type="button"
          onClick={handleRefresh}
          disabled={isRefreshing}
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-[#15191E] border border-white/[0.08] text-text-secondary hover:text-text-primary hover:border-white/[0.15] text-xs font-medium transition-colors self-start sm:self-auto disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-emerald-400' : ''}`} />
          <span>Refresh Data</span>
        </button>
      </div>

      {/* Initial Subscription Loading / Error State */}
      {loadingSummary && !summary ? (
        <div className="bg-[#15191E] border border-white/[0.06] rounded-2xl p-10 flex flex-col items-center justify-center text-text-muted gap-2.5">
          <Loader2 className="w-7 h-7 animate-spin text-emerald-400" />
          <span className="text-xs">Loading subscription details & usage metrics...</span>
        </div>
      ) : summaryError && !summary ? (
        <div className="p-5 rounded-2xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-300 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <AlertCircle className="w-5 h-5 text-rose-400 flex-shrink-0" />
            <span>
              {summaryError.message || 'Failed to load your subscription overview.'}
            </span>
          </div>
          <button
            type="button"
            onClick={handleRefresh}
            className="px-3.5 py-1.5 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 font-semibold transition-colors self-start sm:self-auto"
          >
            Try Again
          </button>
        </div>
      ) : (
        <CurrentSubscriptionOverview
          summary={summary}
          plans={plans}
          onUpgradeClick={handleScrollToPlans}
        />
      )}

      {/* Usage Consumption Dashboard */}
      <UsageDashboard
        summary={summary}
        loading={loadingSummary}
        fetching={fetchingSummary}
        error={summaryError}
        onRetry={() => refetchSummary()}
      />

      {/* Plans API Error */}
      {plansError && plans.length === 0 ? (
        <div className="p-5 rounded-2xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-300 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <AlertCircle className="w-5 h-5 text-rose-400 flex-shrink-0" />
            <span>{plansError.message || 'Failed to load subscription plans.'}</span>
          </div>
          <button
            type="button"
            onClick={() => refetchPlans()}
            className="px-3.5 py-1.5 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 font-semibold transition-colors self-start sm:self-auto"
          >
            Retry Plans
          </button>
        </div>
      ) : (
        <>
          <PricingPlansSection
            plans={plans}
            currentPlanId={currentPlanId}
            billingCycle={billingCycle}
            onBillingCycleChange={setBillingCycle}
            onSelectPlan={(plan) => setSelectedPlan(plan)}
            loading={loadingPlans}
          />

          <PlanComparisonTable plans={plans} currentPlanId={currentPlanId} />
        </>
      )}

      {/* Upgrade / Plan Selection Modal */}
      <PlanSelectionModal
        isOpen={Boolean(selectedPlan)}
        onClose={() => setSelectedPlan(null)}
        selectedPlan={selectedPlan}
        currentPlan={currentPlanFull}
        billingCycle={billingCycle}
        onComingSoonAcknowledge={(msg) => addToast(msg, 'info')}
      />
    </div>
  );
};

export default SubscriptionPage;
