import { queryClient } from '../config/queryClient';

export const CUMULATIVE_METRIC_KEYS = ['websites', 'campaigns', 'savedProspects'];
export const MONTHLY_METRIC_KEYS = [
  'seoAnalyses',
  'backlinkRows',
  'competitorAnalyses',
  'aiEmailGenerations',
  'bulkEmailRecipients'
];

export const METRIC_METADATA = {
  websites: {
    key: 'websites',
    label: 'Websites',
    category: 'cumulative',
    badge: 'Active Resources',
    description: 'Tracked websites in your workspace'
  },
  campaigns: {
    key: 'campaigns',
    label: 'Campaigns',
    category: 'cumulative',
    badge: 'Active Resources',
    description: 'Total active & archived link building campaigns'
  },
  savedProspects: {
    key: 'savedProspects',
    label: 'Saved Prospects',
    category: 'cumulative',
    badge: 'Active Resources',
    description: 'Link prospects saved in your pipeline'
  },
  seoAnalyses: {
    key: 'seoAnalyses',
    label: 'SEO Analyses',
    category: 'monthly',
    badge: 'Monthly Quota',
    description: 'Domain authority lookups & manual monitoring scans'
  },
  backlinkRows: {
    key: 'backlinkRows',
    label: 'Backlink Rows',
    category: 'monthly',
    badge: 'Monthly Quota',
    description: 'New backlink records stored this billing cycle'
  },
  competitorAnalyses: {
    key: 'competitorAnalyses',
    label: 'Competitor Analyses',
    category: 'monthly',
    badge: 'Monthly Quota',
    description: 'Competitor backlink discovery runs this month'
  },
  aiEmailGenerations: {
    key: 'aiEmailGenerations',
    label: 'AI Email Generations',
    category: 'monthly',
    badge: 'Monthly Quota',
    description: 'AI outreach emails & template generations'
  },
  bulkEmailRecipients: {
    key: 'bulkEmailRecipients',
    label: 'Bulk Email Recipients',
    category: 'monthly',
    badge: 'Monthly Quota',
    description: 'Outreach recipients billed after delivery reconciliation'
  }
};

export const FEATURE_LABELS = {
  exportCsv: 'CSV Export',
  exportPdf: 'Executive PDF Export',
  advancedAnalytics: 'Advanced SEO Insights'
};

export function isUnlimitedValue(limit) {
  return limit === -1 || limit === Infinity || limit === null || limit === undefined;
}

export function formatInr(amount) {
  const num = Number(amount);
  if (!Number.isFinite(num)) return '—';
  const hasDecimals = Math.round((num - Math.trunc(num)) * 100) !== 0;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: hasDecimals ? 2 : 0
  }).format(num);
}

export function formatLimitNumber(value) {
  if (isUnlimitedValue(value)) return 'Unlimited';
  const num = Number(value);
  if (!Number.isFinite(num)) return '0';
  return new Intl.NumberFormat('en-IN').format(num);
}

export function formatDateSafe(dateValue) {
  if (!dateValue) return null;
  const parsed = new Date(dateValue);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric'
  });
}

/**
 * Calculate annual savings strictly from backend-defined monthly & annual prices.
 * Returns null if pricing is free (0) or annual pricing offers no savings.
 */
export function calculateAnnualSavings(monthlyPrice, annualPrice) {
  const monthly = Number(monthlyPrice);
  const annual = Number(annualPrice);
  if (!Number.isFinite(monthly) || !Number.isFinite(annual) || monthly <= 0 || annual <= 0) {
    return null;
  }

  const fullYearPrice = monthly * 12;
  if (annual >= fullYearPrice) {
    return null;
  }

  const savingsAmount = fullYearPrice - annual;
  const discountPercent = Math.round((savingsAmount / fullYearPrice) * 100);
  const equivalentMonthly = Math.round(annual / 12);

  return {
    fullYearPrice,
    savingsAmount,
    discountPercent,
    equivalentMonthly
  };
}

/**
 * Normalize usage stats safely for UI meters (handles zero, unlimited/null Infinity, and over-limit counts).
 */
export function normalizeUsageMetric(entry = {}) {
  const used = Math.max(0, Number(entry?.used) || 0);
  const rawLimit = entry?.limit;
  const unlimited = isUnlimitedValue(rawLimit);
  const limit = unlimited ? null : Math.max(0, Number(rawLimit) || 0);
  const remaining = unlimited
    ? null
    : entry?.remaining !== null && entry?.remaining !== undefined && Number.isFinite(Number(entry.remaining))
      ? Math.max(0, Number(entry.remaining))
      : Math.max(0, (limit || 0) - used);

  const rawPercentage = unlimited
    ? 0
    : limit > 0
      ? Math.round((used / limit) * 100)
      : used > 0
        ? 100
        : 0;

  return {
    used,
    limit,
    remaining,
    unlimited,
    percentage: rawPercentage,
    barWidth: unlimited ? 0 : Math.min(100, Math.max(0, rawPercentage)),
    isExceeded: !unlimited && (limit > 0 ? used >= limit : used > 0),
    isOverLimit: !unlimited && used > limit
  };
}

/**
 * Parse API errors to detect backend QUOTA_EXCEEDED, RESOURCE_LIMIT_EXCEEDED, or FEATURE_NOT_AVAILABLE payloads.
 */
export function parseQuotaOrFeatureError(err) {
  if (!err) {
    return { isQuotaOrFeatureError: false, kind: null, code: null, message: '' };
  }

  const payload = err.data && typeof err.data === 'object' ? err.data : err;
  const code = payload.code || payload.error || err.code || err.error || null;
  const message =
    payload.message || (typeof err === 'string' ? err : err.message) || '';

  const isFeatureError = code === 'FEATURE_NOT_AVAILABLE';
  const isQuotaError =
    code === 'QUOTA_EXCEEDED' || code === 'RESOURCE_LIMIT_EXCEEDED';

  if (!isFeatureError && !isQuotaError) {
    return { isQuotaOrFeatureError: false, kind: null, code, message };
  }

  const metric = payload.metric || payload.resource || null;
  const feature = payload.feature || null;

  return {
    isQuotaOrFeatureError: true,
    kind: isFeatureError ? 'feature' : 'quota',
    code,
    message,
    metric,
    metricLabel: metric && METRIC_METADATA[metric] ? METRIC_METADATA[metric].label : metric,
    feature,
    featureLabel: feature && FEATURE_LABELS[feature] ? FEATURE_LABELS[feature] : feature,
    current: payload.current ?? null,
    limit: payload.limit ?? null,
    remaining: payload.remaining ?? null,
    resetDate: payload.resetDate || null,
    currentPlan: payload.currentPlan || payload.plan || null,
    requiredPlan: payload.requiredPlan || null
  };
}

/**
 * Invalidate cached subscription summary queries after resource creation, deletion, or scans.
 */
export function invalidateSubscriptionUsage() {
  queryClient.invalidateQueries({ queryKey: ['subscription'] });
}

/**
 * Create an Error preserving backend HTTP status, structured error code, and JSON payload.
 */
export function createApiError(data = {}, status = 500, fallbackMessage = 'Request failed') {
  const err = new Error(data?.message || fallbackMessage);
  err.status = status;
  err.code = data?.code || data?.error || null;
  err.data = data;
  return err;
}
