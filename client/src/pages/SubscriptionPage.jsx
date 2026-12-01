import React, { useState, useEffect, useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CreditCard, RefreshCw, AlertCircle, Loader2, Ticket } from 'lucide-react';
import { subscriptionService } from '../api/subscriptionService';
import { discountTokenService } from '../api/discountTokenService';
import { useToast } from '../context/ToastContext';
import { useAuth } from '../context/AuthContext';
import { invalidateSubscriptionUsage, formatDateSafe } from '../utils/quotaErrors';
import { CurrentSubscriptionOverview } from '../components/subscription/CurrentSubscriptionOverview';
import { UsageDashboard } from '../components/subscription/UsageDashboard';
import { PricingPlansSection } from '../components/subscription/PricingPlansSection';
import { PlanComparisonTable } from '../components/subscription/PlanComparisonTable';
import { DiscountTokenRedemptionCard } from '../components/subscription/DiscountTokenRedemptionCard';
import { PlanSelectionModal } from '../components/subscription/PlanSelectionModal';
import { CancelSubscriptionModal } from '../components/subscription/CancelSubscriptionModal';
import { BillingHistoryTable } from '../components/subscription/BillingHistoryTable';

const REDEMPTION_BADGE = {
  active: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
  expired: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  revoked: 'bg-rose-500/15 text-rose-400 border-rose-500/30'
};

