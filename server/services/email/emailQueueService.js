import mongoose from 'mongoose';
import crypto from 'crypto';
import OutreachEmail, {
  OUTREACH_PROCESSING_LEASE_MS,
  OUTREACH_REFUND_LEASE_MS
} from '../../models/OutreachEmail.js';
import EmailActivity from '../../models/EmailActivity.js';
import ScheduledFollowUp from '../../models/ScheduledFollowUp.js';
import CampaignProspectAssignment from '../../models/CampaignProspectAssignment.js';
import CampaignActivity from '../../models/CampaignActivity.js';
import Prospect from '../../models/Prospect.js';
import Campaign from '../../models/Campaign.js';
import ConnectedEmailAccount from '../../models/ConnectedEmailAccount.js';
import { gmailService } from './gmailService.js';
import { renderOutreachContent } from './templateEngine.js';
import { usageService } from '../usageService.js';
import {
  isAmbiguousGmailOutcome,
  isPermanentSendFailure,
  persistConfirmedGmailDelivery
} from './emailAccountingHelper.js';

class EmailQueueService {
  constructor() {
    this.isProcessing = false;
    this.intervalId = null;
    this.sendDelayMs = 1500; // 1.5 seconds between individual sends to respect rate limits
  }

  /**
   * Queue one or multiple outreach emails for sending
   */
  async queueOutreachEmails({
    userId,
    websiteId,
    campaignId,
    templateId = null,
    subjectTemplate,
    bodyTemplate,
    prospectSelections = [], // Array of { prospectId, assignmentId, recipientEmail, recipientName, customNotes }
    senderName,
    scheduledFor = null,
    batchId = null
  }) {
    // 1. Verify connected Gmail account exists and is connected
    const account = await ConnectedEmailAccount.findOne({
      userId,
      provider: 'gmail',
      status: 'connected'
    });

    if (!account) {
      const err = new Error('No active Gmail account connected. Please connect your Gmail account in Email Settings before sending.');
      err.status = 400;
      err.code = 'EMAIL_NOT_CONNECTED';
      throw err;
    }

    // 2. Fetch campaign details
    const campaign = await Campaign.findOne({ _id: campaignId, userId, websiteId });
    if (!campaign) {
      const err = new Error('Campaign not found or unauthorized.');
      err.status = 404;
      throw err;
    }

    if (campaign.status === 'paused') {
      const err = new Error('Cannot queue outreach emails for a paused campaign. Please resume the campaign first.');
      err.status = 400;
      throw err;
    }
    if (campaign.status === 'completed' || campaign.status === 'archived') {
      const err = new Error(`Cannot queue outreach emails for a ${campaign.status} campaign.`);
      err.status = 400;
      throw err;
    }

    const queuedEmails = [];
    const activitiesToCreate = [];
    const seenRecipients = new Set();

    const effectiveSendDate = scheduledFor ? new Date(scheduledFor) : new Date();

    for (let idx = 0; idx < prospectSelections.length; idx++) {
      const sel = prospectSelections[idx];
      const { prospectId, assignmentId, recipientEmail, recipientName } = sel;
      const normalizedEmail = (recipientEmail || '').trim().toLowerCase();
      if (!normalizedEmail || !normalizedEmail.includes('@')) {
        continue; // Skip prospects missing valid email addresses
      }

      const batchDedupKey = `${prospectId ? String(prospectId) : ''}:${normalizedEmail}`;
      if (seenRecipients.has(batchDedupKey)) {
        continue; // Skip duplicate recipient entries in the same queue request
      }
      seenRecipients.add(batchDedupKey);

      // Check if prospect is already in progress, queued, or in ambiguous delivery state
      const existingActive = await OutreachEmail.findOne({
        campaignId,
        prospectId,
        status: { $in: ['pending', 'processing', 'ambiguous'] }
      });

      if (existingActive) {
        continue; // Avoid duplicate queueing
      }

      // Fetch prospect for dynamic personalization
      const prospect = await Prospect.findById(prospectId);
      if (!prospect) continue;

      const { subject, body } = renderOutreachContent({
        subject: subjectTemplate,
        body: bodyTemplate,
        prospect: {
          ...prospect.toObject(),
          contactEmail: normalizedEmail,
          contactName: recipientName || prospect.contactName
        },
        website: { domain: campaign.domain || '' },
        campaign: { name: campaign.name },
        senderName: senderName || account.metadata?.name || account.email
      });

      const outreachDoc = new OutreachEmail({
        userId,
        websiteId,
        campaignId,
        prospectId,
        assignmentId: assignmentId || null,
        templateId: templateId || null,
        connectedAccountId: account._id,
        recipientEmail: normalizedEmail,
        recipientName: recipientName || '',
        senderEmail: account.email,
        senderName: senderName || account.metadata?.name || '',
        subject,
        bodyHtml: body,
        bodyText: body.replace(/<[^>]+>/g, ' '),
        status: 'pending',
        scheduledFor: effectiveSendDate,
        attempts: 0,
        quotaStatus: 'reserved',
        batchId: batchId || null,
        batchIndex: idx
      });

      await outreachDoc.save();
      queuedEmails.push(outreachDoc);

      activitiesToCreate.push({
        userId,
        websiteId,
        campaignId,
        prospectId,
        outreachEmailId: outreachDoc._id,
        eventType: 'queued',
        description: `Outreach email queued to ${normalizedEmail} with subject "${subject}".`
      });
    }

    if (activitiesToCreate.length > 0) {
      await EmailActivity.insertMany(activitiesToCreate);
    }

    // Trigger queue processing asynchronously
    setImmediate(() => this.processNextQueueItem());

    return {
      success: true,
      totalQueued: queuedEmails.length,
      emails: queuedEmails.map((e) => e.toSafeObject())
    };
  }

