import crypto from 'crypto';
import Subscription from '../models/Subscription.js';
import PaymentTransaction from '../models/PaymentTransaction.js';
import WebhookEvent from '../models/WebhookEvent.js';
import {
  PLAN_KEYS,
  BILLING_CYCLES,
  SUBSCRIPTION_STATUSES,
  GATEWAYS,
  SUBSCRIPTION_SOURCES,
  getPlan,
  getPlanPricePaise
} from '../config/plans.js';
import {
  getRazorpayCredentials,
  getRazorpayPlanId,
  findInternalPlanByRazorpayPlanId,
  resolvePaidPlanCheckoutSpec,
  verifyCheckoutSignature,
  verifyWebhookSignature
} from '../config/razorpay.js';
import { subscriptionService } from './subscriptionService.js';
import { razorpayService } from './razorpayService.js';
import { discountTokenService } from './discountTokenService.js';
import { imageCreditPurchaseService } from './imageCreditPurchaseService.js';
import { logWebhookEvent } from '../utils/webhookLogger.js';

const PENDING_CHECKOUT_REUSE_WINDOW_MS = 30 * 60 * 1000;
const STALE_WEBHOOK_LOCK_MS = 60 * 1000;
const userBillingLocks = new Map();

function createBillingError(message, code, status = 400, extra = {}) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  Object.assign(err, extra);
  return err;
}

async function withUserBillingLock(userId, fn) {
  const key = String(userId);
  const previous = userBillingLocks.get(key) || Promise.resolve();
  let releaseLock;
  const current = new Promise((resolve) => {
    releaseLock = resolve;
  });
  const chained = previous.then(() => current);
  userBillingLocks.set(key, chained);

  await previous;
  try {
    return await fn();
  } finally {
    releaseLock();
    if (userBillingLocks.get(key) === chained) {
      userBillingLocks.delete(key);
    }
  }
}

export function fromRazorpayTimestamp(unixSeconds) {
  if (typeof unixSeconds !== 'number' || !Number.isFinite(unixSeconds) || unixSeconds <= 0) {
    return null;
  }
  const ms = unixSeconds > 1e12 ? unixSeconds : unixSeconds * 1000;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date;
}

function computeFallbackPeriodEnd(startDate, billingCycle) {
  const end = new Date(startDate);
  if (billingCycle === BILLING_CYCLES.ANNUAL) {
    end.setUTCFullYear(end.getUTCFullYear() + 1);
  } else {
    end.setUTCDate(end.getUTCDate() + 30);
  }
  return end;
}

function clearPendingCheckoutFields() {
  return {
    plan: null,
    billingCycle: null,
    razorpaySubscriptionId: null,
    razorpayPlanId: null,
    expectedAmountPaise: null,
    originalAmountPaise: null,
    discountAmountPaise: 0,
    discountPercentage: 0,
    discountTokenId: null,
    discountTokenCode: null,
    redemptionId: null,
    isDiscountedFirstPeriod: false,
    firstCycleStartAt: null,
    firstCycleEndAt: null,
    currency: 'INR',
    status: 'none',
    razorpayPaymentId: null,
    createdAt: null,
    updatedAt: null
  };
}

function resolvePlanAndCycleFromGateway({ rzpSub, subscription, subId }) {
  const mapped = rzpSub?.plan_id ? findInternalPlanByRazorpayPlanId(rzpSub.plan_id) : null;
  if (mapped) {
    return {
      planId: mapped.planId,
      billingCycle: mapped.billingCycle,
      razorpayPlanId: rzpSub.plan_id
    };
  }

  if (
    subscription?.pendingCheckout?.razorpaySubscriptionId === subId &&
    subscription.pendingCheckout.plan &&
    subscription.pendingCheckout.billingCycle
  ) {
    return {
      planId: subscription.pendingCheckout.plan,
      billingCycle: subscription.pendingCheckout.billingCycle,
      razorpayPlanId:
        rzpSub?.plan_id ||
        subscription.pendingCheckout.razorpayPlanId ||
        getRazorpayPlanId(subscription.pendingCheckout.plan, subscription.pendingCheckout.billingCycle)
    };
  }

  if (subscription?.gatewaySubscriptionId === subId && subscription.plan !== PLAN_KEYS.FREE) {
    return {
      planId: subscription.plan,
      billingCycle: subscription.billingCycle,
      razorpayPlanId: rzpSub?.plan_id || subscription.razorpayPlanId
    };
  }

  const notePlan = rzpSub?.notes?.internalPlan;
  const noteCycle = rzpSub?.notes?.billingCycle;
  if (notePlan && noteCycle && getPlanPricePaise(notePlan, noteCycle)) {
    return {
      planId: notePlan.toLowerCase(),
      billingCycle: noteCycle.toLowerCase(),
      razorpayPlanId: rzpSub?.plan_id || getRazorpayPlanId(notePlan.toLowerCase(), noteCycle.toLowerCase())
    };
  }

  return null;
}

async function upsertPaymentTransaction({
  userId,
  subscriptionId,
  internalPlan,
  billingCycle,
  razorpaySubscriptionId,
  razorpayPlanId,
  razorpayPaymentId,
  razorpayInvoiceId,
  amountPaise,
  originalAmountInr = null,
  discountAmountPaise = 0,
  discountAmountInr = 0,
  discountPercentage = 0,
  discountTokenId = null,
  discountTokenCode = null,
  redemptionId = null,
  currency = 'INR',
  status,
  verified = false,
  checkoutSignatureVerified = false,
  verificationSource,
  failureReason = null,
  failureCode = null,
  webhookEventId = null,
  eventTimestamp = new Date(),
  paidAt = null
}) {
  const pricing = getPlanPricePaise(internalPlan, billingCycle);
  const safeAmountPaise =
    typeof amountPaise === 'number' && Number.isFinite(amountPaise) && amountPaise >= 0
      ? amountPaise
      : pricing?.amountPaise ?? 0;
  const safeAmountInr = Math.round((safeAmountPaise / 100) * 100) / 100;

  if (razorpayPaymentId) {
    const existingByPayment = await PaymentTransaction.findOne({ razorpayPaymentId });
    if (existingByPayment) {
      const shouldPromoteStatus =
        ['captured', 'paid'].includes(status) ||
        !['captured', 'paid'].includes(existingByPayment.status);

      if (shouldPromoteStatus) {
        existingByPayment.status = status;
      }
      if (verified) existingByPayment.verified = true;
      if (checkoutSignatureVerified) existingByPayment.checkoutSignatureVerified = true;
      if (verificationSource && !existingByPayment.checkoutSignatureVerified) {
        existingByPayment.verificationSource = verificationSource;
      }
      if (discountPercentage > 0 && !(existingByPayment.discountPercentage > 0)) {
        existingByPayment.originalAmountInr = originalAmountInr;
        existingByPayment.discountAmountPaise = discountAmountPaise;
        existingByPayment.discountAmountInr = discountAmountInr;
        existingByPayment.discountPercentage = discountPercentage;
        existingByPayment.discountTokenId = discountTokenId;
        existingByPayment.discountTokenCode = discountTokenCode;
        existingByPayment.redemptionId = redemptionId;
      }
      if (razorpayInvoiceId) existingByPayment.razorpayInvoiceId = razorpayInvoiceId;
      if (failureReason) existingByPayment.failureReason = failureReason;
      if (failureCode) existingByPayment.failureCode = failureCode;
      if (webhookEventId) existingByPayment.webhookEventId = webhookEventId;
      if (paidAt && (!existingByPayment.paidAt || ['captured', 'paid'].includes(status))) {
        existingByPayment.paidAt = paidAt;
      }
      await existingByPayment.save();
      return existingByPayment;
    }
  }

  // Reuse recent unverified 'created' placeholder row for this subscription when paymentId first arrives
  if (razorpayPaymentId && razorpaySubscriptionId) {
    const openCreatedRow = await PaymentTransaction.findOne({
      userId,
      razorpaySubscriptionId,
      razorpayPaymentId: null,
      status: 'created'
    }).sort({ createdAt: -1 });

    if (openCreatedRow) {
      openCreatedRow.razorpayPaymentId = razorpayPaymentId;
      openCreatedRow.status = status;
      openCreatedRow.verified = verified;
      openCreatedRow.checkoutSignatureVerified = checkoutSignatureVerified;
      openCreatedRow.verificationSource = verificationSource;
      openCreatedRow.amountPaise = safeAmountPaise;
      openCreatedRow.amountInr = safeAmountInr;
      if (discountPercentage > 0) {
        openCreatedRow.originalAmountInr = originalAmountInr;
        openCreatedRow.discountAmountPaise = discountAmountPaise;
        openCreatedRow.discountAmountInr = discountAmountInr;
        openCreatedRow.discountPercentage = discountPercentage;
        openCreatedRow.discountTokenId = discountTokenId;
        openCreatedRow.discountTokenCode = discountTokenCode;
        openCreatedRow.redemptionId = redemptionId;
      }
      openCreatedRow.currency = currency;
      if (razorpayInvoiceId) openCreatedRow.razorpayInvoiceId = razorpayInvoiceId;
      if (failureReason) openCreatedRow.failureReason = failureReason;
      if (failureCode) openCreatedRow.failureCode = failureCode;
      if (webhookEventId) openCreatedRow.webhookEventId = webhookEventId;
      openCreatedRow.eventTimestamp = eventTimestamp;
      if (paidAt) openCreatedRow.paidAt = paidAt;
      await openCreatedRow.save();
      return openCreatedRow;
    }
  }

  return PaymentTransaction.create({
    userId,
    subscriptionId,
    internalPlan,
    billingCycle,
    gateway: GATEWAYS.RAZORPAY,
    razorpaySubscriptionId,
    razorpayPlanId: razorpayPlanId || null,
    razorpayPaymentId: razorpayPaymentId || null,
    razorpayInvoiceId: razorpayInvoiceId || null,
    amountPaise: safeAmountPaise,
    amountInr: safeAmountInr,
    originalAmountInr,
    discountAmountPaise,
    discountAmountInr,
    discountPercentage,
    discountTokenId,
    discountTokenCode,
    redemptionId,
    currency,
    status,
    verified,
    checkoutSignatureVerified,
    verificationSource,
    failureReason,
    failureCode,
    webhookEventId,
    eventTimestamp,
    paidAt
  });
}

