import mongoose from 'mongoose';
import Website from '../models/Website.js';
import Campaign from '../models/Campaign.js';
import OutreachEmail from '../models/OutreachEmail.js';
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

    // Reserve bulkEmailRecipients quota upfront
    const reservation = await usageService.reserveUsage(userId, 'bulkEmailRecipients', prospects.length);
    if (!reservation.allowed) {
      return res.status(403).json(reservation);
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
        allowDuplicate
      });

      // Reconcile: Only bill for emails actually successfully sent
      const unconsumed = prospects.length - (result.sentCount || 0);
      if (unconsumed > 0) {
        await usageService.releaseUsage(userId, 'bulkEmailRecipients', unconsumed);
      }
    } catch (sendErr) {
      // Rollback all reserved recipients on execution failure
      try {
        await usageService.releaseUsage(userId, 'bulkEmailRecipients', prospects.length);
      } catch (_) {}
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
 * Retry an individual failed email dispatch
 * POST /api/outreach/bulk/retry
 */
export async function retrySingle(req, res, next) {
  let reserved = false;
  let existingEmail = null;
  let alreadyHoldsReservedSlot = false;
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
      existingEmail = await OutreachEmail.findOne({ _id: emailId, userId });
      if (existingEmail?.status === 'sent') {
        return res.status(400).json({
          success: false,
          message: 'This email has already been sent and cannot be retried.'
        });
      }
      if (existingEmail?.status === 'processing') {
        return res.status(409).json({
          success: false,
          message: 'This email is currently being processed.'
        });
      }
      alreadyHoldsReservedSlot = existingEmail?.quotaStatus === 'reserved';
    }

    // Reserve 1 recipient quota only if this email record is not already holding a reserved slot
    if (!alreadyHoldsReservedSlot) {
      const reservation = await usageService.reserveUsage(userId, 'bulkEmailRecipients', 1);
      if (!reservation.allowed) {
        return res.status(403).json(reservation);
      }
      reserved = true;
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
      senderName
    });

    if (!result.success) {
      if (reserved) {
        await usageService.releaseUsage(userId, 'bulkEmailRecipients', 1);
        reserved = false;
        if (result.emailId) {
          await OutreachEmail.findOneAndUpdate(
            { _id: result.emailId, userId },
            { $set: { quotaStatus: 'refunded', quotaRefundedAt: new Date() } }
          );
        }
      } else if (alreadyHoldsReservedSlot && existingEmail) {
        await emailQueueService.refundReservedQuotaOnce(existingEmail);
      }
    } else if (result.emailId) {
      await OutreachEmail.findOneAndUpdate(
        { _id: result.emailId, userId },
        { $set: { quotaStatus: 'consumed', quotaRefundedAt: null } }
      );
    }

    return res.status(200).json({
      success: result.success,
      ...result
    });
  } catch (err) {
    if (reserved) {
      try {
        await usageService.releaseUsage(req.user._id, 'bulkEmailRecipients', 1);
      } catch (_) {}
    } else if (alreadyHoldsReservedSlot && existingEmail) {
      try {
        await emailQueueService.refundReservedQuotaOnce(existingEmail);
      } catch (_) {}
    }
    next(err);
  }
}
