import mongoose from 'mongoose';
import OutreachEmail from '../../models/OutreachEmail.js';

/**
 * Determine whether a Gmail send result or error represents an ambiguous delivery outcome
 * (the HTTP request may have reached Gmail and delivered the message even without a confirmed receipt).
 */
export function isAmbiguousGmailOutcome(resultOrErr) {
  if (!resultOrErr) return true;

  if (!(resultOrErr instanceof Error)) {
    if (
      resultOrErr.ambiguous === true ||
      resultOrErr.uncertain === true ||
      resultOrErr.status === 'ambiguous'
    ) {
      return true;
    }
    if (!resultOrErr.messageId && !resultOrErr.success) {
      return true;
    }
    return false;
  }

  const err = resultOrErr;
  const code = err.code;
  const status = err.status || err.response?.status;

  if (err.ambiguous === true || code === 'AMBIGUOUS_DELIVERY') {
    return true;
  }
  if (
    ['ETIMEDOUT', 'ESOCKETTIMEDOUT', 'ECONNRESET', 'EPIPE', 'UND_ERR_BODY_TIMEOUT'].includes(
      code
    )
  ) {
    return true;
  }
  if (status === 504 || code === 504) {
    return true;
  }
  if (/socket hang up|ambiguous|uncertain/i.test(err.message || '')) {
    return true;
  }
  return false;
}

/**
 * Determine whether a queue worker send failure is permanent/non-retryable before delivery.
 */
export function isPermanentSendFailure(err) {
  if (!err) return false;
  const status = err.status || err.response?.status;
  const code = err.code;
  return (
    status === 400 ||
    status === 401 ||
    status === 403 ||
    status === 404 ||
    code === 'GMAIL_REVOKED' ||
    code === 'GMAIL_NOT_CONNECTED' ||
    code === 'EMAIL_NOT_CONNECTED' ||
    code === 'TOKEN_EXPIRED' ||
    code === 'INVALID_RECIPIENT'
  );
}

/**
 * Build sparse active-send lock key to stop simultaneous multi-request duplicate sends.
 */
export function buildActiveRecipientLockKey({ userId, campaignId, prospectId, recipientEmail }) {
  const email = (recipientEmail || '').trim().toLowerCase();
  return `${userId}:${campaignId || 'none'}:${prospectId || 'none'}:${email}`;
}

/**
 * Safely persist a confirmed Gmail delivery (`status: 'sent'`, `quotaStatus: 'consumed'`).
 * Never marks the email failed or triggers quota refund if MongoDB fails after Gmail delivery.
 */
export async function persistConfirmedGmailDelivery({
  outreachRecord,
  sendResult,
  processingToken = null
}) {
  const now = new Date();
  const isLiveMongo = mongoose.connection?.readyState === 1;

  outreachRecord.status = 'sent';
  outreachRecord.sentAt = now;
  outreachRecord.gmailDeliveredAt = outreachRecord.gmailDeliveredAt || now;
  outreachRecord.gmailMessageId = sendResult.messageId || outreachRecord.gmailMessageId || null;
  outreachRecord.gmailThreadId = sendResult.threadId || outreachRecord.gmailThreadId || null;
  outreachRecord.errorMessage = '';
  outreachRecord.deliveryAmbiguityReason = '';
  outreachRecord.quotaStatus = 'consumed';
  outreachRecord.quotaRefundedAt = null;
  outreachRecord.refundToken = null;
  outreachRecord.refundClaimedAt = null;
  outreachRecord.processingToken = null;
  outreachRecord.processingExpiresAt = null;
  outreachRecord.activeLockKey = undefined;

  try {
    if (isLiveMongo && processingToken) {
      const updated = await OutreachEmail.findOneAndUpdate(
        {
          _id: outreachRecord._id,
          processingToken
        },
        {
          $set: {
            status: 'sent',
            sentAt: now,
            gmailDeliveredAt: outreachRecord.gmailDeliveredAt,
            gmailMessageId: outreachRecord.gmailMessageId,
            gmailThreadId: outreachRecord.gmailThreadId,
            errorMessage: '',
            deliveryAmbiguityReason: '',
            quotaStatus: 'consumed',
            quotaRefundedAt: null,
            refundToken: null,
            refundClaimedAt: null,
            processingToken: null,
            processingExpiresAt: null
          },
          $unset: { activeLockKey: 1 }
        },
        { returnDocument: 'after' }
      );
      if (updated) {
        return { persisted: true, record: updated, dbError: null };
      }
      // If findOneAndUpdate missed (e.g. direct non-tokenized doc or already reconciled), try save/update
    }

    await outreachRecord.save();
    return { persisted: true, record: outreachRecord, dbError: null };
  } catch (saveErr) {
    // Fallback direct atomic updateOne so post-send errors never erase delivery truth
    if (isLiveMongo && outreachRecord._id) {
      try {
        await OutreachEmail.updateOne(
          { _id: outreachRecord._id },
          {
            $set: {
              status: 'sent',
              sentAt: now,
              gmailDeliveredAt: outreachRecord.gmailDeliveredAt,
              gmailMessageId: outreachRecord.gmailMessageId,
              gmailThreadId: outreachRecord.gmailThreadId,
              errorMessage: '',
              deliveryAmbiguityReason: '',
              quotaStatus: 'consumed',
              quotaRefundedAt: null,
              refundToken: null,
              refundClaimedAt: null,
              processingToken: null,
              processingExpiresAt: null
            },
            $unset: { activeLockKey: 1 }
          }
        );
        return { persisted: true, record: outreachRecord, dbError: null };
      } catch (fallbackErr) {
        console.error(
          '[EMAIL_POST_SEND_DB_FAILURE] Gmail delivered email, but MongoDB confirmation persistence failed. Quota remains consumed; manual/background reconciliation required:',
          {
            outreachEmailId: outreachRecord._id?.toString?.() || outreachRecord._id,
            userId: outreachRecord.userId?.toString?.() || outreachRecord.userId,
            recipientEmail: outreachRecord.recipientEmail,
            gmailMessageId: outreachRecord.gmailMessageId,
            gmailThreadId: outreachRecord.gmailThreadId,
            error: fallbackErr.message
          }
        );
        return { persisted: false, record: outreachRecord, dbError: fallbackErr };
      }
    }

    console.error(
      '[EMAIL_POST_SEND_DB_FAILURE] Gmail delivered email, but MongoDB save failed. Quota remains consumed:',
      {
        outreachEmailId: outreachRecord._id?.toString?.() || outreachRecord._id,
        recipientEmail: outreachRecord.recipientEmail,
        gmailMessageId: outreachRecord.gmailMessageId,
        error: saveErr.message
      }
    );
    return { persisted: false, record: outreachRecord, dbError: saveErr };
  }
}
