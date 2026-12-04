/**
 * LINKORA Subscription Plans & Quota Configuration
 * Single authoritative source of truth for subscription plans, pricing, limits, and feature flags.
 */

export const PLAN_KEYS = Object.freeze({
  FREE: 'free',
  STARTER: 'starter',
  GROWTH: 'growth',
  AGENCY: 'agency'
});

export const BILLING_CYCLES = Object.freeze({
  MONTHLY: 'monthly',
  ANNUAL: 'annual'
});

export const SUBSCRIPTION_STATUSES = Object.freeze({
  ACTIVE: 'active',
  PENDING: 'pending',
  PAST_DUE: 'past_due',
  HALTED: 'halted',
  PAUSED: 'paused',
  CANCELLED: 'cancelled',
  EXPIRED: 'expired'
});

export const GATEWAYS = Object.freeze({
  NONE: 'none',
  RAZORPAY: 'razorpay',
  STRIPE: 'stripe',
  COMPLIMENTARY_TOKEN: 'complimentary_token'
});

export const SUBSCRIPTION_SOURCES = Object.freeze({
  FREE: 'free',
  RAZORPAY: 'razorpay',
  COMPLIMENTARY_TOKEN: 'complimentary_token'
});

/**
 * Consumable metrics that reset every monthly billing cycle.
 */
export const CONSUMABLE_METRICS = Object.freeze([
  'seoAnalyses',
  'backlinkRows',
  'competitorAnalyses',
  'aiEmailGenerations',
  'bulkEmailRecipients'
]);

/**
 * Cumulative resource metrics representing total active items stored in database.
 */
export const CUMULATIVE_METRICS = Object.freeze([
  'websites',
  'campaigns',
  'savedProspects'
]);

/**
 * All valid tracking metrics.
 */
export const ALL_METRICS = Object.freeze([
  ...CONSUMABLE_METRICS,
  ...CUMULATIVE_METRICS
]);

export const APPROVED_MONTHLY_IMAGE_CREDITS = Object.freeze({
  [PLAN_KEYS.FREE]: 2,
  [PLAN_KEYS.STARTER]: 5,
  [PLAN_KEYS.GROWTH]: 15,
  [PLAN_KEYS.AGENCY]: 40
});

/**
 * Central definition of all subscription tiers.
 */
export const PLANS = Object.freeze({
  [PLAN_KEYS.FREE]: Object.freeze({
    id: PLAN_KEYS.FREE,
    name: 'Free',
    description: 'Basic access for individuals testing LINKORA SEO & link management.',
    includedMonthlyImageCredits: APPROVED_MONTHLY_IMAGE_CREDITS[PLAN_KEYS.FREE],
    pricing: Object.freeze({
      currency: 'INR',
      monthly: 0,
      annual: 0
    }),
    limits: Object.freeze({
      websites: 1,
      seoAnalyses: 5,
      backlinkRows: 500,
      competitorAnalyses: 2,
      campaigns: 1,
      savedProspects: 25,
      aiEmailGenerations: 5,
      bulkEmailRecipients: 10
    }),
    features: Object.freeze({
      historicalAnalyticsDays: 7,
      exportCsv: false,
      exportPdf: false,
      advancedAnalytics: false,
      emailSupport: 'none'
    })
  }),

  [PLAN_KEYS.STARTER]: Object.freeze({
    id: PLAN_KEYS.STARTER,
    name: 'Starter',
    description: 'Essential tools for growing websites and solo link builders.',
    includedMonthlyImageCredits: APPROVED_MONTHLY_IMAGE_CREDITS[PLAN_KEYS.STARTER],
    pricing: Object.freeze({
      currency: 'INR',
      monthly: 499,
      annual: 4788 // ₹399/mo equivalent
    }),
    limits: Object.freeze({
      websites: 3,
      seoAnalyses: 20,
      backlinkRows: 5000,
      competitorAnalyses: 10,
      campaigns: 3,
      savedProspects: 250,
      aiEmailGenerations: 50,
      bulkEmailRecipients: 100
    }),
    features: Object.freeze({
      historicalAnalyticsDays: 30,
      exportCsv: true,
      exportPdf: false,
      advancedAnalytics: false,
      emailSupport: 'standard'
    })
  }),

  [PLAN_KEYS.GROWTH]: Object.freeze({
    id: PLAN_KEYS.GROWTH,
    name: 'Growth',
    description: 'Advanced automation and higher capacity for scaling businesses.',
    includedMonthlyImageCredits: APPROVED_MONTHLY_IMAGE_CREDITS[PLAN_KEYS.GROWTH],
    pricing: Object.freeze({
      currency: 'INR',
      monthly: 999,
      annual: 9588 // ₹799/mo equivalent
    }),
    limits: Object.freeze({
      websites: 10,
      seoAnalyses: 60,
      backlinkRows: 20000,
      competitorAnalyses: 30,
      campaigns: 10,
      savedProspects: 1000,
      aiEmailGenerations: 200,
      bulkEmailRecipients: 500
    }),
    features: Object.freeze({
      historicalAnalyticsDays: 90,
      exportCsv: true,
      exportPdf: true,
      advancedAnalytics: true,
      emailSupport: 'priority'
    })
  }),

  [PLAN_KEYS.AGENCY]: Object.freeze({
    id: PLAN_KEYS.AGENCY,
    name: 'Agency',
    description: 'High-volume power limits for agencies and link management teams.',
    includedMonthlyImageCredits: APPROVED_MONTHLY_IMAGE_CREDITS[PLAN_KEYS.AGENCY],
    pricing: Object.freeze({
      currency: 'INR',
      monthly: 2499,
      annual: 23988 // ₹1999/mo equivalent
    }),
    limits: Object.freeze({
      websites: 30,
      seoAnalyses: 200,
      backlinkRows: 100000,
      competitorAnalyses: 100,
      campaigns: 30,
      savedProspects: 5000,
      aiEmailGenerations: 1000,
      bulkEmailRecipients: 2000
    }),
    features: Object.freeze({
      historicalAnalyticsDays: 365,
      exportCsv: true,
      exportPdf: true,
      advancedAnalytics: true,
      emailSupport: 'priority'
    })
  })
});

