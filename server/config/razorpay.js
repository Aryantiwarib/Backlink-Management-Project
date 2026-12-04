import crypto from 'crypto';
import {
  PLAN_KEYS,
  BILLING_CYCLES,
  getPlan,
  getPlanPricePaise
} from './plans.js';

const PLACEHOLDER_VALUES = new Set([
  '',
  'plan_xxx',
  'rzp_test_xxxxxxxxx',
  'your_test_secret',
  'your_webhook_secret'
]);

/**
 * Authoritative mapping between LINKORA internal (plan, billingCycle) pairs
 * and backend environment variables holding Razorpay Plan IDs.
 */
export const RAZORPAY_PLAN_ENV_MAP = Object.freeze({
  [PLAN_KEYS.STARTER]: Object.freeze({
    [BILLING_CYCLES.MONTHLY]: 'RAZORPAY_PLAN_STARTER_MONTHLY',
    [BILLING_CYCLES.ANNUAL]: 'RAZORPAY_PLAN_STARTER_ANNUAL'
  }),
  [PLAN_KEYS.GROWTH]: Object.freeze({
    [BILLING_CYCLES.MONTHLY]: 'RAZORPAY_PLAN_GROWTH_MONTHLY',
    [BILLING_CYCLES.ANNUAL]: 'RAZORPAY_PLAN_GROWTH_ANNUAL'
  }),
  [PLAN_KEYS.AGENCY]: Object.freeze({
    [BILLING_CYCLES.MONTHLY]: 'RAZORPAY_PLAN_AGENCY_MONTHLY',
    [BILLING_CYCLES.ANNUAL]: 'RAZORPAY_PLAN_AGENCY_ANNUAL'
  })
});

function cleanEnvValue(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || PLACEHOLDER_VALUES.has(trimmed)) {
    return null;
  }
  return trimmed;
}

export function isValidRazorpayPlanId(planId) {
  const cleaned = cleanEnvValue(planId);
  return Boolean(cleaned && /^plan_[A-Za-z0-9]{6,}$/.test(cleaned));
}

export function getRazorpayCredentials() {
  return {
    keyId: cleanEnvValue(process.env.RAZORPAY_KEY_ID),
    keySecret: cleanEnvValue(process.env.RAZORPAY_KEY_SECRET),
    webhookSecret: cleanEnvValue(process.env.RAZORPAY_WEBHOOK_SECRET)
  };
}

export function getRazorpayPlanId(planKey, billingCycle) {
  const envName = RAZORPAY_PLAN_ENV_MAP[planKey]?.[billingCycle];
  if (!envName) return null;
  const raw = cleanEnvValue(process.env[envName]);
  return isValidRazorpayPlanId(raw) ? raw : null;
}

export function getAllRazorpayPlanMappings() {
  const mappings = {};
  for (const [planKey, cycles] of Object.entries(RAZORPAY_PLAN_ENV_MAP)) {
    mappings[planKey] = {};
    for (const [cycle, envVar] of Object.entries(cycles)) {
      const planId = getRazorpayPlanId(planKey, cycle);
      const pricing = getPlanPricePaise(planKey, cycle);
      mappings[planKey][cycle] = {
        envVar,
        razorpayPlanId: planId,
        configured: Boolean(planId),
        amountInr: pricing?.amountInr ?? 0,
        amountPaise: pricing?.amountPaise ?? 0,
        currency: pricing?.currency ?? 'INR'
      };
    }
  }
  return mappings;
}

export function findInternalPlanByRazorpayPlanId(razorpayPlanId) {
  if (!isValidRazorpayPlanId(razorpayPlanId)) return null;
  for (const [planKey, cycles] of Object.entries(RAZORPAY_PLAN_ENV_MAP)) {
    for (const cycle of Object.keys(cycles)) {
      if (getRazorpayPlanId(planKey, cycle) === razorpayPlanId) {
        return { planId: planKey, billingCycle: cycle };
      }
    }
  }
  return null;
}

export function getRazorpayConfigStatus() {
  const creds = getRazorpayCredentials();
  const mappings = getAllRazorpayPlanMappings();

  const missingPlanVars = [];
  for (const cycles of Object.values(mappings)) {
    for (const entry of Object.values(cycles)) {
      if (!entry.configured) {
        missingPlanVars.push(entry.envVar);
      }
    }
  }

  return {
    checkoutConfigured: Boolean(creds.keyId && creds.keySecret),
    webhookConfigured: Boolean(creds.webhookSecret),
    allPlansConfigured: missingPlanVars.length === 0,
    missingPlanVars,
    testMode: Boolean(creds.keyId && creds.keyId.startsWith('rzp_test_')),
    plans: Object.fromEntries(
      Object.entries(mappings).map(([planKey, cycles]) => [
        planKey,
        {
          monthlyConfigured: cycles.monthly.configured,
          annualConfigured: cycles.annual.configured
        }
      ])
    )
  };
}

function createBillingConfigError(message, code, status = 400) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

/**
 * Validate internal plan + billing cycle and resolve authoritative price + Razorpay plan ID.
 * Never accepts price, currency, or Razorpay plan ID from frontend input.
 */
