import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { PLANS } from '../../server/config/plans.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientRoot = path.resolve(__dirname, '..');

describe('LINKORA — Phase 4: Subscription UI, Pricing, Usage Meters & Upgrade Prompts', () => {
  let vite;
  let quotaErrors;
  let subscriptionServiceMod;
  let discountTokenServiceMod;
  let razorpayCheckoutMod;
  let AuthProviderComp;
  let OverviewComp;
  let UsageComp;
  let PricingComp;
  let ComparisonComp;
  let SelectionModalComp;
  let CancelModalComp;
  let BillingHistoryComp;
  let DiscountRedeemCardComp;
  let AdminDiscountPageComp;
  let UpgradePromptComp;
  let ToastProviderComp;
  let SubscriptionPageComp;

  const backendPlans = Object.values(PLANS);

  const sampleFreeSummary = {
    plan: {
      id: 'free',
      name: 'Free',
      price: PLANS.free.pricing
    },
    subscription: {
      status: 'active',
      billingCycle: 'monthly',
      currentPeriodStart: '2026-11-01T00:00:00.000Z',
      currentPeriodEnd: '2026-12-01T00:00:00.000Z',
      cancelAtPeriodEnd: false,
      gateway: 'none'
    },
    period: {
      start: '2026-11-01T00:00:00.000Z',
      end: '2026-12-01T00:00:00.000Z'
    },
    features: PLANS.free.features,
    usage: {
      websites: { used: 1, limit: 1, remaining: 0, percentage: 100 },
      campaigns: { used: 0, limit: 1, remaining: 1, percentage: 0 },
      savedProspects: { used: 30, limit: 25, remaining: 0, percentage: 100 }, // Over-limit safeguard
      seoAnalyses: { used: 2, limit: 5, remaining: 3, percentage: 40 },
      backlinkRows: { used: 120, limit: 500, remaining: 380, percentage: 24 },
      competitorAnalyses: { used: 0, limit: 2, remaining: 2, percentage: 0 },
      aiEmailGenerations: { used: 4, limit: 5, remaining: 1, percentage: 80 },
      bulkEmailRecipients: { used: 0, limit: null, remaining: null, percentage: 0 } // Unlimited/null JSON safeguard
    }
  };

  function wrapProviders(node, initialRoute = '/subscription') {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });
    return React.createElement(
      QueryClientProvider,
      { client: qc },
      React.createElement(
        ToastProviderComp,
        null,
        React.createElement(
          MemoryRouter,
          { initialEntries: [initialRoute] },
          node
        )
      )
    );
  }

  before(async () => {
    vite = await createServer({
      root: clientRoot,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent'
    });

    quotaErrors = await vite.ssrLoadModule('/src/utils/quotaErrors.js');
    subscriptionServiceMod = await vite.ssrLoadModule('/src/api/subscriptionService.js');
    discountTokenServiceMod = await vite.ssrLoadModule('/src/api/discountTokenService.js');
    razorpayCheckoutMod = await vite.ssrLoadModule('/src/utils/razorpayCheckout.js');
    ({ AuthProvider: AuthProviderComp } = await vite.ssrLoadModule('/src/context/AuthContext.jsx'));
    ({ CurrentSubscriptionOverview: OverviewComp } = await vite.ssrLoadModule(
      '/src/components/subscription/CurrentSubscriptionOverview.jsx'
    ));
    ({ UsageDashboard: UsageComp } = await vite.ssrLoadModule(
      '/src/components/subscription/UsageDashboard.jsx'
    ));
    ({ PricingPlansSection: PricingComp } = await vite.ssrLoadModule(
      '/src/components/subscription/PricingPlansSection.jsx'
    ));
    ({ PlanComparisonTable: ComparisonComp } = await vite.ssrLoadModule(
      '/src/components/subscription/PlanComparisonTable.jsx'
    ));
    ({ PlanSelectionModal: SelectionModalComp } = await vite.ssrLoadModule(
      '/src/components/subscription/PlanSelectionModal.jsx'
    ));
    ({ CancelSubscriptionModal: CancelModalComp } = await vite.ssrLoadModule(
      '/src/components/subscription/CancelSubscriptionModal.jsx'
    ));
    ({ BillingHistoryTable: BillingHistoryComp } = await vite.ssrLoadModule(
      '/src/components/subscription/BillingHistoryTable.jsx'
    ));
    ({ DiscountTokenRedemptionCard: DiscountRedeemCardComp } = await vite.ssrLoadModule(
      '/src/components/subscription/DiscountTokenRedemptionCard.jsx'
    ));
    ({ AdminDiscountTokensPage: AdminDiscountPageComp } = await vite.ssrLoadModule(
      '/src/pages/AdminDiscountTokensPage.jsx'
    ));
    ({ QuotaUpgradePrompt: UpgradePromptComp } = await vite.ssrLoadModule(
      '/src/components/subscription/QuotaUpgradePrompt.jsx'
    ));
    ({ ToastProvider: ToastProviderComp } = await vite.ssrLoadModule('/src/context/ToastContext.jsx'));
    ({ SubscriptionPage: SubscriptionPageComp } = await vite.ssrLoadModule(
      '/src/pages/SubscriptionPage.jsx'
    ));
  });

  after(async () => {
    await vite?.close();
  });

  it('1. formats INR pricing and calculates accurate annual savings from backend PLANS', () => {
    assert.equal(quotaErrors.formatInr(0), '₹0');
    assert.equal(quotaErrors.formatInr(499), '₹499');
    assert.equal(quotaErrors.formatInr(2499), '₹2,499');
    assert.equal(quotaErrors.formatInr(23988), '₹23,988');

    assert.equal(quotaErrors.calculateAnnualSavings(0, 0), null);
    const starterSavings = quotaErrors.calculateAnnualSavings(
      PLANS.starter.pricing.monthly,
      PLANS.starter.pricing.annual
    );
    assert.deepEqual(starterSavings, {
      fullYearPrice: 5988,
      savingsAmount: 1200,
      discountPercent: 20,
      equivalentMonthly: 399
    });
  });

  it('2. normalizes zero, unlimited (null/-1), and over-limit usage safely without breaking layout', () => {
    const zero = quotaErrors.normalizeUsageMetric({ used: 0, limit: 1, remaining: 1 });
    assert.equal(zero.percentage, 0);
    assert.equal(zero.barWidth, 0);
    assert.equal(zero.isOverLimit, false);

    const over = quotaErrors.normalizeUsageMetric({ used: 30, limit: 25, remaining: 0 });
    assert.equal(over.percentage, 120);
    assert.equal(over.barWidth, 100);
    assert.equal(over.isOverLimit, true);

    const unlimitedNull = quotaErrors.normalizeUsageMetric({ used: 5, limit: null, remaining: null });
    assert.equal(unlimitedNull.unlimited, true);
    assert.equal(unlimitedNull.barWidth, 0);
  });

  it('3. CurrentSubscriptionOverview displays plan, status, dates when present, and hides missing dates', () => {
    const htmlWithDates = renderToStaticMarkup(
      wrapProviders(
        React.createElement(OverviewComp, {
          summary: sampleFreeSummary,
          plans: backendPlans,
          onUpgradeClick: () => {}
        })
      )
    );
    assert.match(htmlWithDates, /Free Plan/);
    assert.match(htmlWithDates, /active/i);
    assert.match(htmlWithDates, /CSV Export/);
    assert.match(htmlWithDates, /Upgrade Plan/);
    assert.match(htmlWithDates, /Nov 2026|Dec 2026|2026/);

    const withoutDates = {
      ...sampleFreeSummary,
      subscription: { status: 'active' },
      period: {}
    };
    const htmlNoDates = renderToStaticMarkup(
      wrapProviders(
        React.createElement(OverviewComp, {
          summary: withoutDates,
          plans: backendPlans,
          onUpgradeClick: () => {}
        })
      )
    );
    assert.doesNotMatch(htmlNoDates, /Period Start:/);
    assert.doesNotMatch(htmlNoDates, /Period End:/);
  });

  it('4. UsageDashboard renders all 8 meters, handles zero/unlimited/over-limit, loading and error states', () => {
    const html = renderToStaticMarkup(
      wrapProviders(
        React.createElement(UsageComp, {
          summary: sampleFreeSummary,
          loading: false,
          fetching: false,
          error: null,
          onRetry: () => {}
        })
      )
    );

    for (const label of [
      'Websites',
      'Campaigns',
      'Saved Prospects',
      'SEO Analyses',
      'Backlink Rows',
      'Competitor Analyses',
      'AI Email Generations',
      'Bulk Email Recipients'
    ]) {
      assert.ok(html.includes(label), `Missing usage meter: ${label}`);
    }
    assert.ok(html.includes('Exceeds limit (+5)'));
    assert.ok(html.includes('Unlimited'));
    assert.ok(html.includes('0%'));

    const errHtml = renderToStaticMarkup(
      wrapProviders(
        React.createElement(UsageComp, {
          summary: null,
          loading: false,
          fetching: false,
          error: new Error('Usage API unavailable'),
          onRetry: () => {}
        })
      )
    );
    assert.ok(errHtml.includes('Usage API unavailable'));
    assert.ok(errHtml.includes('Retry'));
  });

  it('5. PricingPlansSection switches cleanly between Monthly and Annual INR prices and distinguishes current plan', () => {
    const monthlyHtml = renderToStaticMarkup(
      wrapProviders(
        React.createElement(PricingComp, {
          plans: backendPlans,
          currentPlanId: 'free',
          billingCycle: 'monthly',
          onBillingCycleChange: () => {},
          onSelectPlan: () => {}
        })
      )
    );
    assert.ok(monthlyHtml.includes('₹499'));
    assert.ok(monthlyHtml.includes('₹999'));
    assert.ok(monthlyHtml.includes('₹2,499'));
    assert.ok(monthlyHtml.includes('Current Plan'));
    assert.ok(monthlyHtml.includes('Select Starter'));

    const annualHtml = renderToStaticMarkup(
      wrapProviders(
        React.createElement(PricingComp, {
          plans: backendPlans,
          currentPlanId: 'starter',
          billingCycle: 'annual',
          onBillingCycleChange: () => {},
          onSelectPlan: () => {}
        })
      )
    );
    assert.ok(annualHtml.includes('₹4,788'));
    assert.ok(annualHtml.includes('₹9,588'));
    assert.ok(annualHtml.includes('₹23,988'));
    assert.ok(annualHtml.includes('Save 20%'));
    assert.ok(annualHtml.includes('₹399/mo billed annually'));
  });

  it('6. PlanComparisonTable renders every plan tier, price, limit, and feature flag', () => {
    const tableHtml = renderToStaticMarkup(
      wrapProviders(
        React.createElement(ComparisonComp, {
          plans: backendPlans,
          currentPlanId: 'growth'
        })
      )
    );
    for (const expected of [
      'Monthly price',
      'Annual price',
      'Websites',
      'SEO analyses/month',
      'Backlink rows/month',
      'Competitor analyses/month',
      'Campaigns',
      'Saved prospects',
      'AI email generations/month',
      'Bulk email recipients/month',
      'Analytics history',
      'CSV Export',
      'PDF Export',
      'Advanced Analytics',
      '365 days',
      '1,00,000'
    ]) {
      assert.ok(tableHtml.includes(expected), `Comparison table missing: ${expected}`);
    }
  });

  it('7. PlanSelectionModal renders Razorpay checkout summary cleanly without coming-soon placeholder', () => {
    const modalHtml = renderToStaticMarkup(
      wrapProviders(
        React.createElement(SelectionModalComp, {
          isOpen: true,
          onClose: () => {},
          selectedPlan: PLANS.growth,
          currentPlan: PLANS.free,
          billingCycle: 'annual',
          paymentGateway: { checkoutConfigured: true, testMode: true }
        })
      )
    );
    assert.ok(modalHtml.includes('Selected Plan: Growth'));
    assert.ok(modalHtml.includes('₹9,588'));
    assert.ok(!modalHtml.includes('Payment Integration Unavailable'));
    assert.ok(modalHtml.includes('Test Mode'));
    assert.ok(modalHtml.includes('Proceed to Checkout'));
    assert.ok(modalHtml.includes('CSV Export'));
    assert.ok(modalHtml.includes('Executive PDF Export'));
  });

  it('8. QuotaUpgradePrompt handles QUOTA_EXCEEDED, RESOURCE_LIMIT_EXCEEDED, and FEATURE_NOT_AVAILABLE', () => {
    const quotaHtml = renderToStaticMarkup(
      wrapProviders(
        React.createElement(UpgradePromptComp, {
          error: {
            code: 'QUOTA_EXCEEDED',
            metric: 'seoAnalyses',
            current: 5,
            limit: 5,
            resetDate: '2026-12-31T00:00:00.000Z',
            message: 'Monthly SEO analysis limit reached.'
          }
        })
      )
    );
    assert.ok(quotaHtml.includes('SEO Analyses Limit Reached'));
    assert.ok(quotaHtml.includes('5 / 5'));
    assert.ok(quotaHtml.includes('View Plans &amp; Upgrade'));

    const featureHtml = renderToStaticMarkup(
      wrapProviders(
        React.createElement(UpgradePromptComp, {
          error: {
            code: 'FEATURE_NOT_AVAILABLE',
            feature: 'exportPdf',
            message: 'Executive PDF export requires Growth plan.'
          }
        })
      )
    );
    assert.ok(featureHtml.includes('Executive PDF Export Not Included'));
    assert.ok(featureHtml.includes('View Plans &amp; Upgrade'));

    const unrelatedHtml = renderToStaticMarkup(
      wrapProviders(
        React.createElement(UpgradePromptComp, {
          error: new Error('Random network failure')
        })
      )
    );
    assert.equal(unrelatedHtml, '');
  });

  it('9. subscriptionService connects to /api/subscription and /api/subscription/plans with credentials and structured errors', async () => {
    const origFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      if (url.endsWith('/subscription')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: sampleFreeSummary })
        };
      }
      if (url.endsWith('/subscription/plans')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, plans: backendPlans })
        };
      }
      return {
        ok: false,
        status: 403,
        json: async () => ({ code: 'QUOTA_EXCEEDED', message: 'Quota exceeded' })
      };
    };

    try {
      const summary = await subscriptionServiceMod.subscriptionService.getSubscription();
      const plans = await subscriptionServiceMod.subscriptionService.getPlans();
      assert.equal(summary.plan.id, 'free');
      assert.equal(plans.length, 4);
      assert.equal(calls[0].init.credentials, 'include');
      assert.ok(calls[0].url.includes('/api/subscription'));
      assert.ok(calls[1].url.includes('/api/subscription/plans'));
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('10. SubscriptionPage renders hydrated overview, usage meters, pricing tiers, comparison table, and billing history cleanly', () => {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });
    qc.setQueryData(['subscription', 'summary'], sampleFreeSummary);
    qc.setQueryData(['subscription', 'plans'], backendPlans);
    qc.setQueryData(['subscription', 'billing-history'], [
      {
        id: 'tx_1',
        internalPlan: 'growth',
        planName: 'Growth',
        billingCycle: 'monthly',
        amountInr: 999,
        currency: 'INR',
        status: 'captured',
        verified: true,
        razorpayPaymentId: 'pay_test_101',
        razorpaySubscriptionId: 'sub_test_101',
        paidAt: '2026-12-01T00:00:00.000Z',
        createdAt: '2026-12-01T00:00:00.000Z'
      }
    ]);

    const pageHtml = renderToStaticMarkup(
      React.createElement(
        QueryClientProvider,
        { client: qc },
        React.createElement(
          ToastProviderComp,
          null,
          React.createElement(
            AuthProviderComp,
            null,
            React.createElement(
              MemoryRouter,
              { initialEntries: ['/subscription'] },
              React.createElement(SubscriptionPageComp)
            )
          )
        )
      )
    );
    assert.ok(pageHtml.includes('Subscription &amp; Billing'));
    assert.ok(pageHtml.includes('Free Plan'));
    assert.ok(pageHtml.includes('Usage &amp; Quota Consumption'));
    assert.ok(pageHtml.includes('Available Plans &amp; Pricing'));
    assert.ok(pageHtml.includes('Plan Comparison'));
    assert.ok(pageHtml.includes('Billing &amp; Payment History'));
    assert.ok(pageHtml.includes('pay_test_101'));
    assert.ok(pageHtml.includes('₹499'));
    assert.ok(pageHtml.includes('₹2,499'));
  });

  it('11. Overview, CancelModal, and BillingHistoryTable handle halted, period-end cancellation, and pending confirmation states', () => {
    const haltedSummary = {
      ...sampleFreeSummary,
      plan: { id: 'free', name: 'Free', price: PLANS.free.pricing },
      subscription: {
        subscribedPlan: 'growth',
        status: 'halted',
        billingCycle: 'monthly',
        gateway: 'razorpay',
        gatewaySubscriptionId: 'sub_halted_1',
        billingWarning: 'Subscription halted due to repeated payment failures.',
        pendingCheckout: {
          plan: 'growth',
          billingCycle: 'monthly',
          razorpaySubscriptionId: 'sub_pend_1',
          status: 'authenticated'
        }
      }
    };
    const haltedHtml = renderToStaticMarkup(
      wrapProviders(
        React.createElement(OverviewComp, {
          summary: haltedSummary,
          plans: backendPlans,
          onUpgradeClick: () => {},
          onCancelClick: () => {},
          onReconcileClick: () => {}
        })
      )
    );
    assert.ok(haltedHtml.includes('Subscription halted due to repeated payment failures.'));
    assert.ok(haltedHtml.includes('Pending Razorpay Confirmation'));
    assert.ok(haltedHtml.includes('Check Status'));
    assert.ok(haltedHtml.includes('Cancel Subscription'));

    const cancelHtml = renderToStaticMarkup(
      wrapProviders(
        React.createElement(CancelModalComp, {
          isOpen: true,
          onClose: () => {},
          subscriptionSummary: {
            plan: { id: 'growth', name: 'Growth' },
            subscription: { currentPeriodEnd: '2026-12-31T00:00:00.000Z', cancelAtPeriodEnd: false }
          },
          onConfirmCancel: () => {}
        })
      )
    );
    assert.ok(cancelHtml.includes('Cancel Growth Subscription'));
    assert.ok(cancelHtml.includes('Cancel at End of Billing Period'));
    assert.ok(cancelHtml.includes('Cancel Immediately'));

    const emptyHistoryHtml = renderToStaticMarkup(
      wrapProviders(
        React.createElement(BillingHistoryComp, {
          transactions: [],
          loading: false
        })
      )
    );
    assert.ok(emptyHistoryHtml.includes('No subscription payments or complimentary token activations recorded yet.'));
  });

  it('12. Razorpay checkout helper & subscriptionService handle dismissal, failure, pending confirmation, and no premature plan activation', async () => {
    const origFetch = globalThis.fetch;
    try {
      // Simulate user dismissing Razorpay modal
      razorpayCheckoutMod.setRazorpayCheckoutOpener(async () => ({ status: 'dismissed' }));
      const dismissedOutcome = await razorpayCheckoutMod.openRazorpaySubscriptionCheckout({
        keyId: 'rzp_test_123',
        subscriptionId: 'sub_123',
        planName: 'Growth',
        billingCycle: 'monthly'
      });
      assert.equal(dismissedOutcome.status, 'dismissed');

      // Simulate Razorpay payment failure inside modal
      razorpayCheckoutMod.setRazorpayCheckoutOpener(async () => ({
        status: 'failed',
        error: { code: 'BAD_REQUEST_ERROR', description: 'Card declined by issuer' }
      }));
      const failedOutcome = await razorpayCheckoutMod.openRazorpaySubscriptionCheckout({
        keyId: 'rzp_test_123',
        subscriptionId: 'sub_123',
        planName: 'Growth',
        billingCycle: 'monthly'
      });
      assert.equal(failedOutcome.status, 'failed');
      assert.equal(failedOutcome.error.description, 'Card declined by issuer');

      // Simulate authorized payment whose backend verification reports state='pending' (delayed webhook)
      let currentPlanSnapshot = 'free';
      globalThis.fetch = async (url, init) => {
        if (url.endsWith('/subscription/checkout')) {
          return {
            ok: true,
            status: 201,
            json: async () => ({
              success: true,
              data: { subscriptionId: 'sub_pend_1', keyId: 'rzp_test_123', status: 'created' }
            })
          };
        }
        if (url.endsWith('/subscription/verify')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: {
                verified: true,
                activated: false,
                state: 'pending',
                subscriptionSummary: { plan: { id: currentPlanSnapshot } }
              }
            })
          };
        }
        return { ok: false, status: 400, json: async () => ({ message: 'Unexpected call' }) };
      };

      const checkout = await subscriptionServiceMod.subscriptionService.createCheckout({
        planId: 'growth',
        billingCycle: 'monthly'
      });
      assert.equal(checkout.subscriptionId, 'sub_pend_1');

      const verifyRes = await subscriptionServiceMod.subscriptionService.verifyPayment({
        razorpay_payment_id: 'pay_pend_1',
        razorpay_subscription_id: 'sub_pend_1',
        razorpay_signature: 'sig_valid'
      });
      assert.equal(verifyRes.verified, true);
      assert.equal(verifyRes.activated, false);
      assert.equal(verifyRes.state, 'pending');
      assert.equal(verifyRes.subscriptionSummary.plan.id, 'free');
    } finally {
      razorpayCheckoutMod.setRazorpayCheckoutOpener(null);
      globalThis.fetch = origFetch;
    }
  });

  it('13. Complimentary token overview, ₹0 billing ledger, redemption card, and admin dashboard render accurately', () => {
    const permSummary = {
      ...sampleFreeSummary,
      plan: { id: 'growth', name: 'Growth', price: PLANS.growth.pricing },
      subscription: {
        subscribedPlan: 'growth',
        status: 'active',
        billingCycle: 'monthly',
        subscriptionSource: 'complimentary_token',
        gateway: 'complimentary_token',
        currentPeriodStart: '2026-12-01T00:00:00.000Z',
        currentPeriodEnd: null,
        complimentary: {
          active: true,
          tokenCode: 'VIP_GROWTH_PERM',
          discountPercentage: 100,
          durationType: 'permanent',
          durationDays: null,
          accessStartsAt: '2026-12-01T00:00:00.000Z',
          accessEndsAt: null
        }
      }
    };

    const overviewHtml = renderToStaticMarkup(
      wrapProviders(
        React.createElement(OverviewComp, {
          summary: permSummary,
          plans: backendPlans,
          onUpgradeClick: () => {},
          onCancelClick: () => {}
        })
      )
    );
    assert.ok(overviewHtml.includes('Source: Complimentary Token'));
    assert.ok(overviewHtml.includes('VIP_GROWTH_PERM'));
    assert.ok(overviewHtml.includes('Permanent (No Auto-Expiry)'));
    assert.ok(overviewHtml.includes('₹0'));
    assert.ok(!overviewHtml.includes('Cancel Subscription'));

    const ledgerHtml = renderToStaticMarkup(
      wrapProviders(
        React.createElement(BillingHistoryComp, {
          transactions: [
            {
              id: 'tx_comp_1',
              internalPlan: 'growth',
              planName: 'Growth',
              billingCycle: 'monthly',
              subscriptionSource: 'complimentary_token',
              paymentMethod: 'complimentary',
              amountInr: 0,
              originalAmountInr: 999,
              discountPercentage: 100,
              discountTokenCode: 'VIP_GROWTH_PERM',
              durationType: 'permanent',
              status: 'complimentary_activated',
              paidAt: '2026-12-01T00:00:00.000Z',
              createdAt: '2026-12-01T00:00:00.000Z'
            }
          ]
        })
      )
    );
    assert.ok(ledgerHtml.includes('Complimentary Activation'));
    assert.ok(ledgerHtml.includes('Token: VIP_GROWTH_PERM'));
    assert.ok(ledgerHtml.includes('₹0'));
    assert.ok(ledgerHtml.includes('100% off'));

    const redeemCardHtml = renderToStaticMarkup(
      wrapProviders(
        React.createElement(DiscountRedeemCardComp, {
          plans: backendPlans
        })
      )
    );
    assert.ok(redeemCardHtml.includes('Have a discount token?'));
    assert.ok(redeemCardHtml.includes('Apply'));

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(
      ['admin', 'discount-tokens', { page: 1, search: '', statusFilter: '', planFilter: '' }],
      {
        tokens: [
          {
            _id: 'tok_admin_1',
            token: 'ADMIN_QA_90',
            name: 'QA Cohort',
            discountPercentage: 100,
            applicablePlans: ['growth'],
            audience: 'all_users',
            durationType: 'fixed',
            durationDays: 90,
            redeemedCount: 1,
            maxRedemptions: 10,
            status: 'active',
            createdAt: '2026-12-01T00:00:00.000Z'
          }
        ],
        pagination: { page: 1, totalPages: 1, total: 1 }
      }
    );
    const adminHtml = renderToStaticMarkup(
      React.createElement(
        QueryClientProvider,
        { client: qc },
        React.createElement(
          ToastProviderComp,
          null,
          React.createElement(
            MemoryRouter,
            { initialEntries: ['/admin/discount-tokens'] },
            React.createElement(AdminDiscountPageComp)
          )
        )
      )
    );
    assert.ok(adminHtml.includes('Discount Token Management'));
    assert.ok(adminHtml.includes('ADMIN_QA_90'));
    assert.ok(adminHtml.includes('Generate Token'));
  });

  it('14. discountTokenService validates and redeems complimentary tokens cleanly via backend endpoints', async () => {
    const origFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      if (url.endsWith('/discount-tokens/validate')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { valid: true, token: 'PROMO_100', discountPercentage: 100, payableAmountInr: 0 }
          })
        };
      }
      if (url.endsWith('/discount-tokens/redeem')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { redeemed: true, plan: 'growth', payableAmountInr: 0 }
          })
        };
      }
      return { ok: false, status: 400, json: async () => ({ message: 'Unexpected URL' }) };
    };

    try {
      const valRes = await discountTokenServiceMod.discountTokenService.validateToken({
        token: 'PROMO_100',
        plan: 'growth'
      });
      assert.equal(valRes.valid, true);
      assert.equal(valRes.payableAmountInr, 0);

      const redRes = await discountTokenServiceMod.discountTokenService.redeemToken({
        token: 'PROMO_100',
        plan: 'growth'
      });
      assert.equal(redRes.redeemed, true);
      assert.equal(redRes.plan, 'growth');
      assert.equal(calls.length, 2);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('15. renders partial discount previews, Razorpay checkout breakdown, and discounted vs renewal ledger entries', async () => {
    assert.equal(quotaErrors.formatInr(499.5), '₹499.50');
    assert.equal(quotaErrors.formatInr(999), '₹999');

    const growthPlan = backendPlans.find((p) => p.id === 'growth');
    const partialModalHtml = renderToStaticMarkup(
      wrapProviders(
        React.createElement(SelectionModalComp, {
          isOpen: true,
          onClose: () => {},
          selectedPlan: growthPlan,
          currentPlan: backendPlans[0],
          billingCycle: 'monthly',
          initialAppliedToken: {
            valid: true,
            token: 'HALF_OFF_50',
            discountPercentage: 50,
            requiresPayment: true,
            isFullDiscount: false,
            selectedPlan: 'growth',
            billingCycle: 'monthly',
            originalPriceInr: 999,
            discountAmountInr: 499.5,
            payableAmountInr: 499.5,
            recurringAmountInr: 999
          }
        })
      )
    );
    assert.ok(partialModalHtml.includes('₹499.50'));
    assert.ok(partialModalHtml.includes('₹999'));
    assert.ok(partialModalHtml.includes('50% Off 1st Period'));
    assert.ok(partialModalHtml.includes('Pay ₹499.50 via Razorpay'));
    assert.ok(!partialModalHtml.includes('Razorpay Skipped'));

    const ledgerHtml = renderToStaticMarkup(
      wrapProviders(
        React.createElement(BillingHistoryComp, {
          transactions: [
            {
              id: 'tx_renewal_full',
              internalPlan: 'growth',
              planName: 'Growth',
              billingCycle: 'monthly',
              subscriptionSource: 'razorpay',
              paymentMethod: 'razorpay',
              amountInr: 999,
              discountPercentage: 0,
              status: 'captured',
              razorpayPaymentId: 'pay_renewal_1',
              paidAt: '2026-12-31T00:00:00.000Z',
              createdAt: '2026-12-31T00:00:00.000Z'
            },
            {
              id: 'tx_partial_first',
              internalPlan: 'growth',
              planName: 'Growth',
              billingCycle: 'monthly',
              subscriptionSource: 'razorpay',
              paymentMethod: 'razorpay',
              amountInr: 499.5,
              originalAmountInr: 999,
              discountAmountInr: 499.5,
              discountPercentage: 50,
              discountTokenCode: 'HALF_OFF_50',
              status: 'captured',
              razorpayPaymentId: 'pay_partial_1',
              paidAt: '2026-12-01T00:00:00.000Z',
              createdAt: '2026-12-01T00:00:00.000Z'
            }
          ]
        })
      )
    );
    assert.ok(ledgerHtml.includes('₹499.50'));
    assert.ok(ledgerHtml.includes('50% off 1st period'));
    assert.ok(ledgerHtml.includes('Token: HALF_OFF_50'));
    assert.ok(ledgerHtml.includes('pay_renewal_1'));
    assert.ok(ledgerHtml.includes('₹999'));

    const origFetch = globalThis.fetch;
    const apiCalls = [];
    globalThis.fetch = async (url, init) => {
      apiCalls.push({ url, body: init?.body ? JSON.parse(init.body) : null });
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: { released: true, subscriptionId: 'sub_1' } })
      };
    };

    try {
      await discountTokenServiceMod.discountTokenService.validateToken({
        token: 'HALF_OFF_50',
        plan: 'growth',
        billingCycle: 'annual'
      });
      await subscriptionServiceMod.subscriptionService.createCheckout({
        planId: 'growth',
        billingCycle: 'annual',
        token: 'HALF_OFF_50'
      });
      await subscriptionServiceMod.subscriptionService.releaseCheckout('checkout_dismissed');

      assert.equal(apiCalls.length, 3);
      assert.equal(apiCalls[0].body.billingCycle, 'annual');
      assert.equal(apiCalls[1].body.token, 'HALF_OFF_50');
      assert.equal(apiCalls[2].body.reason, 'checkout_dismissed');
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