export const SubscriptionPage = () => {
  const { addToast } = useToast();
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const [billingCycle, setBillingCycle] = useState('monthly');
  const [cycleInitialized, setCycleInitialized] = useState(false);
  const [selectedPlan, setSelectedPlan] = useState(null);
  const [modalInitialToken, setModalInitialToken] = useState(null);
  const [cancelModalOpen, setCancelModalOpen] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const [cancelError, setCancelError] = useState(null);
  const [reconciling, setReconciling] = useState(false);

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

  const {
    data: billingHistory = [],
    isLoading: loadingHistory,
    isFetching: fetchingHistory,
    error: historyError,
    refetch: refetchHistory
  } = useQuery({
    queryKey: ['subscription', 'billing-history'],
    queryFn: () => subscriptionService.getBillingHistory(),
    staleTime: 1000 * 60
  });

  const {
    data: myRedemptions = [],
    refetch: refetchRedemptions
  } = useQuery({
    queryKey: ['discount-tokens', 'my-redemptions'],
    queryFn: () => discountTokenService.getMyRedemptions(),
    staleTime: 1000 * 60
  });

  useEffect(() => {
    if (!cycleInitialized && summary?.subscription?.billingCycle) {
      if (summary.subscription.billingCycle === 'annual') {
        setBillingCycle('annual');
      }
      setCycleInitialized(true);
    }
  }, [summary, cycleInitialized]);

  const syncAllSubscriptionData = useCallback(async () => {
    invalidateSubscriptionUsage(queryClient);
    queryClient.invalidateQueries({ queryKey: ['discount-tokens', 'my-redemptions'] });
    await Promise.all([refetchSummary(), refetchHistory(), refetchRedemptions()]);
  }, [queryClient, refetchSummary, refetchHistory, refetchRedemptions]);

  const handleRefresh = () => {
    refetchSummary();
    refetchPlans();
    refetchHistory();
    refetchRedemptions();
  };

  const handleReconcilePending = async () => {
    setReconciling(true);
    try {
      const res = await subscriptionService.reconcileSubscription();
      await syncAllSubscriptionData();
      if (res.activated) {
        addToast('Subscription payment confirmed and plan activated!', 'success');
      } else {
        addToast(
          'Checked with Razorpay — payment confirmation is still pending.',
          'info'
        );
      }
    } catch (err) {
      addToast(err.message || 'Unable to sync Razorpay subscription status.', 'error');
    } finally {
      setReconciling(false);
    }
  };

  const handleConfirmCancel = async ({ cancelAtPeriodEnd, reason }) => {
    setIsCancelling(true);
    setCancelError(null);
    try {
      const res = await subscriptionService.cancelSubscription({ cancelAtPeriodEnd, reason });
      await syncAllSubscriptionData();
      setCancelModalOpen(false);
      addToast(res.message || 'Subscription cancellation updated.', 'success');
    } catch (err) {
      setCancelError(err);
    } finally {
      setIsCancelling(false);
    }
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

  const isRefreshing = fetchingSummary || fetchingPlans || fetchingHistory;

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
            Monitor live quota usage across workspaces, manage Razorpay billing, and redeem discount tokens.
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
          onCancelClick={() => {
            setCancelError(null);
            setCancelModalOpen(true);
          }}
          onReconcileClick={handleReconcilePending}
          reconciling={reconciling}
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

      {/* Discount Token Redemption Card */}
      <DiscountTokenRedemptionCard
        plans={plans}
        billingCycle={billingCycle}
        onRedemptionSuccess={async (res) => {
          await syncAllSubscriptionData();
          addToast(
            `${res.planName || 'Plan'} activated with 100% complimentary access!`,
            'success'
          );
        }}
        onProceedToCheckout={({ planKey, billingCycle: chosenCycle, appliedToken }) => {
          const matchedPlan = plans.find((p) => p.id === planKey);
          if (!matchedPlan) {
            addToast('Unable to locate the selected plan details.', 'error');
            return;
          }
          if (chosenCycle === 'annual' || chosenCycle === 'monthly') {
            setBillingCycle(chosenCycle);
          }
          setModalInitialToken(appliedToken || null);
          setSelectedPlan(matchedPlan);
        }}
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
            onSelectPlan={(plan) => {
              setModalInitialToken(null);
              setSelectedPlan(plan);
            }}
            loading={loadingPlans}
          />

          <PlanComparisonTable plans={plans} currentPlanId={currentPlanId} />
        </>
      )}

      {/* Billing & Payment History Table */}
      <BillingHistoryTable
        transactions={billingHistory}
        loading={loadingHistory}
        fetching={fetchingHistory}
        error={historyError}
        onRefresh={() => refetchHistory()}
      />

      {/* Discount Token Redemption History */}
      {myRedemptions.length > 0 && (
        <section
          aria-label="Discount Token Redemptions"
          className="bg-[#15191E] border border-white/[0.07] rounded-2xl p-5 sm:p-6 shadow-card space-y-4"
        >
          <div className="flex items-center gap-2 border-b border-white/[0.06] pb-3">
            <Ticket className="w-4 h-4 text-emerald-400" />
            <h3 className="text-base font-bold text-text-primary">
              Discount Token Redemptions
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-white/[0.07] text-[11px] uppercase tracking-wider text-text-muted">
                  <th className="py-2 pr-4 font-semibold">Token</th>
                  <th className="py-2 px-3 font-semibold">Plan</th>
                  <th className="py-2 px-3 font-semibold">Scope / Duration</th>
                  <th className="py-2 px-3 font-semibold">Start</th>
                  <th className="py-2 px-3 font-semibold">End</th>
                  <th className="py-2 pl-3 font-semibold">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {myRedemptions.map((r) => (
                  <tr key={r.id}>
                    <td className="py-2.5 pr-4 font-mono text-emerald-300">{r.tokenCode}</td>
                    <td className="py-2.5 px-3 font-medium text-text-primary">
                      {r.planName || r.plan} ({r.discountPercentage}%)
                    </td>
                    <td className="py-2.5 px-3 font-mono text-text-secondary capitalize">
                      {r.discountPercentage < 100
                        ? `${r.billingCycle || 'first'} period (1st cycle)`
                        : r.durationType === 'permanent'
                          ? 'Permanent'
                          : `${r.durationDays} days`}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-text-secondary">
                      {formatDateSafe(r.accessStartsAt) || '—'}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-text-secondary">
                      {r.discountPercentage === 100 && r.durationType === 'permanent'
                        ? 'No Expiry'
                        : formatDateSafe(r.accessEndsAt) || '—'}
                    </td>
                    <td className="py-2.5 pl-3">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border capitalize ${
                          REDEMPTION_BADGE[r.status] || REDEMPTION_BADGE.expired
                        }`}
                      >
                        {r.status}
                      </span>
                      {r.revocationReason && (
                        <div className="text-[11px] text-rose-400 mt-0.5">
                          {r.revocationReason}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Upgrade / Plan Selection & Razorpay / Token Checkout Modal */}
      <PlanSelectionModal
        isOpen={Boolean(selectedPlan)}
        onClose={() => {
          setSelectedPlan(null);
          setModalInitialToken(null);
        }}
        selectedPlan={selectedPlan}
        currentPlan={currentPlanFull}
        billingCycle={billingCycle}
        user={user}
        paymentGateway={summary?.paymentGateway}
        initialAppliedToken={modalInitialToken}
        onSubscriptionUpdated={syncAllSubscriptionData}
        onCancelCurrentPaidClick={() => {
          setCancelError(null);
          setCancelModalOpen(true);
        }}
      />

      {/* Cancellation Confirmation Modal */}
      <CancelSubscriptionModal
        isOpen={cancelModalOpen}
        onClose={() => {
          if (!isCancelling) {
            setCancelModalOpen(false);
          }
        }}
        subscriptionSummary={summary}
        onConfirmCancel={handleConfirmCancel}
        isCancelling={isCancelling}
        error={cancelError}
      />
    </div>
  );
};

export default SubscriptionPage;
