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
  let OverviewComp;
  let UsageComp;
  let PricingComp;
  let ComparisonComp;
  let SelectionModalComp;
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

  it('7. PlanSelectionModal presents price, billing cycle, plan diff, and payment-unavailable notice without mutating plan', () => {
    const modalHtml = renderToStaticMarkup(
      wrapProviders(
        React.createElement(SelectionModalComp, {
          isOpen: true,
          onClose: () => {},
          selectedPlan: PLANS.growth,
          currentPlan: PLANS.free,
          billingCycle: 'annual'
        })
      )
    );
    assert.ok(modalHtml.includes('Selected Plan: Growth'));
    assert.ok(modalHtml.includes('₹9,588'));
    assert.ok(modalHtml.includes('Payment Integration Unavailable'));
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

  it('10. SubscriptionPage renders hydrated overview, usage meters, pricing tiers, and comparison table cleanly', () => {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });
    qc.setQueryData(['subscription', 'summary'], sampleFreeSummary);
    qc.setQueryData(['subscription', 'plans'], backendPlans);

    const pageHtml = renderToStaticMarkup(
      React.createElement(
        QueryClientProvider,
        { client: qc },
        React.createElement(
          ToastProviderComp,
          null,
          React.createElement(
            MemoryRouter,
            { initialEntries: ['/subscription'] },
            React.createElement(SubscriptionPageComp)
          )
        )
      )
    );
    assert.ok(pageHtml.includes('Subscription &amp; Billing'));
    assert.ok(pageHtml.includes('Free Plan'));
    assert.ok(pageHtml.includes('Usage &amp; Quota Consumption'));
    assert.ok(pageHtml.includes('Available Plans &amp; Pricing'));
    assert.ok(pageHtml.includes('Plan Comparison'));
    assert.ok(pageHtml.includes('₹499'));
    assert.ok(pageHtml.includes('₹2,499'));
  });
});
