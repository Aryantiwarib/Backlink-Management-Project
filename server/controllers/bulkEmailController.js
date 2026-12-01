import crypto from 'crypto';
import mongoose from 'mongoose';
import Website from '../models/Website.js';
import Campaign from '../models/Campaign.js';
import OutreachEmail, { OUTREACH_PROCESSING_LEASE_MS } from '../models/OutreachEmail.js';
import EmailSendBatch from '../models/EmailSendBatch.js';
import { emailQueueService } from '../services/email/emailQueueService.js';
import {
  generateCommonTemplate,
  modifyCommonTemplate,
  personalizeForProspect,
  sendBulkEmails,
  retrySingleEmail,
  BULK_EMAIL_PURPOSES,
  BULK_EMAIL_TONES,
  BULK_EMAIL_LENGTHS
} from '../services/bulkEmailService.js';
import { usageService } from '../services/usageService.js';

/**
 * Generate ONE common outreach email template with dynamic placeholders
 * POST /api/outreach/bulk/template/generate
 */
export async function generateTemplate(req, res, next) {
  try {
    const userId = req.user._id;
    let {
      purpose = 'Backlink Request',
      tone = 'Professional',
      length = 'Medium',
      customInstructions = '',
      websiteId,
      campaignId,
      senderName = '',
      campaignType = '',
      campaignDescription = '',
      niche = '',
      targetKeywords = []
    } = req.body;

    // Resolve user website domain if websiteId provided
    let yourWebsite = '';
    if (websiteId) {
      const website = await Website.findOne({ _id: websiteId, userId });
      if (website) {
        yourWebsite = website.domain || website.name || '';
      }
    }

    let campaignName = '';
    if (campaignId) {
      const campaign = await Campaign.findOne({ _id: campaignId, userId });
      if (campaign) {
        campaignName = campaign.name || '';
        if (!campaignType) campaignType = campaign.campaignType || '';
        if (!campaignDescription) campaignDescription = campaign.description || campaign.objective || '';
        if (!niche) niche = campaign.niche || '';
        if ((!targetKeywords || targetKeywords.length === 0) && (campaign.primaryKeywords || campaign.additionalKeywords)) {
          targetKeywords = [
            ...(campaign.primaryKeywords || []),
            ...(campaign.additionalKeywords || [])
          ];
        }

        // If purpose was left as default and campaign has a specific type, adapt purpose
        if (purpose === 'Backlink Request' && campaign.campaignType) {
          purpose = campaign.campaignType;
        }

        if (!yourWebsite && campaign.websiteId) {
          const w = await Website.findOne({ _id: campaign.websiteId, userId });
          if (w) yourWebsite = w.domain || w.name || '';
        }
      }
    }

    // Validate inputs
    if (purpose && !BULK_EMAIL_PURPOSES.includes(purpose)) {
      return res.status(400).json({
        success: false,
        message: `Invalid email purpose: "${purpose}". Allowed: ${BULK_EMAIL_PURPOSES.join(', ')}`
      });
    }

    if (tone && !BULK_EMAIL_TONES.includes(tone)) {
      return res.status(400).json({
        success: false,
        message: `Invalid tone: "${tone}". Allowed: ${BULK_EMAIL_TONES.join(', ')}`
      });
    }

    if (length && !BULK_EMAIL_LENGTHS.includes(length)) {
      return res.status(400).json({
        success: false,
        message: `Invalid length: "${length}". Allowed: ${BULK_EMAIL_LENGTHS.join(', ')}`
      });
    }

    // Reserve 1 AI Email Generation quota
    const reservation = await usageService.reserveUsage(userId, 'aiEmailGenerations', 1);
    if (!reservation.allowed) {
      return res.status(403).json(reservation);
    }

    let template;
    try {
      template = await generateCommonTemplate({
        purpose,
        tone,
        length,
        customInstructions,
        yourWebsite,
        senderName,
        campaignName,
        campaignType,
        campaignDescription,
        niche,
        targetKeywords
      });
    } catch (genErr) {
      // Rollback quota on failure
      try {
        await usageService.releaseUsage(userId, 'aiEmailGenerations', 1);
      } catch (_) {}
      throw genErr;
    }

    return res.status(200).json({
      success: true,
      template,
      metadata: {
        purpose,
        campaignType,
        tone,
        length,
        yourWebsite,
        campaignName,
        niche,
        targetKeywords
      }
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Modify existing common email template (shorter, longer, tone, CTA, custom prompt)
 * POST /api/outreach/bulk/template/modify
 */
export async function modifyTemplate(req, res, next) {
  try {
    const userId = req.user._id;
    const {
      subject,
      body,
      action = 'Make Shorter',
      tone = '',
      customInstructions = '',
      websiteId,
      senderName = ''
    } = req.body;

    if (!subject || !body) {
      return res.status(400).json({
        success: false,
        message: 'Original subject and body are required to modify the common template.'
      });
    }

    let yourWebsite = '';
    if (websiteId) {
      const website = await Website.findOne({ _id: websiteId, userId });
      if (website) yourWebsite = website.domain || '';
    }

    const template = await modifyCommonTemplate({
      subject,
      body,
      action,
      tone,
      customInstructions,
      yourWebsite,
      senderName
    });

    return res.status(200).json({
      success: true,
      template
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Render batch preview of personalized emails for every selected prospect
 * POST /api/outreach/bulk/preview
 */
export async function previewBatch(req, res, next) {
  try {
    const userId = req.user._id;
    const {
      subjectTemplate = '',
      bodyTemplate = '',
      prospects = [],
      websiteId,
      campaignId,
      senderName = ''
    } = req.body;

    if (!subjectTemplate || !bodyTemplate) {
      return res.status(400).json({
        success: false,
        message: 'Both subjectTemplate and bodyTemplate are required to preview.'
      });
    }

    let yourWebsite = '';
    if (websiteId) {
      const website = await Website.findOne({ _id: websiteId, userId });
      if (website) yourWebsite = website.domain || '';
    }

    let campaignName = '';
    if (campaignId) {
      const campaign = await Campaign.findOne({ _id: campaignId, userId });
      if (campaign) {
        campaignName = campaign.name || '';
        if (!yourWebsite && campaign.websiteId) {
          const w = await Website.findOne({ _id: campaign.websiteId, userId });
          if (w) yourWebsite = w.domain || '';
        }
      }
    }

    const previews = prospects.map((p) =>
      personalizeForProspect({
        subjectTemplate,
        bodyTemplate,
        prospect: p,
        yourWebsite,
        senderName,
        campaignName
      })
    );

    return res.status(200).json({
      success: true,
      count: previews.length,
      previews
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Reconcile a bulk send batch against actual persisted/delivered recipients so:
 * - Delivered (`sent` / `consumed`) and `ambiguous` recipients NEVER have quota refunded.
 * - Definitively failed, duplicate-skipped, invalid, or unsent recipients release unused reservations.
 */
async function reconcileBulkSendQuota({
  userId,
  batchId,
  reservedCount,
  progressTracker,
  isLiveMongo
}) {
  const retainedSet = new Set(
    Array.from(progressTracker?.retainedIds || []).map((id) => String(id))
  );

  if (isLiveMongo && batchId) {
    const persisted = await OutreachEmail.find({ userId, batchId }).select(
      '_id status quotaStatus gmailMessageId gmailDeliveredAt sentAt'
    );
    for (const doc of persisted) {
      if (
        doc.status === 'sent' ||
        doc.status === 'ambiguous' ||
        doc.quotaStatus === 'consumed' ||
        doc.gmailMessageId ||
        doc.gmailDeliveredAt ||
        doc.sentAt
      ) {
        retainedSet.add(doc._id.toString());
      }
    }
  }

  const retainedCount = retainedSet.size;
  const unconsumed = Math.max(0, reservedCount - retainedCount);

  if (unconsumed > 0) {
    await usageService.releaseUsage(userId, 'bulkEmailRecipients', unconsumed, {
      releaseKey: `batch_reconcile:${batchId}`
    });

    // Mark eligible failed rows in this batch as refunded ONLY AFTER releaseUsage succeeded
    if (isLiveMongo && batchId) {
      await OutreachEmail.updateMany(
        {
          userId,
          batchId,
          status: 'failed',
          sentAt: null,
          gmailMessageId: null,
          gmailDeliveredAt: null,
          quotaStatus: 'reserved'
        },
        {
          $set: {
            quotaStatus: 'refunded',
            quotaRefundedAt: new Date()
          }
        }
      );
    }
  }

  return { retainedCount, releasedCount: unconsumed };
}

/**
 * Send personalized individual emails in bulk to all selected prospects
 * POST /api/outreach/bulk/send
 */
export async function sendBulk(req, res, next) {
  try {
    const userId = req.user._id;
    const {
      subjectTemplate,
      bodyTemplate,
      prospects = [],
      websiteId,
      campaignId,
      senderName,
      allowDuplicate = false
    } = req.body;

    if (!subjectTemplate || !bodyTemplate) {
      return res.status(400).json({
        success: false,
        message: 'Both subjectTemplate and bodyTemplate are required for bulk sending.'
      });
    }

    if (!Array.isArray(prospects) || prospects.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Please select at least one prospect to send emails to.'
      });
    }

    const isLiveMongo = mongoose.connection?.readyState === 1;
    const rawIdempotencyKey = req.headers?.['idempotency-key'] || req.body?.idempotencyKey;
    const idempotencyKey =
      typeof rawIdempotencyKey === 'string' && rawIdempotencyKey.trim()
        ? rawIdempotencyKey.trim()
        : undefined;

    const batchId = crypto.randomUUID();
    let batchDocCreated = false;

    if (isLiveMongo && idempotencyKey) {
      try {
        await EmailSendBatch.create({
          batchId,
          userId,
          idempotencyKey,
          source: 'bulk',
          reservedCount: 0,
          status: 'in_progress'
        });
        batchDocCreated = true;
      } catch (idemErr) {
        if (idemErr?.code === 11000) {
          const existing = await EmailSendBatch.findOne({ userId, idempotencyKey });
          if (existing?.status === 'completed' && existing.resultSummary) {
            return res.status(200).json({
              success: true,
              idempotentReplay: true,
              ...existing.resultSummary
            });
          }
          return res.status(409).json({
            success: false,
            code: 'DUPLICATE_REQUEST_IN_PROGRESS',
            message: 'A bulk send with this idempotencyKey is already in progress or partially completed.'
          });
        }
        throw idemErr;
      }
    }

    // Reserve bulkEmailRecipients quota upfront
    const reservedCount = prospects.length;
    const reservation = await usageService.reserveUsage(userId, 'bulkEmailRecipients', reservedCount);
    if (!reservation.allowed) {
      if (batchDocCreated) {
        await EmailSendBatch.deleteOne({ batchId }).catch(() => {});
      }
      return res.status(403).json(reservation);
    }

    if (batchDocCreated) {
      await EmailSendBatch.updateOne({ batchId }, { $set: { reservedCount } });
    }

    let yourWebsite = '';
    if (websiteId) {
      const website = await Website.findOne({ _id: websiteId, userId });
      if (website) yourWebsite = website.domain || '';
    }

    let campaignName = '';
    if (campaignId) {
      const campaign = await Campaign.findOne({ _id: campaignId, userId });
      if (campaign) {
        campaignName = campaign.name || '';
        if (!yourWebsite && campaign.websiteId) {
          const w = await Website.findOne({ _id: campaign.websiteId, userId });
          if (w) yourWebsite = w.domain || '';
        }
      }
    }

    const progressTracker = { retainedIds: new Set() };
    let result;
    try {
      result = await sendBulkEmails({
        userId,
        websiteId,
        campaignId,
        subjectTemplate,
        bodyTemplate,
        prospects,
        senderName,
        yourWebsite,
        campaignName,
        allowDuplicate,
        batchId,
        quotaReserved: true,
        progressTracker
      });

      const reconciled = await reconcileBulkSendQuota({
        userId,
        batchId,
        reservedCount,
        progressTracker,
        isLiveMongo
      });

      if (batchDocCreated) {
        await EmailSendBatch.updateOne(
          { batchId },
          {
            $set: {
              status: 'completed',
              retainedCount: reconciled.retainedCount,
              releasedCount: reconciled.releasedCount,
              resultSummary: result
            }
          }
        );
      }
    } catch (sendErr) {
      // Reconcile against actual persisted/delivered recipients so sent/ambiguous emails keep quota
      let reconciled = { retainedCount: 0, releasedCount: 0 };
      try {
        reconciled = await reconcileBulkSendQuota({
          userId,
          batchId,
          reservedCount,
          progressTracker,
          isLiveMongo
        });
      } catch (releaseErr) {
        console.error(
          `[BulkEmailController] Failed to reconcile quota after partial bulk error (batch ${batchId}):`,
          releaseErr.message
        );
        sendErr.quotaReleaseError = releaseErr.message;
      }

      if (batchDocCreated) {
        await EmailSendBatch.updateOne(
          { batchId },
          {
            $set: {
              status: 'partial_failure',
              retainedCount: reconciled.retainedCount,
              releasedCount: reconciled.releasedCount,
              errorMessage: sendErr.message
            }
          }
        ).catch(() => {});
      }

      throw sendErr;
    }

    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Retry an individual failed email dispatch with atomic state claiming and crash-safe accounting
 * POST /api/outreach/bulk/retry
 */
export async function retrySingle(req, res, next) {
  let claimedRecord = null;
  let processingToken = null;
  let alreadyConsumed = false;
  let holdsReservedSlot = false;
  let ephemeralReserved = false;
  const isLiveMongo = mongoose.connection?.readyState === 1;

  try {
    const userId = req.user._id;
    const {
      emailId,
      websiteId,
      campaignId,
      prospect,
      subject,
      body,
      recipientEmail,
      senderName
    } = req.body;

    if (emailId && mongoose.Types.ObjectId.isValid(emailId)) {
      if (isLiveMongo) {
        const now = new Date();
        processingToken = crypto.randomUUID();
        const leaseUntil = new Date(now.getTime() + OUTREACH_PROCESSING_LEASE_MS);

        claimedRecord = await OutreachEmail.findOneAndUpdate(
          {
            _id: emailId,
            userId,
            status: { $in: ['failed', 'pending'] },
            sentAt: null,
            gmailMessageId: null,
            gmailDeliveredAt: null,
            quotaStatus: { $ne: 'refunding' }
          },
          {
            $set: {
              status: 'processing',
              processingToken,
              processingStartedAt: now,
              processingExpiresAt: leaseUntil
            },
            $inc: { attempts: 1 }
          },
          { returnDocument: 'after' }
        );

        if (!claimedRecord) {
          const existing = await OutreachEmail.findOne({ _id: emailId, userId });
          if (!existing) {
            return res.status(404).json({
              success: false,
              message: 'Outreach email record not found.'
            });
          }
          if (existing.status === 'sent' || existing.gmailMessageId || existing.sentAt) {
            return res.status(400).json({
              success: false,
              code: 'EMAIL_ALREADY_SENT',
              message: 'This email has already been sent and cannot be retried.'
            });
          }
          if (existing.status === 'ambiguous') {
            return res.status(409).json({
              success: false,
              code: 'AMBIGUOUS_DELIVERY_STATE',
              message:
                'Delivery outcome for this email is ambiguous. Automatic or standard retry is blocked to prevent duplicate delivery.'
            });
          }
          if (existing.quotaStatus === 'refunding') {
            return res.status(409).json({
              success: false,
              code: 'REFUND_IN_PROGRESS',
              message: 'Quota refund is finalizing for this email. Please retry shortly.'
            });
          }
          return res.status(409).json({
            success: false,
            code: 'EMAIL_PROCESSING',
            message: 'This email is currently being processed.'
          });
        }

        alreadyConsumed = claimedRecord.quotaStatus === 'consumed';
        holdsReservedSlot = claimedRecord.quotaStatus === 'reserved';

        if (!alreadyConsumed && !holdsReservedSlot) {
          const reservation = await usageService.reserveUsage(userId, 'bulkEmailRecipients', 1);
          if (!reservation.allowed) {
            // Release our processing claim back to failed cleanly
            await OutreachEmail.findOneAndUpdate(
              { _id: claimedRecord._id, processingToken },
              {
                $set: {
                  status: 'failed',
                  processingToken: null,
                  processingExpiresAt: null
                }
              }
            );
            claimedRecord = null;
            return res.status(403).json(reservation);
          }

          await OutreachEmail.findOneAndUpdate(
            { _id: claimedRecord._id, processingToken },
            {
              $set: {
                quotaStatus: 'reserved',
                quotaRefundedAt: null
              }
            }
          );
          claimedRecord.quotaStatus = 'reserved';
          holdsReservedSlot = true;
        }
      } else {
        const existingEmail = await OutreachEmail.findOne({ _id: emailId, userId });
        if (existingEmail?.status === 'sent') {
          return res.status(400).json({
            success: false,
            message: 'This email has already been sent and cannot be retried.'
          });
        }
        if (existingEmail?.status === 'ambiguous') {
          return res.status(409).json({
            success: false,
            code: 'AMBIGUOUS_DELIVERY_STATE',
            message: 'Delivery outcome is ambiguous and cannot be automatically retried.'
          });
        }
        if (existingEmail?.status === 'processing') {
          return res.status(409).json({
            success: false,
            message: 'This email is currently being processed.'
          });
        }
        if (existingEmail?.quotaStatus !== 'reserved' && existingEmail?.quotaStatus !== 'consumed') {
          const reservation = await usageService.reserveUsage(userId, 'bulkEmailRecipients', 1);
          if (!reservation.allowed) {
            return res.status(403).json(reservation);
          }
          ephemeralReserved = true;
        }
      }
    } else {
      const reservation = await usageService.reserveUsage(userId, 'bulkEmailRecipients', 1);
      if (!reservation.allowed) {
        return res.status(403).json(reservation);
      }
      ephemeralReserved = true;
    }

    const result = await retrySingleEmail({
      userId,
      emailId,
      websiteId,
      campaignId,
      prospect,
      subject,
      body,
      recipientEmail,
      senderName,
      claimedToken: processingToken,
      claimedRecord
    });

    if (!result.success) {
      if (result.status === 'ambiguous' || result.ambiguous) {
        // Ambiguous delivery: never refund, never mark failed
        return res.status(200).json({
          success: false,
          ...result
        });
      }

      if (!alreadyConsumed) {
        if (holdsReservedSlot && claimedRecord) {
          claimedRecord.status = 'failed';
          claimedRecord.sentAt = null;
          claimedRecord.gmailMessageId = null;
          claimedRecord.gmailDeliveredAt = null;
          await emailQueueService.refundReservedQuotaOnce(claimedRecord);
        } else if (ephemeralReserved) {
          await usageService.releaseUsage(userId, 'bulkEmailRecipients', 1);
          ephemeralReserved = false;
        }
      }
    }

    return res.status(200).json({
      success: result.success,
      ...result
    });
  } catch (err) {
    if (claimedRecord && processingToken && isLiveMongo) {
      try {
        const reverted = await OutreachEmail.findOneAndUpdate(
          {
            _id: claimedRecord._id,
            processingToken,
            sentAt: null,
            gmailMessageId: null,
            gmailDeliveredAt: null
          },
          {
            $set: {
              status: 'failed',
              errorMessage: err.message,
              processingToken: null,
              processingExpiresAt: null
            }
          },
          { returnDocument: 'after' }
        );
        if (reverted && !alreadyConsumed && holdsReservedSlot) {
          await emailQueueService.refundReservedQuotaOnce(reverted);
        }
      } catch (cleanupErr) {
        console.error('[BulkEmailController] Retry cleanup error:', cleanupErr.message);
      }
    } else if (ephemeralReserved) {
      try {
        await usageService.releaseUsage(req.user._id, 'bulkEmailRecipients', 1);
      } catch (_) {}
    }
    next(err);
  }
}