export function resolvePaidPlanCheckoutSpec(planInput, billingCycleInput) {
  const planId = typeof planInput === 'string' ? planInput.trim().toLowerCase() : '';
  const billingCycle =
    typeof billingCycleInput === 'string' ? billingCycleInput.trim().toLowerCase() : '';

  if (planId === PLAN_KEYS.FREE) {
    throw createBillingConfigError(
      'Free plan does not require Razorpay checkout.',
      'FREE_PLAN_NO_CHECKOUT',
      400
    );
  }

  if (!RAZORPAY_PLAN_ENV_MAP[planId]) {
    throw createBillingConfigError(
      'Invalid paid subscription plan requested.',
      'INVALID_PLAN',
      400
    );
  }

  if (![BILLING_CYCLES.MONTHLY, BILLING_CYCLES.ANNUAL].includes(billingCycle)) {
    throw createBillingConfigError(
      'Invalid billing cycle. Must be monthly or annual.',
      'INVALID_BILLING_CYCLE',
      400
    );
  }

  const creds = getRazorpayCredentials();
  if (!creds.keyId || !creds.keySecret) {
    throw createBillingConfigError(
      'Razorpay payment gateway credentials are not configured on the server.',
      'RAZORPAY_NOT_CONFIGURED',
      503
    );
  }

  const envVarName = RAZORPAY_PLAN_ENV_MAP[planId][billingCycle];
  const razorpayPlanId = getRazorpayPlanId(planId, billingCycle);
  if (!razorpayPlanId) {
    throw createBillingConfigError(
      `Razorpay plan mapping missing or invalid for ${planId} (${billingCycle}). Configure ${envVarName} with a valid Razorpay plan ID.`,
      'RAZORPAY_PLAN_NOT_CONFIGURED',
      503
    );
  }

  const plan = getPlan(planId, false);
  const pricing = getPlanPricePaise(planId, billingCycle);
  if (!plan || !pricing) {
    throw createBillingConfigError(
      'Server pricing configuration is missing for requested plan.',
      'INVALID_PLAN_PRICING',
      500
    );
  }

  return {
    planId: plan.id,
    planName: plan.name,
    billingCycle,
    amountInr: pricing.amountInr,
    amountPaise: pricing.amountPaise,
    currency: pricing.currency,
    razorpayPlanId,
    envVarName,
    keyId: creds.keyId
  };
}

function safeHexEqual(expectedHex, providedHex) {
  if (typeof expectedHex !== 'string' || typeof providedHex !== 'string') {
    return false;
  }
  const normalizedProvided = providedHex.trim().toLowerCase();
  if (!/^[a-f0-9]+$/.test(normalizedProvided) || normalizedProvided.length !== expectedHex.length) {
    return false;
  }
  return crypto.timingSafeEqual(
    Buffer.from(expectedHex, 'utf8'),
    Buffer.from(normalizedProvided, 'utf8')
  );
}

/**
 * Verify Razorpay Subscription Checkout signature:
 * HMAC_SHA256(razorpay_payment_id + '|' + razorpay_subscription_id, RAZORPAY_KEY_SECRET)
 */
export function verifyCheckoutSignature({
  razorpayPaymentId,
  razorpaySubscriptionId,
  razorpaySignature,
  secret
}) {
  const keySecret = secret ?? getRazorpayCredentials().keySecret;
  if (!keySecret || !razorpayPaymentId || !razorpaySubscriptionId || !razorpaySignature) {
    return false;
  }

  const payload = `${razorpayPaymentId}|${razorpaySubscriptionId}`;
  const expected = crypto.createHmac('sha256', keySecret).update(payload, 'utf8').digest('hex');
  return safeHexEqual(expected, razorpaySignature);
}

/**
 * Verify Razorpay Order Payment Checkout signature:
 * HMAC_SHA256(razorpay_order_id + '|' + razorpay_payment_id, RAZORPAY_KEY_SECRET)
 */
export function verifyOrderPaymentSignature({
  razorpayOrderId,
  razorpayPaymentId,
  razorpaySignature,
  secret
}) {
  const keySecret = secret ?? getRazorpayCredentials().keySecret;
  if (!keySecret || !razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
    return false;
  }

  const payload = `${razorpayOrderId}|${razorpayPaymentId}`;
  const expected = crypto.createHmac('sha256', keySecret).update(payload, 'utf8').digest('hex');
  return safeHexEqual(expected, razorpaySignature);
}

/**
 * Verify Razorpay Webhook signature strictly against raw request bytes/string.
 * Never pass re-serialized JSON to this verifier.
 */
export function verifyWebhookSignature({ rawBody, signature, secret }) {
  const webhookSecret = secret ?? getRazorpayCredentials().webhookSecret;
  if (!webhookSecret || !signature) {
    return false;
  }

  let rawBuffer;
  if (Buffer.isBuffer(rawBody)) {
    rawBuffer = rawBody;
  } else if (typeof rawBody === 'string') {
    rawBuffer = Buffer.from(rawBody, 'utf8');
  } else {
    return false;
  }

  if (rawBuffer.length === 0) {
    return false;
  }

  const expected = crypto.createHmac('sha256', webhookSecret).update(rawBuffer).digest('hex');
  return safeHexEqual(expected, signature);
}