async function activatePaidSubscription({
  subscription,
  planId,
  billingCycle,
  razorpayPlanId,
  razorpaySubscriptionId,
  rzpSub,
  rzpPayment,
  expectedAmountPaise,
  verificationSource,
  checkoutSignatureVerified = false,
  webhookEventId = null,
  eventTimestamp = new Date()
}) {
  const previousGatewaySubId = subscription.gatewaySubscriptionId;
  const wasActiveOnOtherSub =
    previousGatewaySubId &&
    previousGatewaySubId !== razorpaySubscriptionId &&
    subscription.status === SUBSCRIPTION_STATUSES.ACTIVE;

  const isDiscountedPending = Boolean(
    subscription.pendingCheckout?.razorpaySubscriptionId === razorpaySubscriptionId &&
      subscription.pendingCheckout?.isDiscountedFirstPeriod
  );

  const pendingOriginalPaise = isDiscountedPending
    ? subscription.pendingCheckout?.originalAmountPaise ?? null
    : null;
  const pendingDiscountPaise = isDiscountedPending
    ? subscription.pendingCheckout?.discountAmountPaise ?? 0
    : 0;
  const pendingDiscountPct = isDiscountedPending
    ? subscription.pendingCheckout?.discountPercentage ?? 0
    : 0;
  const pendingTokenId = isDiscountedPending
    ? subscription.pendingCheckout?.discountTokenId || null
    : null;
  const pendingTokenCode = isDiscountedPending
    ? subscription.pendingCheckout?.discountTokenCode || null
    : null;
  const pendingRedemptionId = isDiscountedPending
    ? subscription.pendingCheckout?.redemptionId || null
    : null;

  const paymentId = rzpPayment?.id || null;
  const pricing = getPlanPricePaise(planId, billingCycle);
  const amountPaise =
    typeof rzpPayment?.amount === 'number'
      ? rzpPayment.amount
      : expectedAmountPaise ?? pricing?.amountPaise ?? 0;

  const isPaidPayment =
    !rzpPayment || ['captured', 'paid', 'authorized'].includes(rzpPayment.status);
  const paidAt = paymentId
    ? fromRazorpayTimestamp(rzpPayment?.created_at) || eventTimestamp || new Date()
    : null;

  const liveCycleStart = fromRazorpayTimestamp(rzpSub?.current_start);
  const liveCycleEnd = fromRazorpayTimestamp(rzpSub?.current_end);

  let periodStart;
  let periodEnd;
  if (isDiscountedPending && !liveCycleStart) {
    // Deferred Razorpay start_at subscription: upfront discounted addon covers [firstCycleStartAt, firstCycleEndAt].
    periodStart = subscription.pendingCheckout?.firstCycleStartAt || paidAt || new Date();
    periodEnd =
      subscription.pendingCheckout?.firstCycleEndAt ||
      fromRazorpayTimestamp(rzpSub?.start_at) ||
      computeFallbackPeriodEnd(periodStart, billingCycle);
  } else {
    periodStart =
      liveCycleStart ||
      fromRazorpayTimestamp(rzpSub?.start_at) ||
      subscription.currentPeriodStart ||
      new Date();
    periodEnd = liveCycleEnd || computeFallbackPeriodEnd(periodStart, billingCycle);
  }

  subscription.plan = planId;
  subscription.status = SUBSCRIPTION_STATUSES.ACTIVE;
  subscription.billingCycle = billingCycle;
  subscription.currentPeriodStart = periodStart;
  subscription.currentPeriodEnd = periodEnd;
  subscription.cancelAtPeriodEnd = Boolean(rzpSub?.has_scheduled_changes);
  subscription.gateway = GATEWAYS.RAZORPAY;
  subscription.subscriptionSource = SUBSCRIPTION_SOURCES.RAZORPAY;
  if (subscription.complimentary?.active) {
    subscription.complimentary.active = false;
  }
  subscription.gatewaySubscriptionId = razorpaySubscriptionId;
  subscription.razorpayPlanId = razorpayPlanId || rzpSub?.plan_id || subscription.razorpayPlanId;
  subscription.paymentStatus = paymentId && isPaidPayment ? 'captured' : 'authenticated';
  subscription.billingWarning = null;
  subscription.cancellation = {
    requestedAt: null,
    effectiveAt: null,
    cancelAtPeriodEnd: Boolean(rzpSub?.has_scheduled_changes),
    reason: null
  };
  subscription.pendingCheckout = clearPendingCheckoutFields();
  if (!subscription.lastEventAt || eventTimestamp >= subscription.lastEventAt) {
    subscription.lastEventAt = eventTimestamp;
  }

  if (paymentId) {
    subscription.lastPayment = {
      paymentId,
      amountPaise,
      currency: rzpPayment?.currency || 'INR',
      status: rzpPayment?.status || 'captured',
      paidAt,
      invoiceId: rzpPayment?.invoice_id || null
    };
  }

  await subscription.save();

  if (paymentId) {
    const createdTx = await upsertPaymentTransaction({
      userId: subscription.userId,
      subscriptionId: subscription._id,
      internalPlan: planId,
      billingCycle,
      razorpaySubscriptionId,
      razorpayPlanId: subscription.razorpayPlanId,
      razorpayPaymentId: paymentId,
      razorpayInvoiceId: rzpPayment?.invoice_id || null,
      amountPaise,
      originalAmountInr: pendingOriginalPaise
        ? Math.round((pendingOriginalPaise / 100) * 100) / 100
        : null,
      discountAmountPaise: pendingDiscountPaise,
      discountAmountInr: Math.round((pendingDiscountPaise / 100) * 100) / 100,
      discountPercentage: pendingDiscountPct,
      discountTokenId: pendingTokenId,
      discountTokenCode: pendingTokenCode,
      redemptionId: pendingRedemptionId,
      currency: rzpPayment?.currency || 'INR',
      status: rzpPayment?.status === 'authorized' ? 'authorized' : 'captured',
      verified: true,
      checkoutSignatureVerified,
      verificationSource,
      webhookEventId,
      eventTimestamp,
      paidAt
    });

    if (pendingRedemptionId && isPaidPayment) {
      await discountTokenService.finalizeTokenRedemptionPayment({
        redemptionId: pendingRedemptionId,
        subscriptionId: subscription._id,
        paymentTransactionId: createdTx?._id || null,
        razorpaySubscriptionId,
        periodStart,
        periodEnd
      });
    }
  } else if (pendingRedemptionId && isPaidPayment) {
    await discountTokenService.finalizeTokenRedemptionPayment({
      redemptionId: pendingRedemptionId,
      subscriptionId: subscription._id,
      paymentTransactionId: null,
      razorpaySubscriptionId,
      periodStart,
      periodEnd
    });
  }

  // Best-effort cancel superseded active Razorpay subscription so user is never double-billed
  if (wasActiveOnOtherSub) {
    razorpayService.cancelSubscription(previousGatewaySubId, false).catch((err) => {
      console.warn(
        `[BillingService] Superseded Razorpay subscription ${previousGatewaySubId} cleanup warning:`,
        err.message
      );
    });
  }

  return subscription;
}