  /**
   * Crash-safe, idempotent 3-phase refund lifecycle for a reserved OutreachEmail slot.
   *
   * Phase 1 (Claim): Atomically transition `reserved` -> `refunding` with `refundToken`
   *   (or take over a stale crashed `refunding` lease while preserving its `refundToken`),
   *   strictly requiring terminal non-delivered status (`failed` / `cancelled`) and NO sent proof.
   * Phase 2 (Release): Call `usageService.releaseUsage(..., { releaseKey })` keyed by
   *   `outreach_refund:<id>:<refundToken>` so concurrent workers or post-decrement crash
   *   recovery never decrement `UserUsage` twice. If `releaseUsage` fails, rolls back
   *   `refunding` -> `reserved` so quota credit is never lost and surfaces the error.
   * Phase 3 (Finalize): Atomically finalize `refunding` -> `refunded` scoped by `refundToken`.
   */
  async refundReservedQuotaOnce(emailItem, options = {}) {
    if (!emailItem || !emailItem._id || !emailItem.userId) return false;

    const now = options.now instanceof Date ? options.now : new Date();
    const staleCutoff = new Date(now.getTime() - OUTREACH_REFUND_LEASE_MS);
    const freshToken = crypto.randomUUID();
    const eligibleNonDeliveredFilter = {
      _id: emailItem._id,
      status: { $in: ['failed', 'cancelled'] },
      sentAt: null,
      gmailMessageId: null,
      gmailDeliveredAt: null
    };

    // Phase 1A: Fresh claim reserved -> refunding
    let claimed = await OutreachEmail.findOneAndUpdate(
      {
        ...eligibleNonDeliveredFilter,
        quotaStatus: 'reserved'
      },
      {
        $set: {
          quotaStatus: 'refunding',
          refundClaimedAt: now,
          refundToken: freshToken
        }
      },
      { returnDocument: 'after' }
    );

    // Phase 1B: Recover stale crashed 'refunding' lease while preserving original refundToken
    if (!claimed) {
      const stale = await OutreachEmail.findOne({
        ...eligibleNonDeliveredFilter,
        quotaStatus: 'refunding',
        refundClaimedAt: { $lte: staleCutoff }
      });

      if (stale) {
        const preservedToken = stale.refundToken || freshToken;
        claimed = await OutreachEmail.findOneAndUpdate(
          {
            ...eligibleNonDeliveredFilter,
            quotaStatus: 'refunding',
            refundToken: stale.refundToken,
            refundClaimedAt: { $lte: staleCutoff }
          },
          {
            $set: {
              refundClaimedAt: now,
              refundToken: preservedToken
            }
          },
          { returnDocument: 'after' }
        );
      }
    }

    if (!claimed) {
      return false;
    }

    const activeToken = claimed.refundToken || freshToken;
    const releaseKey = `outreach_refund:${claimed._id.toString()}:${activeToken}`;

    // Phase 2: Execute idempotent releaseUsage (guarded by releaseKey in UserUsage.appliedReleaseKeys)
    try {
      await usageService.releaseUsage(claimed.userId, 'bulkEmailRecipients', 1, { releaseKey });
    } catch (releaseErr) {
      // Roll back claim so quota credit is never stranded behind 'refunding' on transient error
      try {
        await OutreachEmail.findOneAndUpdate(
          {
            _id: claimed._id,
            quotaStatus: 'refunding',
            refundToken: activeToken
          },
          {
            $set: {
              quotaStatus: 'reserved',
              refundClaimedAt: null,
              refundToken: null
            }
          }
        );
      } catch (rollbackErr) {
        console.error(
          '[EmailQueueService] Failed to roll back refunding claim after release error:',
          rollbackErr.message
        );
      }
      console.error('[EmailQueueService] Quota release error during refund:', releaseErr.message);
      throw releaseErr;
    }

    // Phase 3: Atomically finalize refunding -> refunded (verified by refundToken)
    const finalized = await OutreachEmail.findOneAndUpdate(
      {
        _id: claimed._id,
        quotaStatus: 'refunding',
        refundToken: activeToken
      },
      {
        $set: {
          quotaStatus: 'refunded',
          quotaRefundedAt: now,
          refundClaimedAt: null,
          refundToken: null
        }
      },
      { returnDocument: 'after' }
    );

    if (finalized) {
      emailItem.quotaStatus = finalized.quotaStatus;
      emailItem.quotaRefundedAt = finalized.quotaRefundedAt;
    } else {
      emailItem.quotaStatus = 'refunded';
      emailItem.quotaRefundedAt = now;
    }

    return true;
  }