/**
 * Validate if a plan key exists.
 */
export function isValidPlan(planKey) {
  if (!planKey || typeof planKey !== 'string') return false;
  return Object.prototype.hasOwnProperty.call(PLANS, planKey.toLowerCase());
}

/**
 * Retrieve plan configuration safely. Defaults to Free if invalid.
 */
export function getPlan(planKey, fallbackToFree = true) {
  if (isValidPlan(planKey)) {
    return PLANS[planKey.toLowerCase()];
  }
  return fallbackToFree ? PLANS[PLAN_KEYS.FREE] : null;
}

/**
 * Validate if a metric name is recognized as consumable.
 */
export function isConsumableMetric(metric) {
  return typeof metric === 'string' && CONSUMABLE_METRICS.includes(metric);
}

/**
 * Validate if a metric name is recognized as cumulative.
 */
export function isCumulativeMetric(metric) {
  return typeof metric === 'string' && CUMULATIVE_METRICS.includes(metric);
}

/**
 * Validate if a metric name is recognized across any tier.
 */
export function isMetricAllowed(metric) {
  return isConsumableMetric(metric) || isCumulativeMetric(metric);
}

/**
 * Get limit for a given plan and metric.
 */
export function getPlanLimit(planKey, metric) {
  const plan = getPlan(planKey);
  if (!plan || !plan.limits) return 0;
  return Object.prototype.hasOwnProperty.call(plan.limits, metric) ? plan.limits[metric] : 0;
}

/**
 * Check if a limit represents an unlimited quantity.
 */
export function isUnlimited(limit) {
  return limit === -1 || limit === Infinity || limit === null;
}

/**
 * Get feature flag value for a given plan.
 */
export function getPlanFeature(planKey, featureKey) {
  const plan = getPlan(planKey);
  if (!plan || !plan.features) return null;
  return Object.prototype.hasOwnProperty.call(plan.features, featureKey) ? plan.features[featureKey] : null;
}

/**
 * Derive authoritative billing amount in INR and paise (smallest INR currency unit)
 * exclusively from backend PLANS configuration. Never trust client-supplied prices.
 */
export function getPlanPricePaise(planKey, billingCycle) {
  if (!isValidPlan(planKey) || planKey.toLowerCase() === PLAN_KEYS.FREE) {
    return null;
  }
  const normalizedCycle = typeof billingCycle === 'string' ? billingCycle.toLowerCase() : '';
  if (![BILLING_CYCLES.MONTHLY, BILLING_CYCLES.ANNUAL].includes(normalizedCycle)) {
    return null;
  }

  const plan = getPlan(planKey, false);
  const amountInr = plan?.pricing?.[normalizedCycle];
  if (typeof amountInr !== 'number' || !Number.isFinite(amountInr) || amountInr <= 0) {
    return null;
  }

  return {
    amountInr,
    amountPaise: Math.round(amountInr * 100),
    currency: plan.pricing.currency || 'INR'
  };
}

/**
 * Resolve monthly included image credits for a plan.
 * Returns approved plan defaults (Free: 2, Starter: 5, Growth: 15, Agency: 40)
 * unless an explicit valid whole-integer env override (`>= 0`) is configured.
 */
export function getIncludedMonthlyImageCredits(planKey) {
  const normalized = typeof planKey === 'string' ? planKey.toLowerCase().trim() : '';
  const envMap = {
    [PLAN_KEYS.FREE]: process.env.IMAGE_CREDITS_FREE_MONTHLY,
    [PLAN_KEYS.STARTER]: process.env.IMAGE_CREDITS_STARTER_MONTHLY,
    [PLAN_KEYS.GROWTH]: process.env.IMAGE_CREDITS_GROWTH_MONTHLY,
    [PLAN_KEYS.AGENCY]: process.env.IMAGE_CREDITS_AGENCY_MONTHLY
  };
  const raw = envMap[normalized];
  if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
    const parsed = Number.parseInt(String(raw).trim(), 10);
    if (Number.isInteger(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return Object.prototype.hasOwnProperty.call(APPROVED_MONTHLY_IMAGE_CREDITS, normalized)
    ? APPROVED_MONTHLY_IMAGE_CREDITS[normalized]
    : 0;
}

export default PLANS;