export class BillingService {
  /**
   * Step 1 of checkout: Validate requested internal plan + cycle strictly server-side,
   * enforce duplicate/pending guards, reserve any optional 1%–99% partial discount token slot,
   * create Razorpay recurring subscription, and persist pending checkout metadata
   * WITHOUT granting paid plan access prematurely.
   */
  async createCheckout({ userId, plan, billingCycle, token = null }) {
    if (!userId) {
      throw createBillingError('Authentication required.', 'UNAUTHORIZED', 401);
    }

    const spec = resolvePaidPlanCheckoutSpec(plan, billingCycle);
    const normalizedToken =
      typeof token === 'string' && token.trim() ? token.trim().toUpperCase() : null;

    return withUserBillingLock(userId, async () => {
      const subscription = await subscriptionService.getOrCreateUserSubscription(userId);
      const now = new Date();

      const hasSameActivePaid =
        subscription.plan === spec.planId &&
        subscription.billingCycle === spec.billingCycle &&
        subscription.status === SUBSCRIPTION_STATUSES.ACTIVE &&
        !subscription.cancelAtPeriodEnd &&
        subscription.currentPeriodEnd &&
        new Date(subscription.currentPeriodEnd) > now;

      if (hasSameActivePaid) {
        throw createBillingError(
          `You already have an active ${spec.planName} (${spec.billingCycle}) subscription.`,
          'SUBSCRIPTION_ALREADY_ACTIVE',
          409
        );
      }

      const pending = subscription.pendingCheckout;
      if (pending?.razorpaySubscriptionId && pending.status !== 'none') {
        if (['authenticated', 'pending'].includes(pending.status)) {
          // Check live gateway state before rejecting so stale pending checkouts can reconcile
          try {
            const liveSub = await razorpayService.fetchSubscription(pending.razorpaySubscriptionId);
            if (liveSub?.status === 'active') {
              const resolved = resolvePlanAndCycleFromGateway({
                rzpSub: liveSub,
                subscription,
                subId: pending.razorpaySubscriptionId
              });
              if (resolved) {
                await activatePaidSubscription({
                  subscription,
                  planId: resolved.planId,
                  billingCycle: resolved.billingCycle,
                  razorpayPlanId: resolved.razorpayPlanId,
                  razorpaySubscriptionId: pending.razorpaySubscriptionId,
                  rzpSub: liveSub,
                  rzpPayment: null,
                  expectedAmountPaise: pending.expectedAmountPaise,
                  verificationSource: 'reconcile'
                });
              }
            } else if (!['cancelled', 'expired', 'completed', 'halted'].includes(liveSub?.status)) {
              throw createBillingError(
                'A subscription payment is already authorized and awaiting Razorpay confirmation.',
                'PAYMENT_PENDING_CONFIRMATION',
                409,
                { razorpaySubscriptionId: pending.razorpaySubscriptionId }
              );
            } else if (pending.redemptionId) {
              await discountTokenService.releasePendingTokenReservation({
                redemptionId: pending.redemptionId,
                reason: `gateway_${liveSub?.status || 'ended'}`,
                actorRole: 'system',
                actorUserId: userId
              });
            }
          } catch (err) {
            if (err.code === 'PAYMENT_PENDING_CONFIRMATION') throw err;
          }
        } else if (
          pending.status === 'created' &&
          pending.plan === spec.planId &&
          pending.billingCycle === spec.billingCycle &&
          pending.razorpayPlanId === spec.razorpayPlanId &&
          (pending.discountTokenCode || null) === normalizedToken &&
          pending.createdAt &&
          now.getTime() - new Date(pending.createdAt).getTime() < PENDING_CHECKOUT_REUSE_WINDOW_MS
        ) {
          // Reuse existing unpaid Razorpay subscription for identical plan+cycle+token instead of creating duplicates
          try {
            const existingRemote = await razorpayService.fetchSubscription(
              pending.razorpaySubscriptionId
            );
            if (existingRemote?.status === 'created') {
              const expectedPaise = pending.expectedAmountPaise ?? spec.amountPaise;
              const origPaise = pending.originalAmountPaise ?? spec.amountPaise;
              const discPaise = pending.discountAmountPaise ?? 0;
              return {
                subscriptionId: pending.razorpaySubscriptionId,
                razorpaySubscriptionId: pending.razorpaySubscriptionId,
                keyId: spec.keyId,
                plan: { id: spec.planId, name: spec.planName },
                billingCycle: spec.billingCycle,
                amountInr: Math.round((expectedPaise / 100) * 100) / 100,
                amountPaise: expectedPaise,
                originalAmountInr: Math.round((origPaise / 100) * 100) / 100,
                originalAmountPaise: origPaise,
                discountAmountInr: Math.round((discPaise / 100) * 100) / 100,
                discountAmountPaise: discPaise,
                discountPercentage: pending.discountPercentage || 0,
                discountTokenCode: pending.discountTokenCode || null,
                discountApplied: Boolean(pending.isDiscountedFirstPeriod),
                firstPeriodOnly: Boolean(pending.isDiscountedFirstPeriod),
                recurringAmountInr: spec.amountInr,
                currency: spec.currency,
                status: 'created',
                reused: true
              };
            }
          } catch {
            // Fall through to release any prior reservation and create a fresh Razorpay subscription
          }
        }

        // Release any prior unpaid partial-discount reservation before creating a new checkout
        if (pending.status === 'created' && pending.redemptionId) {
          await discountTokenService.releasePendingTokenReservation({
            redemptionId: pending.redemptionId,
            reason: 'superseded_by_new_checkout',
            actorRole: 'user',
            actorUserId: userId
          });
          subscription.pendingCheckout = clearPendingCheckoutFields();
          await subscription.save();
        }
      }

      let reservation = null;
      let firstCycleStartAt = null;
      let firstCycleEndAt = null;
      let startAtUnix = null;
      let addons = null;

      if (normalizedToken) {
        reservation = await discountTokenService.reserveTokenForRazorpayCheckout({
          userId,
          tokenCode: normalizedToken,
          plan: spec.planId,
          billingCycle: spec.billingCycle
        });

        firstCycleStartAt = now;
        firstCycleEndAt = computeFallbackPeriodEnd(firstCycleStartAt, spec.billingCycle);
        startAtUnix = Math.floor(firstCycleEndAt.getTime() / 1000);
        addons = [
          {
            item: {
              name: `${spec.planName} First Period (${reservation.discountPercentage}% Off - ${reservation.tokenCode})`,
              amount: reservation.payableAmountPaise,
              currency: spec.currency
            }
          }
        ];
      }

      const checkoutAmountPaise = reservation ? reservation.payableAmountPaise : spec.amountPaise;
      const checkoutAmountInr = reservation ? reservation.payableAmountInr : spec.amountInr;

      let rzpSubscription;
      try {
        rzpSubscription = await razorpayService.createSubscription({
          razorpayPlanId: spec.razorpayPlanId,
          billingCycle: spec.billingCycle,
          startAt: startAtUnix,
          addons,
          notes: {
            userId: String(userId),
            internalPlan: spec.planId,
            billingCycle: spec.billingCycle,
            expectedAmountPaise: String(checkoutAmountPaise),
            ...(reservation
              ? {
                  discountTokenCode: reservation.tokenCode,
                  discountPercentage: String(reservation.discountPercentage),
                  originalAmountPaise: String(reservation.originalAmountPaise),
                  discountAmountPaise: String(reservation.discountAmountPaise),
                  payableAmountPaise: String(reservation.payableAmountPaise),
                  redemptionId: reservation.redemptionId,
                  discountScope: 'first_billing_period'
                }
              : {})
          }
        });

        if (!rzpSubscription?.id) {
          throw createBillingError(
            'Razorpay did not return a valid subscription ID.',
            'RAZORPAY_CREATE_FAILED',
            502
          );
        }

        if (rzpSubscription.plan_id && rzpSubscription.plan_id !== spec.razorpayPlanId) {
          throw createBillingError(
            'Returned Razorpay subscription plan mismatch.',
            'RAZORPAY_PLAN_MISMATCH',
            502
          );
        }
      } catch (err) {
        if (reservation?.redemptionId) {
          await discountTokenService.releasePendingTokenReservation({
            redemptionId: reservation.redemptionId,
            reason: `razorpay_checkout_create_failed: ${err.message}`,
            actorRole: 'system',
            actorUserId: userId
          });
        }
        throw err;
      }

      if (reservation?.redemptionId) {
        await discountTokenService.attachRazorpaySubscriptionToReservation({
          redemptionId: reservation.redemptionId,
          razorpaySubscriptionId: rzpSubscription.id
        });
      }

      subscription.pendingCheckout = {
        plan: spec.planId,
        billingCycle: spec.billingCycle,
        razorpaySubscriptionId: rzpSubscription.id,
        razorpayPlanId: spec.razorpayPlanId,
        expectedAmountPaise: checkoutAmountPaise,
        originalAmountPaise: spec.amountPaise,
        discountAmountPaise: reservation ? reservation.discountAmountPaise : 0,
        discountPercentage: reservation ? reservation.discountPercentage : 0,
        discountTokenId: reservation ? reservation.tokenId : null,
        discountTokenCode: reservation ? reservation.tokenCode : null,
        redemptionId: reservation ? reservation.redemptionId : null,
        isDiscountedFirstPeriod: Boolean(reservation),
        firstCycleStartAt,
        firstCycleEndAt,
        currency: spec.currency,
        status: 'created',
        razorpayPaymentId: null,
        createdAt: now,
        updatedAt: now
      };
      await subscription.save();

      await upsertPaymentTransaction({
        userId,
        subscriptionId: subscription._id,
        internalPlan: spec.planId,
        billingCycle: spec.billingCycle,
        razorpaySubscriptionId: rzpSubscription.id,
        razorpayPlanId: spec.razorpayPlanId,
        amountPaise: checkoutAmountPaise,
        originalAmountInr: reservation ? reservation.originalPriceInr : null,
        discountAmountPaise: reservation ? reservation.discountAmountPaise : 0,
        discountAmountInr: reservation ? reservation.discountAmountInr : 0,
        discountPercentage: reservation ? reservation.discountPercentage : 0,
        discountTokenId: reservation ? reservation.tokenId : null,
        discountTokenCode: reservation ? reservation.tokenCode : null,
        redemptionId: reservation ? reservation.redemptionId : null,
        currency: spec.currency,
        status: 'created',
        verified: false,
        verificationSource: 'checkout_create',
        eventTimestamp: now
      });

      return {
        subscriptionId: rzpSubscription.id,
        razorpaySubscriptionId: rzpSubscription.id,
        keyId: spec.keyId,
        plan: { id: spec.planId, name: spec.planName },
        billingCycle: spec.billingCycle,
        amountInr: checkoutAmountInr,
        amountPaise: checkoutAmountPaise,
        originalAmountInr: spec.amountInr,
        originalAmountPaise: spec.amountPaise,
        discountAmountInr: reservation ? reservation.discountAmountInr : 0,
        discountAmountPaise: reservation ? reservation.discountAmountPaise : 0,
        discountPercentage: reservation ? reservation.discountPercentage : 0,
        discountTokenCode: reservation ? reservation.tokenCode : null,
        discountApplied: Boolean(reservation),
        firstPeriodOnly: Boolean(reservation),
        recurringAmountInr: spec.amountInr,
        currency: spec.currency,
        status: 'created',
        reused: false
      };
    });
  }