  /**
   * Recover stale crashed `processing` or `refunding` OutreachEmail records safely:
   * - Stale `processing` WITH confirmed `gmailMessageId`/`gmailDeliveredAt` -> `sent` + `consumed`
   * - Stale `processing` WITHOUT confirmed delivery -> `ambiguous` (keeps `reserved`, blocks auto-resend/refund)
   * - Stale `refunding` on eligible failed/cancelled emails -> resumes idempotent refund completion
   */
  async recoverStaleEmailStates({ now = new Date(), userId = null } = {}) {
    if (mongoose.connection?.readyState !== 1) {
      return { recoveredSent: 0, markedAmbiguous: 0, recoveredRefunds: 0 };
    }

    const userFilter = userId ? { userId } : {};
    const processingCutoff = now;
    const legacyNoExpiryCutoff = new Date(now.getTime() - OUTREACH_PROCESSING_LEASE_MS);
    const refundCutoff = new Date(now.getTime() - OUTREACH_REFUND_LEASE_MS);

    const staleProcessingFilter = {
      ...userFilter,
      status: 'processing',
      $or: [
        { processingExpiresAt: { $lte: processingCutoff } },
        {
          processingExpiresAt: null,
          updatedAt: { $lte: legacyNoExpiryCutoff }
        }
      ]
    };

    // 1. Stale processing records that already have Gmail proof -> finalize as sent + consumed
    const sentRecoveryRes = await OutreachEmail.updateMany(
      {
        ...staleProcessingFilter,
        $or: [{ gmailMessageId: { $ne: null } }, { gmailDeliveredAt: { $ne: null } }]
      },
      {
        $set: {
          status: 'sent',
          quotaStatus: 'consumed',
          quotaRefundedAt: null,
          processingToken: null,
          processingExpiresAt: null,
          deliveryAmbiguityReason: ''
        },
        $unset: { activeLockKey: 1 }
      }
    );

    // 2. Stale processing records WITHOUT Gmail proof -> transition to `ambiguous` (never auto-resend/refund)
    const ambigRecoveryRes = await OutreachEmail.updateMany(
      {
        ...staleProcessingFilter,
        gmailMessageId: null,
        gmailDeliveredAt: null
      },
      {
        $set: {
          status: 'ambiguous',
          deliveryAmbiguityReason:
            'Processing lease expired without completion; worker may have crashed during or after Gmail send.',
          errorMessage:
            'Delivery outcome uncertain after worker timeout/crash. Check Gmail Sent before retrying.',
          processingToken: null,
          processingExpiresAt: null
        },
        $unset: { activeLockKey: 1 }
      }
    );

    // 3. Stale `refunding` records on eligible failed/cancelled emails -> safely resume idempotent refund
    const staleRefundingDocs = await OutreachEmail.find({
      ...userFilter,
      status: { $in: ['failed', 'cancelled'] },
      sentAt: null,
      gmailMessageId: null,
      gmailDeliveredAt: null,
      quotaStatus: 'refunding',
      refundClaimedAt: { $lte: refundCutoff }
    }).limit(25);

    let recoveredRefunds = 0;
    for (const doc of staleRefundingDocs) {
      try {
        const ok = await this.refundReservedQuotaOnce(doc, { now });
        if (ok) recoveredRefunds++;
      } catch (err) {
        console.error('[EmailQueueService] Failed to recover stale refunding record:', err.message);
      }
    }

    return {
      recoveredSent: sentRecoveryRes.modifiedCount || 0,
      markedAmbiguous: ambigRecoveryRes.modifiedCount || 0,
      recoveredRefunds
    };
  }