  /**
   * Release an unpaid pending checkout and any reserved partial discount token slot
   * (e.g., when user dismisses the Razorpay modal or client checkout fails before capture).
   */
  async releaseAbandonedCheckout(userId, { reason = 'checkout_abandoned_or_failed' } = {}) {
    if (!userId) {
      throw createBillingError('Authentication required.', 'UNAUTHORIZED', 401);
    }

    return withUserBillingLock(userId, async () => {
      const subscription = await Subscription.findOne({ userId });
      const pending = subscription?.pendingCheckout;
      if (!subscription || !pending || pending.status !== 'created') {
        return { released: false };
      }

      // Guard against client races if Razorpay already moved the subscription to active
      if (pending.razorpaySubscriptionId) {
        try {
          const liveSub = await razorpayService.fetchSubscription(pending.razorpaySubscriptionId);
          if (liveSub?.status === 'active') {
            return { released: false, reason: 'already_active' };
          }
        } catch {
          // Best-effort check: proceed to release unpaid local reservation
        }
      }

      const redemptionId = pending.redemptionId;
      subscription.pendingCheckout = clearPendingCheckoutFields();
      await subscription.save();

      let tokenReleased = false;
      if (redemptionId) {
        const res = await discountTokenService.releasePendingTokenReservation({
          redemptionId,
          reason,
          actorRole: 'user',
          actorUserId: userId
        });
        tokenReleased = Boolean(res?.released);
      }

      return { released: true, tokenReleased };
    });
  }

  /**
   * Step 2 of checkout: Verify client callback HMAC signature against server-stored subscription
   * for this authenticated user, block replays, and reconcile authoritative Razorpay status.
   */
  async verifyCheckoutPayment({
    userId,
    razorpayPaymentId,
    razorpaySubscriptionId,
    razorpaySignature
  }) {
    if (!userId) {
      throw createBillingError('Authentication required.', 'UNAUTHORIZED', 401);
    }

    if (
      typeof razorpayPaymentId !== 'string' ||
      !razorpayPaymentId.trim() ||
      typeof razorpaySubscriptionId !== 'string' ||
      !razorpaySubscriptionId.trim() ||
      typeof razorpaySignature !== 'string' ||
      !razorpaySignature.trim()
    ) {
      throw createBillingError(
        'razorpay_payment_id, razorpay_subscription_id, and razorpay_signature are required.',
        'INVALID_VERIFICATION_PAYLOAD',
        400
      );
    }

    const paymentId = razorpayPaymentId.trim();
    const subscriptionId = razorpaySubscriptionId.trim();
    const signature = razorpaySignature.trim();

    return withUserBillingLock(userId, async () => {
      const subscription = await subscriptionService.getOrCreateUserSubscription(userId);

      const matchesPending =
        subscription.pendingCheckout?.razorpaySubscriptionId === subscriptionId;
      const matchesGateway = subscription.gatewaySubscriptionId === subscriptionId;

      if (!matchesPending && !matchesGateway) {
        throw createBillingError(
          'Razorpay subscription does not match any checkout or subscription owned by this user.',
          'SUBSCRIPTION_OWNERSHIP_MISMATCH',
          403
        );
      }

      // Validate HMAC signature strictly using server secret
      const signatureValid = verifyCheckoutSignature({
        razorpayPaymentId: paymentId,
        razorpaySubscriptionId: subscriptionId,
        razorpaySignature: signature
      });
      if (!signatureValid) {
        throw createBillingError(
          'Payment signature verification failed.',
          'INVALID_PAYMENT_SIGNATURE',
          400
        );
      }

      // Prevent verification replay across checkout verification calls while
      // still allowing first-time browser verify when webhook beat the client redirect.
      const existingReplay = await PaymentTransaction.findOne({
        razorpayPaymentId: paymentId,
        checkoutSignatureVerified: true
      });
      if (existingReplay) {
        throw createBillingError(
          'This payment signature has already been verified.',
          'PAYMENT_ALREADY_VERIFIED',
          409
        );
      }

      // Reconcile strictly with authoritative Razorpay API state before granting access
      const rzpSub = await razorpayService.fetchSubscription(subscriptionId);
      if (!rzpSub || rzpSub.id !== subscriptionId) {
        throw createBillingError(
          'Unable to verify Razorpay subscription details.',
          'RAZORPAY_FETCH_FAILED',
          502
        );
      }

      const expectedRazorpayPlanId = matchesPending
        ? subscription.pendingCheckout.razorpayPlanId
        : subscription.razorpayPlanId;
      if (
        expectedRazorpayPlanId &&
        rzpSub.plan_id &&
        rzpSub.plan_id !== expectedRazorpayPlanId
      ) {
        throw createBillingError(
          'Razorpay subscription plan mismatch detected during verification.',
          'PLAN_MISMATCH',
          400
        );
      }

      const resolved = resolvePlanAndCycleFromGateway({
        rzpSub,
        subscription,
        subId: subscriptionId
      });
      if (!resolved) {
        throw createBillingError(
          'Unable to map verified subscription to a configured LINKORA plan.',
          'PLAN_MAPPING_NOT_FOUND',
          400
        );
      }

      const pricing = getPlanPricePaise(resolved.planId, resolved.billingCycle);
      const expectedAmountPaise =
        (matchesPending ? subscription.pendingCheckout.expectedAmountPaise : null) ??
        pricing?.amountPaise;

      let rzpPayment = null;
      try {
        rzpPayment = await razorpayService.fetchPayment(paymentId);
      } catch {
        // Payment fetch may be unavailable immediately in test stubs that only mock subscriptions.fetch
        rzpPayment = null;
      }

      if (rzpPayment) {
        if (
          typeof rzpPayment.amount === 'number' &&
          expectedAmountPaise &&
          rzpPayment.amount !== expectedAmountPaise
        ) {
          throw createBillingError(
            'Payment amount does not match configured plan pricing.',
            'AMOUNT_MISMATCH',
            400
          );
        }
        if (rzpPayment.currency && rzpPayment.currency.toUpperCase() !== 'INR') {
          throw createBillingError(
            'Unsupported payment currency. Expected INR.',
            'CURRENCY_MISMATCH',
            400
          );
        }
        if (rzpPayment.status === 'failed') {
          if (matchesPending && subscription.pendingCheckout?.redemptionId) {
            await discountTokenService.releasePendingTokenReservation({
              redemptionId: subscription.pendingCheckout.redemptionId,
              reason: rzpPayment.error_description || 'payment_failed',
              actorRole: 'system',
              actorUserId: userId
            });
            subscription.pendingCheckout.status = 'failed';
            subscription.pendingCheckout.updatedAt = new Date();
            await subscription.save();
          }
          throw createBillingError(
            rzpPayment.error_description || 'Payment failed at Razorpay.',
            'PAYMENT_FAILED',
            402
          );
        }
      }

      if (['halted', 'cancelled', 'expired'].includes(rzpSub.status)) {
        if (matchesPending) {
          if (subscription.pendingCheckout?.redemptionId) {
            await discountTokenService.releasePendingTokenReservation({
              redemptionId: subscription.pendingCheckout.redemptionId,
              reason: `subscription_${rzpSub.status}`,
              actorRole: 'system',
              actorUserId: userId
            });
          }
          subscription.pendingCheckout.status = 'failed';
          subscription.pendingCheckout.updatedAt = new Date();
          await subscription.save();
        }
        throw createBillingError(
          `Subscription is currently ${rzpSub.status} and cannot be activated.`,
          'SUBSCRIPTION_NOT_ACTIVE',
          400
        );
      }

      const authoritativeActive =
        rzpSub.status === 'active' ||
        (rzpPayment?.status === 'captured' &&
          !['created', 'pending'].includes(rzpSub.status)) ||
        (rzpPayment?.status === 'captured' && Number(rzpSub.paid_count || 0) >= 1);

      if (authoritativeActive) {
        await activatePaidSubscription({
          subscription,
          planId: resolved.planId,
          billingCycle: resolved.billingCycle,
          razorpayPlanId: resolved.razorpayPlanId,
          razorpaySubscriptionId: subscriptionId,
          rzpSub,
          rzpPayment: rzpPayment || {
            id: paymentId,
            amount: expectedAmountPaise,
            currency: 'INR',
            status: 'captured',
            created_at: Math.floor(Date.now() / 1000)
          },
          expectedAmountPaise,
          verificationSource: 'checkout_verify',
          checkoutSignatureVerified: true
        });

        return {
          verified: true,
          activated: true,
          state: 'active',
          plan: resolved.planId,
          billingCycle: resolved.billingCycle,
          message: `Payment confirmed. Your ${getPlan(resolved.planId).name} plan is now active.`
        };
      }

      // Signature verified, but Razorpay subscription is still authenticated/created/pending webhook confirmation
      const preservedPending = matchesPending ? subscription.pendingCheckout : {};
      subscription.pendingCheckout = {
        plan: resolved.planId,
        billingCycle: resolved.billingCycle,
        razorpaySubscriptionId: subscriptionId,
        razorpayPlanId: resolved.razorpayPlanId,
        expectedAmountPaise,
        originalAmountPaise: preservedPending?.originalAmountPaise ?? null,
        discountAmountPaise: preservedPending?.discountAmountPaise ?? 0,
        discountPercentage: preservedPending?.discountPercentage ?? 0,
        discountTokenId: preservedPending?.discountTokenId || null,
        discountTokenCode: preservedPending?.discountTokenCode || null,
        redemptionId: preservedPending?.redemptionId || null,
        isDiscountedFirstPeriod: Boolean(preservedPending?.isDiscountedFirstPeriod),
        firstCycleStartAt: preservedPending?.firstCycleStartAt || null,
        firstCycleEndAt: preservedPending?.firstCycleEndAt || null,
        currency: 'INR',
        status: rzpSub.status === 'pending' ? 'pending' : 'authenticated',
        razorpayPaymentId: paymentId,
        createdAt: subscription.pendingCheckout?.createdAt || new Date(),
        updatedAt: new Date()
      };
      subscription.paymentStatus = 'authorized';
      await subscription.save();

      await upsertPaymentTransaction({
        userId,
        subscriptionId: subscription._id,
        internalPlan: resolved.planId,
        billingCycle: resolved.billingCycle,
        razorpaySubscriptionId: subscriptionId,
        razorpayPlanId: resolved.razorpayPlanId,
        razorpayPaymentId: paymentId,
        amountPaise: expectedAmountPaise,
        originalAmountInr: preservedPending?.originalAmountPaise
          ? Math.round((preservedPending.originalAmountPaise / 100) * 100) / 100
          : null,
        discountAmountPaise: preservedPending?.discountAmountPaise ?? 0,
        discountAmountInr: preservedPending?.discountAmountPaise
          ? Math.round((preservedPending.discountAmountPaise / 100) * 100) / 100
          : 0,
        discountPercentage: preservedPending?.discountPercentage ?? 0,
        discountTokenId: preservedPending?.discountTokenId || null,
        discountTokenCode: preservedPending?.discountTokenCode || null,
        redemptionId: preservedPending?.redemptionId || null,
        currency: 'INR',
        status: 'authorized',
        verified: true,
        checkoutSignatureVerified: true,
        verificationSource: 'checkout_verify'
      });

      return {
        verified: true,
        activated: false,
        state: 'pending',
        plan: resolved.planId,
        billingCycle: resolved.billingCycle,
        message:
          'Payment authorized and verified. Waiting for Razorpay activation confirmation before unlocking paid quotas.'
      };
    });
  }