  /**
   * Process a single queued email atomically
   */
  async processNextQueueItem() {
    if (this.isProcessing) return;
    if (mongoose.connection.readyState !== 1 || this.stopped) return;
    this.isProcessing = true;

    try {
      await this.recoverStaleEmailStates();

      const now = new Date();
      const processingToken = crypto.randomUUID();
      const leaseUntil = new Date(now.getTime() + OUTREACH_PROCESSING_LEASE_MS);

      // Find oldest pending email scheduled for now or earlier and claim with fenced token
      const emailItem = await OutreachEmail.findOneAndUpdate(
        {
          status: 'pending',
          scheduledFor: { $lte: now },
          attempts: { $lt: 3 }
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
        {
          sort: { scheduledFor: 1, createdAt: 1 },
          returnDocument: 'after'
        }
      );

      if (!emailItem) {
        this.isProcessing = false;
        return; // Nothing to process right now
      }

      // Check campaign state if email is associated with a campaign
      if (emailItem.campaignId) {
        const camp = await Campaign.findById(emailItem.campaignId).select('status');
        if (camp) {
          if (camp.status === 'paused') {
            await OutreachEmail.findOneAndUpdate(
              { _id: emailItem._id, processingToken },
              {
                $set: {
                  status: 'pending',
                  processingToken: null,
                  processingExpiresAt: null
                },
                $inc: { attempts: -1 }
              }
            );
            this.isProcessing = false;
            return;
          }
          if (camp.status === 'completed' || camp.status === 'archived') {
            await OutreachEmail.findOneAndUpdate(
              { _id: emailItem._id, processingToken },
              {
                $set: {
                  status: 'cancelled',
                  errorMessage: `Campaign was ${camp.status}`,
                  processingToken: null,
                  processingExpiresAt: null
                }
              }
            );
            emailItem.status = 'cancelled';
            await this.refundReservedQuotaOnce(emailItem);
            this.isProcessing = false;
            return;
          }
        }
      }

      // Phase A: External Gmail send (isolated from post-send DB updates)
      let sendResult = null;
      let sendErr = null;
      try {
        sendResult = await gmailService.sendEmail({
          userId: emailItem.userId,
          to: emailItem.recipientEmail,
          subject: emailItem.subject,
          htmlBody: emailItem.bodyHtml,
          textBody: emailItem.bodyText,
          trackingId: emailItem.trackingId
        });

        if (isAmbiguousGmailOutcome(sendResult)) {
          const ambigErr = new Error(
            'Gmail API returned an ambiguous response without delivery confirmation.'
          );
          ambigErr.ambiguous = true;
          ambigErr.code = 'AMBIGUOUS_DELIVERY';
          throw ambigErr;
        }
      } catch (err) {
        sendErr = err;
      }

      // Phase B: Gmail succeeded -> NEVER mark failed or refund quota even if DB writes fail
      if (!sendErr) {
        await persistConfirmedGmailDelivery({
          outreachRecord: emailItem,
          sendResult,
          processingToken
        });

        try {
          if (emailItem.assignmentId) {
            const assignment = await CampaignProspectAssignment.findById(emailItem.assignmentId);
            if (assignment && assignment.outreachStatus === 'uncontacted') {
              assignment.outreachStatus = 'contacted';
              if (!assignment.contactedAt) {
                assignment.contactedAt = new Date();
              }
              await assignment.save();

              await CampaignActivity.create({
                userId: emailItem.userId,
                websiteId: emailItem.websiteId,
                campaignId: emailItem.campaignId,
                assignmentId: assignment._id,
                action: 'outreach_status_changed',
                description: `Sent outreach email to ${emailItem.recipientEmail}. Outreach stage advanced to Contacted.`,
                metadata: {
                  previousStatus: 'uncontacted',
                  newStatus: 'contacted',
                  emailId: emailItem._id,
                  gmailMessageId: sendResult.messageId
                }
              });
            }
          }

          await EmailActivity.create({
            userId: emailItem.userId,
            websiteId: emailItem.websiteId,
            campaignId: emailItem.campaignId,
            prospectId: emailItem.prospectId,
            outreachEmailId: emailItem._id,
            eventType: 'sent',
            description: `Email sent to ${emailItem.recipientEmail} via Gmail.`,
            metadata: {
              messageId: sendResult.messageId,
              threadId: sendResult.threadId
            }
          });
        } catch (postActivityErr) {
          console.error(
            '[EmailQueueService] Post-send activity/assignment update error (delivery remains consumed):',
            postActivityErr.message
          );
        }
      } else {
        // Gmail failed or returned ambiguous delivery outcome
        console.error('[EmailQueueService] Send failure:', sendErr.message);

        if (isAmbiguousGmailOutcome(sendErr)) {
          await OutreachEmail.findOneAndUpdate(
            { _id: emailItem._id, processingToken },
            {
              $set: {
                status: 'ambiguous',
                deliveryAmbiguityReason: sendErr.message || 'Ambiguous Gmail delivery outcome',
                errorMessage: sendErr.message || 'Delivery outcome ambiguous; verify Gmail Sent.',
                processingToken: null,
                processingExpiresAt: null
              }
            }
          );

          try {
            await EmailActivity.create({
              userId: emailItem.userId,
              websiteId: emailItem.websiteId,
              campaignId: emailItem.campaignId,
              prospectId: emailItem.prospectId,
              outreachEmailId: emailItem._id,
              eventType: 'failed',
              description: `Ambiguous delivery outcome for ${emailItem.recipientEmail} (not auto-retried or refunded): ${sendErr.message}`,
              metadata: { ambiguous: true, error: sendErr.message }
            });
          } catch {
            // Ignore secondary activity error
          }
        } else {
          const isTerminal =
            isPermanentSendFailure(sendErr) || emailItem.attempts >= emailItem.maxAttempts;

          if (isTerminal) {
            const failedDoc = await OutreachEmail.findOneAndUpdate(
              { _id: emailItem._id, processingToken },
              {
                $set: {
                  status: 'failed',
                  failedAt: new Date(),
                  errorMessage: sendErr.message || 'Email sending failed.',
                  processingToken: null,
                  processingExpiresAt: null
                }
              },
              { returnDocument: 'after' }
            );
            await this.refundReservedQuotaOnce(failedDoc || { ...emailItem.toObject?.(), _id: emailItem._id, status: 'failed' });

            await EmailActivity.create({
              userId: emailItem.userId,
              websiteId: emailItem.websiteId,
              campaignId: emailItem.campaignId,
              prospectId: emailItem.prospectId,
              outreachEmailId: emailItem._id,
              eventType: 'failed',
              description: `Permanent send failure to ${emailItem.recipientEmail}: ${sendErr.message}`,
              metadata: { error: sendErr.message }
            });
          } else {
            // Temporary retryable error with exponential backoff (e.g. 503) — preserves 'reserved' quota
            const delayMinutes = emailItem.attempts * 2;
            await OutreachEmail.findOneAndUpdate(
              { _id: emailItem._id, processingToken },
              {
                $set: {
                  status: 'pending',
                  scheduledFor: new Date(Date.now() + delayMinutes * 60000),
                  errorMessage: `Retry ${emailItem.attempts}/${emailItem.maxAttempts}: ${sendErr.message}`,
                  processingToken: null,
                  processingExpiresAt: null
                }
              }
            );

            await EmailActivity.create({
              userId: emailItem.userId,
              websiteId: emailItem.websiteId,
              campaignId: emailItem.campaignId,
              prospectId: emailItem.prospectId,
              outreachEmailId: emailItem._id,
              eventType: 'retried',
              description: `Temporary failure. Scheduled retry in ${delayMinutes}m. Reason: ${sendErr.message}`,
              metadata: { attempt: emailItem.attempts }
            });
          }
        }
      }

    } catch (queueErr) {
      console.error('[EmailQueueService] Fatal queue loop error:', queueErr);
    } finally {
      this.isProcessing = false;

      // Check if more pending emails exist after throttle delay
      if (mongoose.connection.readyState === 1 && !this.stopped) {
        if (this.throttleTimer) clearTimeout(this.throttleTimer);
        this.throttleTimer = setTimeout(() => {
          this.processNextQueueItem();
        }, this.sendDelayMs);
      }
    }
  }

  /**
   * Process scheduled follow-ups that are now due
   */
  async processScheduledFollowUps() {
    if (mongoose.connection.readyState !== 1 || this.stopped) return 0;
    let processedCount = 0;
    try {
      const now = new Date();

      const dueFollowUps = await ScheduledFollowUp.find({
        status: 'scheduled',
        scheduledDate: { $lte: now }
      }).limit(20);

      for (const followUp of dueFollowUps) {
        // Inspect campaign state
        if (followUp.campaignId) {
          const camp = await Campaign.findById(followUp.campaignId).select('status');
          if (camp) {
            if (camp.status === 'paused') {
              // Leave scheduled and defer until campaign is resumed
              continue;
            }
            if (camp.status === 'completed' || camp.status === 'archived') {
              followUp.status = 'cancelled';
              followUp.skipReason = `Campaign was marked as ${camp.status}`;
              await followUp.save();
              processedCount++;
              continue;
            }
          }
        }

        // Inspect current assignment state
        const assignment = await CampaignProspectAssignment.findById(followUp.assignmentId);
        if (!assignment) {
          followUp.status = 'skipped';
          followUp.skipReason = 'Prospect assignment no longer exists';
          await followUp.save();
          processedCount++;
          continue;
        }

        // Check if prospect has replied, was rejected, or became unresponsive
        const terminalStatuses = ['replied', 'negotiating', 'link_acquired', 'rejected', 'unresponsive'];
        if (terminalStatuses.includes(assignment.outreachStatus)) {
          followUp.status = 'skipped';
          followUp.skipReason = `Prospect is in "${assignment.outreachStatus}" stage; automated follow-up skipped.`;
          await followUp.save();
          processedCount++;
          continue;
        }

        // Advance outreach status to 'follow_up_due' if currently 'contacted'
        if (assignment.outreachStatus === 'contacted') {
          assignment.outreachStatus = 'follow_up_due';
          assignment.followUpAt = new Date();
          await assignment.save();

          await CampaignActivity.create({
            userId: followUp.userId,
            websiteId: followUp.websiteId,
            campaignId: followUp.campaignId,
            assignmentId: assignment._id,
            action: 'outreach_status_changed',
            description: 'Scheduled follow-up date reached. Outreach stage marked as Follow-Up Due.',
            metadata: {
              previousStatus: 'contacted',
              newStatus: 'follow_up_due'
            }
          });
        }

        followUp.status = 'executed';
        followUp.executedAt = new Date();
        await followUp.save();
        processedCount++;
      }
      return processedCount;
    } catch (err) {
      console.error('[EmailQueueService] Follow-up check error:', err.message);
      return processedCount;
    }
  }

  /**
   * Start recurring background scheduler
   */
  startScheduler() {
    if (this.intervalId) return;
    console.log('📬 Outreach Email Queue & Follow-up Scheduler started (tick: 10s)');
    this.intervalId = setInterval(() => {
      this.processNextQueueItem();
      this.processScheduledFollowUps();
    }, 10000); // Check every 10 seconds
  }

  /**
   * Stop recurring background scheduler (for clean shutdown / tests)
   */
  stopScheduler() {
    this.stopped = true;
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    if (this.throttleTimer) {
      clearTimeout(this.throttleTimer);
      this.throttleTimer = null;
    }
  }
}

export const emailQueueService = new EmailQueueService();
export default emailQueueService;