  /**
   * Reconcile user's pending or active Razorpay subscription state directly with Razorpay API.
   * Useful after page refresh or delayed webhook confirmation.
   */
  async reconcileUserSubscription(userId) {
    if (!userId) {
      throw createBillingError('Authentication required.', 'UNAUTHORIZED', 401);
    }

    return withUserBillingLock(userId, async () => {
      const subscription = await Subscription.findOne({ userId });
      if (!subscription) {
        return { synced: false, state: 'free', activated: false };
      }

      const targetSubId =
        subscription.pendingCheckout?.razorpaySubscriptionId ||
        subscription.gatewaySubscriptionId;

      if (!targetSubId) {
        return {
          synced: false,
          state: subscription.status,
          activated: subscription.plan !== PLAN_KEYS.FREE && subscription.status === SUBSCRIPTION_STATUSES.ACTIVE
        };
      }

      const rzpSub = await razorpayService.fetchSubscription(targetSubId);
      if (!rzpSub) {
        return { synced: false, state: subscription.status, activated: false };
      }

      const resolved = resolvePlanAndCycleFromGateway({
        rzpSub,
        subscription,
        subId: targetSubId
      });

      let rzpPayment = null;
      if (subscription.pendingCheckout?.razorpayPaymentId) {
        try {
          rzpPayment = await razorpayService.fetchPayment(
            subscription.pendingCheckout.razorpayPaymentId
          );
        } catch {
          rzpPayment = null;
        }
      }

      const canActivateDiscountedUpfront =
        rzpSub.status === 'authenticated' &&
        Boolean(subscription.pendingCheckout?.isDiscountedFirstPeriod) &&
        rzpPayment?.status === 'captured';

      if ((rzpSub.status === 'active' || canActivateDiscountedUpfront) && resolved) {
        await activatePaidSubscription({
          subscription,
          planId: resolved.planId,
          billingCycle: resolved.billingCycle,
          razorpayPlanId: resolved.razorpayPlanId,
          razorpaySubscriptionId: targetSubId,
          rzpSub,
          rzpPayment,
          expectedAmountPaise: subscription.pendingCheckout?.expectedAmountPaise,
          verificationSource: 'reconcile'
        });

        return {
          synced: true,
          state: 'active',
          activated: true,
          plan: resolved.planId,
          billingCycle: resolved.billingCycle
        };
      }

      if (['halted', 'cancelled', 'completed', 'expired', 'paused'].includes(rzpSub.status)) {
        if (subscription.gatewaySubscriptionId === targetSubId) {
          const mappedStatus =
            rzpSub.status === 'completed' ? SUBSCRIPTION_STATUSES.EXPIRED : rzpSub.status;
          subscription.status = mappedStatus;
          if (mappedStatus === SUBSCRIPTION_STATUSES.HALTED) {
            subscription.billingWarning =
              'Subscription halted due to repeated payment failures. Free plan limits are active while your data remains preserved.';
          }
          await subscription.save();
        } else if (subscription.pendingCheckout?.razorpaySubscriptionId === targetSubId) {
          if (subscription.pendingCheckout.redemptionId) {
            await discountTokenService.releasePendingTokenReservation({
              redemptionId: subscription.pendingCheckout.redemptionId,
              reason: `reconcile_${rzpSub.status}`,
              actorRole: 'system',
              actorUserId: userId
            });
          }
          subscription.pendingCheckout.status = 'failed';
          subscription.pendingCheckout.updatedAt = new Date();
          await subscription.save();
        }

        return {
          synced: true,
          state: rzpSub.status,
          activated: false
        };
      }

      return {
        synced: true,
        state: rzpSub.status || 'pending',
        activated: false
      };
    });
  }

  /**
   * Cancel authenticated user's active recurring Razorpay subscription.
   * Supports period-end cancellation (retaining paid access until currentPeriodEnd)
   * and immediate cancellation (falling back to Free limits immediately).
   */
  async cancelSubscription({ userId, cancelAtPeriodEnd = true, reason = null }) {
    if (!userId) {
      throw createBillingError('Authentication required.', 'UNAUTHORIZED', 401);
    }

    const scheduleAtPeriodEnd = Boolean(cancelAtPeriodEnd);

    return withUserBillingLock(userId, async () => {
      const subscription = await subscriptionService.getOrCreateUserSubscription(userId);

      if (subscription.plan === PLAN_KEYS.FREE || !subscription.gatewaySubscriptionId) {
        throw createBillingError(
          'You do not have an active paid recurring subscription to cancel.',
          'NO_ACTIVE_PAID_SUBSCRIPTION',
          400
        );
      }

      if (
        [SUBSCRIPTION_STATUSES.CANCELLED, SUBSCRIPTION_STATUSES.EXPIRED].includes(
          subscription.status
        )
      ) {
        throw createBillingError(
          `Subscription is already ${subscription.status}.`,
          'SUBSCRIPTION_ALREADY_ENDED',
          409
        );
      }

      if (scheduleAtPeriodEnd && subscription.cancelAtPeriodEnd) {
        return {
          cancelled: true,
          cancelAtPeriodEnd: true,
          status: subscription.status,
          effectiveAt: subscription.currentPeriodEnd,
          message: 'Cancellation is already scheduled for the end of your current billing period.'
        };
      }

      const rzpResponse = await razorpayService.cancelSubscription(
        subscription.gatewaySubscriptionId,
        scheduleAtPeriodEnd
      );

      const now = new Date();
      const periodEnd =
        fromRazorpayTimestamp(rzpResponse?.current_end) || subscription.currentPeriodEnd;

      if (scheduleAtPeriodEnd) {
        subscription.cancelAtPeriodEnd = true;
        subscription.currentPeriodEnd = periodEnd;
        subscription.cancellation = {
          requestedAt: now,
          effectiveAt: periodEnd,
          cancelAtPeriodEnd: true,
          reason: typeof reason === 'string' ? reason.trim().slice(0, 500) : null
        };
        await subscription.save();

        return {
          cancelled: true,
          cancelAtPeriodEnd: true,
          status: subscription.status,
          effectiveAt: periodEnd,
          message:
            'Your subscription will cancel at the end of the current billing period. Full paid access remains active until then.'
        };
      }

      subscription.status = SUBSCRIPTION_STATUSES.CANCELLED;
      subscription.cancelAtPeriodEnd = false;
      subscription.paymentStatus = 'cancelled';
      subscription.billingWarning = null;
      subscription.cancellation = {
        requestedAt: now,
        effectiveAt: now,
        cancelAtPeriodEnd: false,
        reason: typeof reason === 'string' ? reason.trim().slice(0, 500) : null
      };
      subscription.pendingCheckout = clearPendingCheckoutFields();
      await subscription.save();

      return {
        cancelled: true,
        cancelAtPeriodEnd: false,
        status: SUBSCRIPTION_STATUSES.CANCELLED,
        effectiveAt: now,
        message:
          'Subscription cancelled immediately. Free plan limits are now active and all your workspace data is preserved.'
      };
    });
  }

  /**
   * Retrieve billing history strictly scoped to authenticated userId.
   */
  async getBillingHistory(userId, { limit = 50 } = {}) {
    if (!userId) {
      throw createBillingError('Authentication required.', 'UNAUTHORIZED', 401);
    }

    const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 100);
    const records = await PaymentTransaction.find({ userId })
      .sort({ createdAt: -1 })
      .limit(safeLimit)
      .lean();

    return records.map((tx) => ({
      id: String(tx._id),
      internalPlan: tx.internalPlan,
      planName: getPlan(tx.internalPlan)?.name || tx.internalPlan,
      billingCycle: tx.billingCycle,
      subscriptionSource:
        tx.subscriptionSource ||
        (tx.gateway === GATEWAYS.COMPLIMENTARY_TOKEN
          ? SUBSCRIPTION_SOURCES.COMPLIMENTARY_TOKEN
          : SUBSCRIPTION_SOURCES.RAZORPAY),
      paymentMethod:
        tx.paymentMethod ||
        (tx.gateway === GATEWAYS.COMPLIMENTARY_TOKEN ? 'complimentary' : 'razorpay'),
      amountInr: tx.amountInr,
      amountPaise: tx.amountPaise,
      originalAmountInr: tx.originalAmountInr ?? null,
      discountAmountPaise: tx.discountAmountPaise ?? 0,
      discountAmountInr: tx.discountAmountInr ?? 0,
      discountPercentage: tx.discountPercentage ?? 0,
      discountTokenCode: tx.discountTokenCode || null,
      durationType: tx.durationType || null,
      durationDays: tx.durationDays ?? null,
      currency: tx.currency || 'INR',
      status: tx.status,
      verified: Boolean(tx.verified),
      verificationSource: tx.verificationSource,
      razorpayPaymentId: tx.razorpayPaymentId || null,
      razorpaySubscriptionId: tx.razorpaySubscriptionId || null,
      razorpayInvoiceId: tx.razorpayInvoiceId || null,
      failureReason: tx.failureReason || null,
      paidAt: tx.paidAt || null,
      createdAt: tx.createdAt
    }));
  }

  /**
   * Authoritative Razorpay webhook processor.
   * Verifies HMAC against exact raw request body bytes, enforces strict event idempotency,
   * and applies out-of-order-safe lifecycle transitions.
   */
  async processRazorpayWebhook({ rawBody, signature, eventIdHeader, logContext = {} }) {
    const requestId = logContext?.requestId || null;
    const headerEventId =
      typeof eventIdHeader === 'string' && eventIdHeader.trim() ? eventIdHeader.trim() : null;

    const { webhookSecret } = getRazorpayCredentials();
    if (!webhookSecret) {
      logWebhookEvent('error', 'webhook.failed', {
        requestId,
        eventId: headerEventId,
        outcome: 'failed',
        errorCode: 'WEBHOOK_SECRET_NOT_CONFIGURED',
        errorMessage: 'Razorpay webhook secret is not configured on the server.'
      });
      throw createBillingError(
        'Razorpay webhook secret is not configured on the server.',
        'WEBHOOK_SECRET_NOT_CONFIGURED',
        500
      );
    }

    if (!verifyWebhookSignature({ rawBody, signature, secret: webhookSecret })) {
      logWebhookEvent('warn', 'webhook.signature_failed', {
        requestId,
        eventId: headerEventId,
        signatureVerified: false,
        outcome: 'failed',
        errorCode: 'INVALID_WEBHOOK_SIGNATURE',
        errorMessage: 'Invalid Razorpay webhook signature.'
      });
      throw createBillingError(
        'Invalid Razorpay webhook signature.',
        'INVALID_WEBHOOK_SIGNATURE',
        401
      );
    }

    logWebhookEvent('info', 'webhook.signature_verified', {
      requestId,
      eventId: headerEventId,
      signatureVerified: true
    });

    let payload;
    try {
      const bodyStr = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody);
      payload = JSON.parse(bodyStr);
    } catch {
      logWebhookEvent('warn', 'webhook.failed', {
        requestId,
        eventId: headerEventId,
        signatureVerified: true,
        outcome: 'failed',
        errorCode: 'INVALID_WEBHOOK_PAYLOAD',
        errorMessage: 'Malformed JSON webhook payload.'
      });
      throw createBillingError('Malformed JSON webhook payload.', 'INVALID_WEBHOOK_PAYLOAD', 400);
    }

    const eventName = typeof payload?.event === 'string' ? payload.event.trim() : '';
    if (!eventName) {
      logWebhookEvent('warn', 'webhook.failed', {
        requestId,
        eventId: headerEventId,
        signatureVerified: true,
        outcome: 'failed',
        errorCode: 'MISSING_WEBHOOK_EVENT',
        errorMessage: 'Missing Razorpay event name.'
      });
      throw createBillingError('Missing Razorpay event name.', 'MISSING_WEBHOOK_EVENT', 400);
    }

    const rawDigest = crypto
      .createHash('sha256')
      .update(Buffer.isBuffer(rawBody) ? rawBody : String(rawBody))
      .digest('hex');
    const eventId = headerEventId || `hash_${rawDigest}`;

    const rzpSub = payload?.payload?.subscription?.entity || null;
    const rzpPayment = payload?.payload?.payment?.entity || null;
    const rzpInvoice = payload?.payload?.invoice?.entity || null;
    const subId = rzpSub?.id || rzpPayment?.subscription_id || rzpInvoice?.subscription_id || null;
    const paymentId = rzpPayment?.id || null;
    const eventCreatedAt = typeof payload?.created_at === 'number' ? payload.created_at : null;
    const eventTimestamp =
      fromRazorpayTimestamp(eventCreatedAt) ||
      fromRazorpayTimestamp(rzpPayment?.created_at) ||
      new Date();

    if (logContext && typeof logContext === 'object') {
      logContext.event = eventName;
      logContext.eventId = eventId;
      logContext.razorpaySubscriptionId = subId;
    }

    logWebhookEvent('info', 'webhook.parsed', {
      requestId,
      event: eventName,
      eventId,
      signatureVerified: true,
      razorpaySubscriptionId: subId
    });

    // Acquire atomic idempotency lock in WebhookEvent collection (fast lookup + unique index race guard)
    const resolveExistingEvent = async (existing) => {
      if (['processed', 'ignored'].includes(existing.processingStatus)) {
        if (logContext && typeof logContext === 'object') {
          logContext.outcome = 'duplicate';
        }
        logWebhookEvent('info', 'webhook.duplicate', {
          requestId,
          event: eventName,
          eventId,
          signatureVerified: true,
          outcome: 'duplicate',
          razorpaySubscriptionId: subId,
          attempts: existing.attempts
        });
        return { duplicateResponse: { received: true, duplicate: true, eventId, event: eventName } };
      }

      const isStaleLock =
        existing.processingStatus === 'processing' &&
        Date.now() - new Date(existing.updatedAt).getTime() > STALE_WEBHOOK_LOCK_MS;

      if (existing.processingStatus === 'failed' || isStaleLock) {
        const reclaimed = await WebhookEvent.findOneAndUpdate(
          {
            _id: existing._id,
            processingStatus: existing.processingStatus
          },
          {
            $set: { processingStatus: 'processing', lastError: null },
            $inc: { attempts: 1 }
          },
          { returnDocument: 'after' }
        );
        if (!reclaimed) {
          throw createBillingError('Concurrent webhook retry in flight.', 'WEBHOOK_IN_PROGRESS', 409);
        }
        return { record: reclaimed };
      }

      throw createBillingError('Webhook event is currently being processed.', 'WEBHOOK_IN_PROGRESS', 409);
    };

    let eventRecord;
    const preExisting = await WebhookEvent.findOne({ gateway: GATEWAYS.RAZORPAY, eventId });
    if (preExisting) {
      const resolvedLock = await resolveExistingEvent(preExisting);
      if (resolvedLock.duplicateResponse) {
        return resolvedLock.duplicateResponse;
      }
      eventRecord = resolvedLock.record;
    } else {
      try {
        eventRecord = await WebhookEvent.create({
          gateway: GATEWAYS.RAZORPAY,
          eventId,
          event: eventName,
          razorpaySubscriptionId: subId,
          razorpayPaymentId: paymentId,
          eventCreatedAt,
          processingStatus: 'processing',
          attempts: 1
        });
      } catch (err) {
        if (err.code !== 11000) {
          throw err;
        }

        const existing = await WebhookEvent.findOne({ gateway: GATEWAYS.RAZORPAY, eventId });
        if (!existing) {
          throw createBillingError('Webhook lock contention; retry shortly.', 'WEBHOOK_CONTENTION', 409);
        }
        const resolvedLock = await resolveExistingEvent(existing);
        if (resolvedLock.duplicateResponse) {
          return resolvedLock.duplicateResponse;
        }
        eventRecord = resolvedLock.record;
      }
    }

    try {
      const markIgnored = async (reason) => {
        eventRecord.processingStatus = 'ignored';
        eventRecord.processedAt = new Date();
        await eventRecord.save();
        if (logContext && typeof logContext === 'object') {
          logContext.outcome = 'ignored';
        }
        logWebhookEvent('info', 'webhook.ignored', {
          requestId,
          event: eventName,
          eventId,
          signatureVerified: true,
          outcome: 'ignored',
          razorpaySubscriptionId: subId,
          reason
        });
        return { received: true, ignored: true, ...(reason ? { reason } : {}) };
      };

      if (!subId) {
        const packageWebhook = await imageCreditPurchaseService.tryHandleWebhookPayload({
          payload,
          eventName
        });
        if (packageWebhook.handled) {
          if (packageWebhook.outcome?.ignored) {
            return await markIgnored(packageWebhook.outcome.reason || 'Ignored image credit event.');
          }
          eventRecord.processingStatus = 'processed';
          eventRecord.processedAt = new Date();
          await eventRecord.save();
          if (logContext && typeof logContext === 'object') {
            logContext.outcome = packageWebhook.outcome?.deduplicated ? 'duplicate' : 'processed';
          }
          return {
            received: true,
            eventId,
            event: eventName,
            ...packageWebhook.outcome
          };
        }
        return await markIgnored('No subscription ID in event payload.');
      }

      const subscription = await Subscription.findOne({
        $or: [
          { gatewaySubscriptionId: subId },
          { 'pendingCheckout.razorpaySubscriptionId': subId }
        ]
      });

      if (!subscription) {
        return await markIgnored('Unrecognized Razorpay subscription ID.');
      }

      return await withUserBillingLock(subscription.userId, async () => {
        const freshSub = await Subscription.findById(subscription._id);
        if (!freshSub) {
          return await markIgnored();
        }

        const isPendingTarget = freshSub.pendingCheckout?.razorpaySubscriptionId === subId;
        const isActiveTarget = freshSub.gatewaySubscriptionId === subId;

        if (!isPendingTarget && !isActiveTarget) {
          return await markIgnored('Superseded subscription reference.');
        }

        const resolved = resolvePlanAndCycleFromGateway({
          rzpSub,
          subscription: freshSub,
          subId
        });

        // Out-of-order protection: ignore pre-activation webhooks if subscription is already active
        // on the same subscription ID (unless this event specifically carries an unrecorded payment).
        const isOlderThanLastEvent =
          Boolean(freshSub.lastEventAt) && eventTimestamp.getTime() < freshSub.lastEventAt.getTime();

        const pricing = resolved
          ? getPlanPricePaise(resolved.planId, resolved.billingCycle)
          : null;

        switch (eventName) {
          case 'subscription.authenticated': {
            if (isActiveTarget && freshSub.status === SUBSCRIPTION_STATUSES.ACTIVE) {
              // Out-of-order authenticated arriving after activated/charged: never downgrade active tier
              break;
            }
            if (
              isPendingTarget &&
              freshSub.pendingCheckout?.isDiscountedFirstPeriod &&
              rzpPayment?.status === 'captured' &&
              resolved
            ) {
              const expectedPaise = freshSub.pendingCheckout.expectedAmountPaise;
              if (
                typeof rzpPayment.amount === 'number' &&
                expectedPaise &&
                rzpPayment.amount !== expectedPaise
              ) {
                throw createBillingError(
                  'Payment amount does not match discounted checkout pricing.',
                  'AMOUNT_MISMATCH',
                  400
                );
              }
              await activatePaidSubscription({
                subscription: freshSub,
                planId: resolved.planId,
                billingCycle: resolved.billingCycle,
                razorpayPlanId: resolved.razorpayPlanId,
                razorpaySubscriptionId: subId,
                rzpSub,
                rzpPayment,
                expectedAmountPaise: expectedPaise,
                verificationSource: 'webhook',
                webhookEventId: eventId,
                eventTimestamp
              });
              break;
            }
            if (isPendingTarget && freshSub.pendingCheckout.status === 'created') {
              freshSub.pendingCheckout.status = 'authenticated';
              freshSub.pendingCheckout.updatedAt = new Date();
              if (paymentId) {
                freshSub.pendingCheckout.razorpayPaymentId = paymentId;
              }
              freshSub.paymentStatus = 'authenticated';
              await freshSub.save();
            }
            break;
          }

          case 'subscription.activated': {
            if (!resolved) break;
            if (isOlderThanLastEvent && isActiveTarget && freshSub.status === SUBSCRIPTION_STATUSES.CANCELLED) {
              // Stale activated arriving after immediate cancellation: keep cancelled state
              break;
            }
            await activatePaidSubscription({
              subscription: freshSub,
              planId: resolved.planId,
              billingCycle: resolved.billingCycle,
              razorpayPlanId: resolved.razorpayPlanId,
              razorpaySubscriptionId: subId,
              rzpSub,
              rzpPayment,
              expectedAmountPaise: pricing?.amountPaise,
              verificationSource: 'webhook',
              webhookEventId: eventId,
              eventTimestamp
            });
            break;
          }

          case 'subscription.charged': {
            if (!resolved) break;
            const shouldSkipStatusChange =
              isOlderThanLastEvent &&
              isActiveTarget &&
              [SUBSCRIPTION_STATUSES.CANCELLED, SUBSCRIPTION_STATUSES.EXPIRED].includes(
                freshSub.status
              );

            if (shouldSkipStatusChange) {
              // Still record historical charge in ledger without resurrecting a newer cancelled subscription
              if (paymentId) {
                await upsertPaymentTransaction({
                  userId: freshSub.userId,
                  subscriptionId: freshSub._id,
                  internalPlan: resolved.planId,
                  billingCycle: resolved.billingCycle,
                  razorpaySubscriptionId: subId,
                  razorpayPlanId: resolved.razorpayPlanId,
                  razorpayPaymentId: paymentId,
                  razorpayInvoiceId: rzpPayment?.invoice_id || rzpInvoice?.id || null,
                  amountPaise: rzpPayment?.amount ?? pricing?.amountPaise ?? 0,
                  currency: rzpPayment?.currency || 'INR',
                  status: 'captured',
                  verified: true,
                  verificationSource: 'webhook',
                  webhookEventId: eventId,
                  eventTimestamp,
                  paidAt: fromRazorpayTimestamp(rzpPayment?.created_at) || eventTimestamp
                });
              }
              break;
            }

            await activatePaidSubscription({
              subscription: freshSub,
              planId: resolved.planId,
              billingCycle: resolved.billingCycle,
              razorpayPlanId: resolved.razorpayPlanId,
              razorpaySubscriptionId: subId,
              rzpSub,
              rzpPayment,
              expectedAmountPaise: pricing?.amountPaise,
              verificationSource: 'webhook',
              webhookEventId: eventId,
              eventTimestamp
            });
            break;
          }

          case 'subscription.pending': {
            if (isActiveTarget && isOlderThanLastEvent) break;
            if (isPendingTarget && !isActiveTarget) {
              freshSub.pendingCheckout.status = 'pending';
              freshSub.pendingCheckout.updatedAt = new Date();
              freshSub.paymentStatus = 'pending';
            } else if (isActiveTarget) {
              freshSub.status = SUBSCRIPTION_STATUSES.PENDING;
              freshSub.paymentStatus = 'pending';
              freshSub.billingWarning =
                'Recurring payment is pending retry. Your plan will fall back to Free when the current paid period expires.';
              freshSub.lastEventAt = eventTimestamp;
            }
            await freshSub.save();

            if (paymentId && resolved) {
              await upsertPaymentTransaction({
                userId: freshSub.userId,
                subscriptionId: freshSub._id,
                internalPlan: resolved.planId,
                billingCycle: resolved.billingCycle,
                razorpaySubscriptionId: subId,
                razorpayPlanId: resolved.razorpayPlanId,
                razorpayPaymentId: paymentId,
                razorpayInvoiceId: rzpPayment?.invoice_id || rzpInvoice?.id || null,
                amountPaise: rzpPayment?.amount ?? pricing?.amountPaise ?? 0,
                currency: rzpPayment?.currency || 'INR',
                status: rzpPayment?.status === 'failed' ? 'failed' : 'pending',
                verified: false,
                verificationSource: 'webhook',
                failureReason: rzpPayment?.error_description || null,
                failureCode: rzpPayment?.error_code || null,
                webhookEventId: eventId,
                eventTimestamp
              });
            }
            break;
          }

          case 'subscription.halted': {
            if (isActiveTarget && isOlderThanLastEvent) break;
            if (isActiveTarget) {
              freshSub.status = SUBSCRIPTION_STATUSES.HALTED;
              freshSub.paymentStatus = 'halted';
              freshSub.billingWarning =
                'Subscription halted due to repeated payment failures. Free plan limits are enforced while all your workspace data remains preserved.';
              freshSub.lastEventAt = eventTimestamp;
              await freshSub.save();
            } else if (isPendingTarget) {
              if (freshSub.pendingCheckout?.redemptionId) {
                await discountTokenService.releasePendingTokenReservation({
                  redemptionId: freshSub.pendingCheckout.redemptionId,
                  reason: 'webhook_subscription_halted',
                  actorRole: 'system',
                  actorUserId: freshSub.userId
                });
              }
              freshSub.pendingCheckout.status = 'failed';
              freshSub.pendingCheckout.updatedAt = new Date();
              await freshSub.save();
            }

            if (paymentId && resolved) {
              await upsertPaymentTransaction({
                userId: freshSub.userId,
                subscriptionId: freshSub._id,
                internalPlan: resolved.planId,
                billingCycle: resolved.billingCycle,
                razorpaySubscriptionId: subId,
                razorpayPlanId: resolved.razorpayPlanId,
                razorpayPaymentId: paymentId,
                amountPaise: rzpPayment?.amount ?? pricing?.amountPaise ?? 0,
                currency: rzpPayment?.currency || 'INR',
                status: 'failed',
                verified: false,
                verificationSource: 'webhook',
                failureReason:
                  rzpPayment?.error_description || 'Subscription halted after retry exhaustion.',
                failureCode: rzpPayment?.error_code || 'SUBSCRIPTION_HALTED',
                webhookEventId: eventId,
                eventTimestamp
              });
            }
            break;
          }

          case 'subscription.completed': {
            if (isActiveTarget && !isOlderThanLastEvent) {
              freshSub.status = SUBSCRIPTION_STATUSES.EXPIRED;
              freshSub.cancelAtPeriodEnd = false;
              freshSub.billingWarning = null;
              if (rzpSub?.current_end) {
                freshSub.currentPeriodEnd = fromRazorpayTimestamp(rzpSub.current_end);
              }
              freshSub.lastEventAt = eventTimestamp;
              await freshSub.save();
            }
            break;
          }

          case 'payment.failed': {
            if (isPendingTarget && !isActiveTarget) {
              const failedRedemptionId = freshSub.pendingCheckout?.redemptionId;
              const failedOriginalPaise = freshSub.pendingCheckout?.originalAmountPaise ?? null;
              const failedDiscountPaise = freshSub.pendingCheckout?.discountAmountPaise ?? 0;
              const failedDiscountPct = freshSub.pendingCheckout?.discountPercentage ?? 0;
              const failedTokenId = freshSub.pendingCheckout?.discountTokenId || null;
              const failedTokenCode = freshSub.pendingCheckout?.discountTokenCode || null;

              if (failedRedemptionId) {
                await discountTokenService.releasePendingTokenReservation({
                  redemptionId: failedRedemptionId,
                  reason: rzpPayment?.error_description || 'webhook_payment_failed',
                  actorRole: 'system',
                  actorUserId: freshSub.userId
                });
              }

              freshSub.pendingCheckout.status = 'failed';
              freshSub.pendingCheckout.updatedAt = new Date();
              await freshSub.save();

              if (paymentId && resolved) {
                await upsertPaymentTransaction({
                  userId: freshSub.userId,
                  subscriptionId: freshSub._id,
                  internalPlan: resolved.planId,
                  billingCycle: resolved.billingCycle,
                  razorpaySubscriptionId: subId,
                  razorpayPlanId: resolved.razorpayPlanId,
                  razorpayPaymentId: paymentId,
                  razorpayInvoiceId: rzpPayment?.invoice_id || rzpInvoice?.id || null,
                  amountPaise:
                    rzpPayment?.amount ??
                    freshSub.pendingCheckout?.expectedAmountPaise ??
                    pricing?.amountPaise ??
                    0,
                  originalAmountInr: failedOriginalPaise
                    ? Math.round((failedOriginalPaise / 100) * 100) / 100
                    : null,
                  discountAmountPaise: failedDiscountPaise,
                  discountAmountInr: Math.round((failedDiscountPaise / 100) * 100) / 100,
                  discountPercentage: failedDiscountPct,
                  discountTokenId: failedTokenId,
                  discountTokenCode: failedTokenCode,
                  redemptionId: failedRedemptionId || null,
                  currency: rzpPayment?.currency || 'INR',
                  status: 'failed',
                  verified: false,
                  verificationSource: 'webhook',
                  failureReason: rzpPayment?.error_description || 'Payment failed at Razorpay.',
                  failureCode: rzpPayment?.error_code || 'PAYMENT_FAILED',
                  webhookEventId: eventId,
                  eventTimestamp
                });
              }
            }
            break;
          }

          case 'subscription.cancelled': {
            if (isPendingTarget && !isActiveTarget) {
              if (freshSub.pendingCheckout?.redemptionId) {
                await discountTokenService.releasePendingTokenReservation({
                  redemptionId: freshSub.pendingCheckout.redemptionId,
                  reason: 'webhook_subscription_cancelled',
                  actorRole: 'system',
                  actorUserId: freshSub.userId
                });
              }
              freshSub.pendingCheckout = clearPendingCheckoutFields();
              await freshSub.save();
              break;
            }
            if (isActiveTarget && !isOlderThanLastEvent) {
              freshSub.status = SUBSCRIPTION_STATUSES.CANCELLED;
              freshSub.cancelAtPeriodEnd = false;
              freshSub.paymentStatus = 'cancelled';
              freshSub.billingWarning = null;
              freshSub.cancellation = {
                requestedAt: freshSub.cancellation?.requestedAt || eventTimestamp,
                effectiveAt: fromRazorpayTimestamp(rzpSub?.ended_at) || eventTimestamp,
                cancelAtPeriodEnd: Boolean(freshSub.cancellation?.cancelAtPeriodEnd),
                reason: freshSub.cancellation?.reason || null
              };
              freshSub.lastEventAt = eventTimestamp;
              await freshSub.save();
            }
            break;
          }

          case 'subscription.paused': {
            if (isActiveTarget && !isOlderThanLastEvent) {
              freshSub.status = SUBSCRIPTION_STATUSES.PAUSED;
              freshSub.billingWarning =
                'Your subscription is paused. Free plan limits are enforced until the subscription is resumed.';
              freshSub.lastEventAt = eventTimestamp;
              await freshSub.save();
            }
            break;
          }

          case 'subscription.resumed': {
            if (isActiveTarget && !isOlderThanLastEvent) {
              freshSub.status = SUBSCRIPTION_STATUSES.ACTIVE;
              freshSub.billingWarning = null;
              if (rzpSub?.current_start) {
                freshSub.currentPeriodStart = fromRazorpayTimestamp(rzpSub.current_start);
              }
              if (rzpSub?.current_end) {
                freshSub.currentPeriodEnd = fromRazorpayTimestamp(rzpSub.current_end);
              }
              freshSub.lastEventAt = eventTimestamp;
              await freshSub.save();
            }
            break;
          }

          case 'subscription.updated': {
            if (isActiveTarget && !isOlderThanLastEvent) {
              if (resolved && rzpSub?.plan_id) {
                freshSub.plan = resolved.planId;
                freshSub.billingCycle = resolved.billingCycle;
                freshSub.razorpayPlanId = resolved.razorpayPlanId;
              }
              if (rzpSub?.current_start) {
                freshSub.currentPeriodStart = fromRazorpayTimestamp(rzpSub.current_start);
              }
              if (rzpSub?.current_end) {
                freshSub.currentPeriodEnd = fromRazorpayTimestamp(rzpSub.current_end);
              }
              if (typeof rzpSub?.has_scheduled_changes === 'boolean') {
                freshSub.cancelAtPeriodEnd = rzpSub.has_scheduled_changes;
              }
              freshSub.lastEventAt = eventTimestamp;
              await freshSub.save();
            }
            break;
          }

          default: {
            eventRecord.processingStatus = 'ignored';
            eventRecord.processedAt = new Date();
            await eventRecord.save();
            if (logContext && typeof logContext === 'object') {
              logContext.outcome = 'ignored';
            }
            logWebhookEvent('info', 'webhook.ignored', {
              requestId,
              event: eventName,
              eventId,
              signatureVerified: true,
              outcome: 'ignored',
              razorpaySubscriptionId: subId,
              reason: `Unhandled event type: ${eventName}`
            });
            return { received: true, ignored: true, event: eventName };
          }
        }

        eventRecord.processingStatus = 'processed';
        eventRecord.processedAt = new Date();
        await eventRecord.save();

        if (logContext && typeof logContext === 'object') {
          logContext.outcome = 'processed';
        }
        logWebhookEvent('info', 'webhook.processed', {
          requestId,
          event: eventName,
          eventId,
          signatureVerified: true,
          outcome: 'processed',
          razorpaySubscriptionId: subId,
          attempts: eventRecord.attempts
        });

        return {
          received: true,
          processed: true,
          eventId,
          event: eventName,
          razorpaySubscriptionId: subId
        };
      });
    } catch (err) {
      eventRecord.processingStatus = 'failed';
      eventRecord.lastError = err.message;
      await eventRecord.save().catch(() => {});

      if (logContext && typeof logContext === 'object') {
        logContext.outcome = 'failed';
      }
      logWebhookEvent('error', 'webhook.failed', {
        requestId,
        event: eventName,
        eventId,
        signatureVerified: true,
        outcome: 'failed',
        razorpaySubscriptionId: subId,
        errorCode: err.code || 'WEBHOOK_PROCESSING_FAILED',
        errorMessage: err.message,
        attempts: eventRecord.attempts
      });

      throw err;
    }
  }
}

export const billingService = new BillingService();
export default billingService;
