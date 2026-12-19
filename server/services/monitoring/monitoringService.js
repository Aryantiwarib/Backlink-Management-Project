import mongoose from 'mongoose';
import MonitoringScan from '../../models/MonitoringScan.js';
import MonitoringEvent from '../../models/MonitoringEvent.js';
import MonitoringSetting from '../../models/MonitoringSetting.js';
import Backlink from '../../models/Backlink.js';
import Website from '../../models/Website.js';
import { seoService } from '../seo/seoService.js';
import { backlinkStorageService } from '../backlinkStorageService.js';
import { usageService } from '../usageService.js';

// Manual scan cooldown in milliseconds (60 seconds)
export const MANUAL_SCAN_COOLDOWN_MS = 60 * 1000;

// Stuck scan timeout (10 minutes)
const STUCK_SCAN_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * Calculate the next scheduled scan date based on frequency
 * @param {string} frequency - 'daily' | 'weekly' | 'biweekly' | 'monthly'
 * @param {Date} [from=new Date()]
 * @returns {Date}
 */
export function calculateNextScanDate(frequency = 'weekly', from = new Date()) {
  const base = new Date(from);
  switch (frequency) {
    case 'daily':
      base.setDate(base.getDate() + 1);
      break;
    case 'biweekly':
      base.setDate(base.getDate() + 14);
      break;
    case 'monthly':
      base.setDate(base.getDate() + 30);
      break;
    case 'weekly':
    default:
      base.setDate(base.getDate() + 7);
      break;
  }
  return base;
}

export class MonitoringService {
  /**
   * Get monitoring settings for a specific website, creating defaults if not yet created.
   */
  async getSettings({ userId, websiteId }) {
    if (!userId || !websiteId) {
      throw new Error('userId and websiteId are required to retrieve monitoring settings.');
    }

    let settings = await MonitoringSetting.findOne({ userId, websiteId });

    if (!settings) {
      settings = await MonitoringSetting.create({
        userId,
        websiteId,
        enabled: false,
        frequency: 'weekly',
        nextScanAt: calculateNextScanDate('weekly')
      });
    }

    return settings.toSafeObject();
  }

  /**
   * Update monitoring settings for a website (enable/pause, frequency, alert preferences)
   */
  async updateSettings({
    userId,
    websiteId,
    enabled,
    frequency,
    emailAlerts,
    alertOnNew,
    alertOnLost,
    alertOnChanged
  }) {
    if (!userId || !websiteId) {
      throw new Error('userId and websiteId are required to update monitoring settings.');
    }

    let settings = await MonitoringSetting.findOne({ userId, websiteId });

    if (!settings) {
      settings = new MonitoringSetting({
        userId,
        websiteId
      });
    }

    if (typeof enabled === 'boolean') {
      const wasDisabled = !settings.enabled && enabled;
      settings.enabled = enabled;
      if (wasDisabled) {
        // If newly enabled, set nextScanAt if it's unset or in the past
        if (!settings.nextScanAt || new Date(settings.nextScanAt) <= new Date()) {
          settings.nextScanAt = new Date();
        }
      }
    }

    if (frequency && ['daily', 'weekly', 'biweekly', 'monthly'].includes(frequency)) {
      settings.frequency = frequency;
      // If enabled, recalculate nextScanAt if not already running
      if (settings.enabled && !settings.isScanning) {
        settings.nextScanAt = calculateNextScanDate(frequency, settings.lastScanAt || new Date());
      }
    }

    if (typeof emailAlerts === 'boolean') settings.emailAlerts = emailAlerts;
    if (typeof alertOnNew === 'boolean') settings.alertOnNew = alertOnNew;
    if (typeof alertOnLost === 'boolean') settings.alertOnLost = alertOnLost;
    if (typeof alertOnChanged === 'boolean') settings.alertOnChanged = alertOnChanged;

    await settings.save();
    return settings.toSafeObject();
  }

  /**
   * Atomically acquire the per-website scanning lock, recovering stale scans (> 10 min).
   */
  async _acquireScanLock({ userId, websiteId }) {
    let settings;
    try {
      settings = await MonitoringSetting.findOneAndUpdate(
        { userId, websiteId },
        {
          $setOnInsert: {
            userId,
            websiteId,
            enabled: false,
            frequency: 'weekly'
          }
        },
        { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
      );
    } catch (err) {
      if (err.code === 11000) {
        settings = await MonitoringSetting.findOne({ userId, websiteId });
      } else {
        throw err;
      }
    }

    let lockedSettings = await MonitoringSetting.findOneAndUpdate(
      { userId, websiteId, isScanning: false },
      { $set: { isScanning: true } },
      { returnDocument: 'after' }
    );

    if (lockedSettings) {
      return lockedSettings;
    }

    // Check if an existing running scan has exceeded the stuck timeout (> 10 mins)
    const lastScan = await MonitoringScan.findOne({ websiteId, scanStatus: 'running' }).sort({
      scanStartedAt: -1
    });
    const isStuck =
      lastScan && Date.now() - new Date(lastScan.scanStartedAt).getTime() > STUCK_SCAN_TIMEOUT_MS;

    if (isStuck) {
      await MonitoringScan.findOneAndUpdate(
        { _id: lastScan._id, scanStatus: 'running' },
        {
          $set: {
            scanStatus: 'failed',
            errorMessage: 'Scan timed out after 10 minutes',
            scanCompletedAt: new Date()
          }
        }
      );

      lockedSettings = await MonitoringSetting.findOneAndUpdate(
        { userId, websiteId },
        { $set: { isScanning: true } },
        { returnDocument: 'after' }
      );
      if (lockedSettings) {
        return lockedSettings;
      }
    }

    const busyErr = new Error('A monitoring scan is already in progress for this website.');
    busyErr.status = 409;
    busyErr.code = 'SCAN_IN_PROGRESS';
    throw busyErr;
  }

  /**
   * Run a backlink monitoring scan for a website.
   * Enforces concurrency locks, cooldown safeguards, SEO & backlink quotas,
   * baseline detection, and differential comparison.
   *
   * SEO Analysis Policy:
   * - Manual live scans (`triggerType === 'manual'` without injected `mockFreshLinks`) reserve
   *   1 `seoAnalyses` unit and release it on scan failure or if results were served from cache.
   * - Scheduled background scans (`triggerType === 'scheduled'`) do not auto-consume `seoAnalyses`
   *   so recurring cron runs cannot silently exhaust a user's manual analysis allowance;
   *   new backlink rows are still strictly bounded by `backlinkRows` via persistBacklinksWithQuota.
   *
   * @param {Object} params
   * @param {string|ObjectId} params.userId
   * @param {string|ObjectId} params.websiteId
   * @param {string} [params.triggerType='manual'] - 'manual' | 'scheduled'
   * @param {Array<Object>} [params.mockFreshLinks] - Optional injection for testing
   * @returns {Promise<Object>} Scan results
   */
  async runScan({ userId, websiteId, triggerType = 'manual', mockFreshLinks = null }) {
    if (!userId || !websiteId) {
      throw new Error('userId and websiteId are required to run a scan.');
    }

    // 1. Verify website ownership
    const website = await Website.findOne({ _id: websiteId, userId });
    if (!website) {
      const notFoundErr = new Error('Website not found or does not belong to the user.');
      notFoundErr.status = 404;
      throw notFoundErr;
    }

    // 2-3. Atomically load settings & acquire per-website scanning lock
    const settings = await this._acquireScanLock({ userId, websiteId });
    let reservedSeo = false;

    try {
      // 4. Cooldown guard for manual trigger
      if (triggerType === 'manual' && settings.lastManualScanAt) {
        const elapsed = Date.now() - new Date(settings.lastManualScanAt).getTime();
        if (elapsed < MANUAL_SCAN_COOLDOWN_MS) {
          const remainingSeconds = Math.ceil((MANUAL_SCAN_COOLDOWN_MS - elapsed) / 1000);
          const cooldownErr = new Error(
            `Manual scan cooldown active. Please wait ${remainingSeconds}s before initiating another scan.`
          );
          cooldownErr.status = 429;
          cooldownErr.code = 'SCAN_COOLDOWN';
          cooldownErr.remainingSeconds = remainingSeconds;
          throw cooldownErr;
        }
      }

      // 5. Reserve seoAnalyses quota for manual live scans before external provider calls
      if (triggerType === 'manual' && !Array.isArray(mockFreshLinks)) {
        const seoReservation = await usageService.reserveUsage(userId, 'seoAnalyses', 1);
        if (!seoReservation.allowed) {
          const quotaErr = new Error(seoReservation.message || 'Monthly SEO analysis quota exceeded.');
          quotaErr.status = 403;
          quotaErr.code = seoReservation.code || 'QUOTA_EXCEEDED';
          quotaErr.quota = seoReservation;
          throw quotaErr;
        }
        reservedSeo = true;
      }
    } catch (preScanErr) {
      await MonitoringSetting.updateOne({ _id: settings._id }, { $set: { isScanning: false } });
      throw preScanErr;
    }

    const providerId = seoService.provider?.id || 'dataforseo';

    // 6. Create running scan record
    let scan;
    try {
      scan = await MonitoringScan.create({
        userId,
        websiteId,
        domain: website.domain,
        scanStartedAt: new Date(),
        scanStatus: 'running',
        triggerType,
        provider: providerId
      });
    } catch (createErr) {
      await MonitoringSetting.updateOne({ _id: settings._id }, { $set: { isScanning: false } });
      if (reservedSeo) {
        try {
          await usageService.releaseUsage(userId, 'seoAnalyses', 1);
        } catch (releaseErr) {
          console.error(
            `[MonitoringService] Failed to release seoAnalyses reservation after scan init error for user ${userId}:`,
            releaseErr
          );
          createErr.quotaReleaseError = releaseErr;
          createErr.message = `${createErr.message} (quota release failed: ${releaseErr.message})`;
        }
      }
      throw createErr;
    }

    try {
      // 7. Fetch fresh backlinks from provider (or use mocked data for test suite)
      let freshLinks = [];
      let fetchedFromCache = false;
      let overview = null;

      if (Array.isArray(mockFreshLinks)) {
        freshLinks = mockFreshLinks;
      } else {
        const rawLinksResult = await seoService.fetchBacklinks(website.domain, { limit: 50 });
        if (Array.isArray(rawLinksResult)) {
          freshLinks = rawLinksResult;
        } else if (rawLinksResult && Array.isArray(rawLinksResult.links)) {
          freshLinks = rawLinksResult.links;
          fetchedFromCache = Boolean(rawLinksResult.cached);
        }

        // Synchronize snapshot in background if available
        try {
          overview = await seoService.getOverview(website.domain);
          if (overview && overview.data) {
            await backlinkStorageService.saveSnapshot({
              userId,
              websiteId,
              domain: website.domain,
              seoData: overview,
              provider: providerId
            });
          }
        } catch (snapshotErr) {
          // Snapshot fetch failure does not abort backlink scan
          console.warn('[MonitoringService] Snapshot sync notice:', snapshotErr.message);
        }

        // Avoid double-charging if provider results were served entirely from cache
        if (reservedSeo && fetchedFromCache && (!overview || overview.cached === true)) {
          await usageService.releaseUsage(userId, 'seoAnalyses', 1);
          reservedSeo = false;
        }
      }

      // 8. Fetch existing backlinks in database for this website
      const existingBacklinks = await Backlink.find({ websiteId, userId });

      // Determine if this is a baseline scan
      const priorCompletedScans = await MonitoringScan.countDocuments({
        websiteId,
        scanStatus: 'completed'
      });
      const isBaseline = priorCompletedScans === 0 && existingBacklinks.length === 0;

      let newCount = 0;
      let lostCount = 0;
      let changedCount = 0;
      const eventsToCreate = [];
      let persistSummary = {
        totalProcessed: 0,
        upsertedCount: 0,
        insertedCount: 0,
        updatedCount: 0,
        skippedDueToQuota: 0,
        backlinkWarning: null
      };

      if (isBaseline) {
        // --- BASELINE ESTABLISHMENT ---
        // Save all fetched backlinks within backlinkRows quota with status 'active'
        // Crucial requirement: No new or lost backlink events generated on baseline scan!
        if (freshLinks.length > 0) {
          persistSummary = await backlinkStorageService.persistBacklinksWithQuota({
            userId,
            websiteId,
            backlinksList: freshLinks,
            provider: providerId
          });
        }
        newCount = 0;
        lostCount = 0;
        changedCount = 0;
      } else {
        // --- SUBSEQUENT SCAN: DIFFERENTIAL COMPARISON ---
        const linkKey = (src, tgt) => `${(src || '').trim().toLowerCase()}||${(tgt || '').trim().toLowerCase()}`;

        // Snapshot pre-scan existing links by source + target before persistence updates them
        const existingMap = new Map();
        const activeExistingMap = new Map();
        for (const bl of existingBacklinks) {
          const key = linkKey(bl.sourceUrl, bl.targetUrl);
          existingMap.set(key, bl);
          if (bl.status === 'active') {
            activeExistingMap.set(key, bl);
          }
        }

        // Map fresh links by source + target
        const freshMap = new Map();
        for (const fl of freshLinks) {
          const key = linkKey(fl.sourceUrl, fl.targetUrl);
          freshMap.set(key, fl);
        }

        // Persist fresh links within backlinkRows quota BEFORE mutating lost statuses or creating events.
        // Existing links always receive metadata/status updates at 0 quota even when quota is exhausted.
        let persistedKeys = null;
        if (freshLinks.length > 0) {
          persistSummary = await backlinkStorageService.persistBacklinksWithQuota({
            userId,
            websiteId,
            backlinksList: freshLinks,
            provider: providerId
          });

          if (persistSummary.skippedDueToQuota > 0) {
            const sourceUrls = Array.from(
              new Set(freshLinks.map((f) => String(f?.sourceUrl || '').trim()).filter(Boolean))
            );
            const storedDocs = await Backlink.find(
              { websiteId, sourceUrl: { $in: sourceUrls } },
              'sourceUrl targetUrl'
            ).lean();
            persistedKeys = new Set(storedDocs.map((d) => linkKey(d.sourceUrl, d.targetUrl)));
          }
        }

        // 1. Detect NEW or RECOVERED backlinks (only for links persisted in DB or recovered from 'lost')
        for (const [key, freshLink] of freshMap.entries()) {
          const existing = existingMap.get(key);
          const wasActive = activeExistingMap.has(key);

          if (!wasActive) {
            if (!existing && persistedKeys && !persistedKeys.has(key)) {
              // New backlink skipped due to backlinkRows quota exhaustion; do not emit phantom alert
              continue;
            }
            // Either persisted new backlink or recovered previously 'lost' backlink
            newCount++;
            eventsToCreate.push({
              userId,
              websiteId,
              scanId: scan._id,
              eventType: 'new_backlink',
              sourceUrl: freshLink.sourceUrl,
              sourceDomain: freshLink.sourceDomain || '',
              targetUrl: freshLink.targetUrl,
              anchorText: freshLink.anchorText || '',
              linkType: freshLink.linkType || 'unknown',
              severity: 'info',
              meta: {
                previousStatus: existing ? existing.status : 'never_seen'
              }
            });
          }
        }

        // 2. Detect CHANGED backlinks among currently active
        for (const [key, freshLink] of freshMap.entries()) {
          const existing = activeExistingMap.get(key);
          if (existing) {
            const anchorChanged =
              typeof freshLink.anchorText === 'string' &&
              freshLink.anchorText.trim() !== (existing.anchorText || '').trim();

            const linkTypeChanged =
              freshLink.linkType &&
              freshLink.linkType !== 'unknown' &&
              existing.linkType &&
              existing.linkType !== 'unknown' &&
              freshLink.linkType !== existing.linkType;

            if (anchorChanged || linkTypeChanged) {
              changedCount++;
              eventsToCreate.push({
                userId,
                websiteId,
                scanId: scan._id,
                eventType: 'backlink_changed',
                sourceUrl: freshLink.sourceUrl,
                sourceDomain: freshLink.sourceDomain || existing.sourceDomain,
                targetUrl: freshLink.targetUrl,
                anchorText: freshLink.anchorText || existing.anchorText,
                linkType: freshLink.linkType || existing.linkType,
                previousValues: {
                  anchorText: existing.anchorText || '',
                  linkType: existing.linkType || 'unknown'
                },
                newValues: {
                  anchorText: freshLink.anchorText || '',
                  linkType: freshLink.linkType || 'unknown'
                },
                severity: 'info'
              });
            }
          }
        }

        // 3. Detect LOST backlinks (active backlinks missing from current scan)
        for (const [key, existing] of activeExistingMap.entries()) {
          if (!freshMap.has(key)) {
            lostCount++;
            eventsToCreate.push({
              userId,
              websiteId,
              scanId: scan._id,
              eventType: 'lost_backlink',
              sourceUrl: existing.sourceUrl,
              sourceDomain: existing.sourceDomain,
              targetUrl: existing.targetUrl,
              anchorText: existing.anchorText,
              linkType: existing.linkType,
              severity: 'warning'
            });

            // Mark backlink as lost in database — DO NOT DELETE
            await Backlink.updateOne(
              { _id: existing._id },
              {
                $set: {
                  status: 'lost',
                  fetchedAt: new Date()
                }
              }
            );
          }
        }

        // 4. Save generated events
        if (eventsToCreate.length > 0) {
          await MonitoringEvent.insertMany(eventsToCreate);
        }
      }

      // 9. Update Scan record to completed
      scan.scanStatus = 'completed';
      scan.scanCompletedAt = new Date();
      scan.backlinksChecked = freshLinks.length;
      scan.newBacklinksCount = newCount;
      scan.lostBacklinksCount = lostCount;
      scan.changedBacklinksCount = changedCount;
      scan.isBaseline = isBaseline;
      scan.meta = {
        ...(scan.meta || {}),
        backlinksSaved: persistSummary.upsertedCount,
        backlinksUpdated: persistSummary.updatedCount,
        skippedDueToQuota: persistSummary.skippedDueToQuota,
        backlinkWarning: persistSummary.backlinkWarning,
        seoQuotaConsumed: reservedSeo ? 1 : 0
      };
      await scan.save();

      // 10. Update Monitoring Settings
      settings.lastScanAt = new Date();
      settings.isScanning = false;
      if (triggerType === 'manual') {
        settings.lastManualScanAt = new Date();
      }
      settings.nextScanAt = calculateNextScanDate(settings.frequency, new Date());
      await settings.save();

      return {
        success: true,
        scan: scan.toSafeObject(),
        settings: settings.toSafeObject(),
        summary: {
          isBaseline,
          backlinksChecked: freshLinks.length,
          backlinksSaved: persistSummary.upsertedCount,
          backlinksUpdated: persistSummary.updatedCount,
          skippedDueToQuota: persistSummary.skippedDueToQuota,
          backlinkWarning: persistSummary.backlinkWarning,
          seoQuotaConsumed: reservedSeo ? 1 : 0,
          newBacklinksCount: newCount,
          lostBacklinksCount: lostCount,
          changedBacklinksCount: changedCount,
          eventsCreated: eventsToCreate.length
        }
      };
    } catch (scanErr) {
      // 11. Handle failed scan safety:
      // Rollback any manual seoAnalyses reservation and never mark backlinks as lost on scan error!
      let seoReleaseError = null;
      if (reservedSeo) {
        try {
          await usageService.releaseUsage(userId, 'seoAnalyses', 1);
          reservedSeo = false;
        } catch (releaseErr) {
          seoReleaseError = releaseErr;
          console.error(
            `[MonitoringService] Failed to release seoAnalyses reservation after scan failure for user ${userId}:`,
            releaseErr
          );
        }
      }

      scan.scanStatus = 'failed';
      scan.scanCompletedAt = new Date();
      scan.errorMessage = seoReleaseError
        ? `${scanErr.message || 'Scan failed'} | Quota release failed: ${seoReleaseError.message}`
        : scanErr.message || 'Scan failed';
      await scan.save();

      if (triggerType === 'manual') {
        settings.lastManualScanAt = new Date();
      }
      settings.isScanning = false;
      await settings.save();

      if (seoReleaseError) {
        scanErr.quotaReleaseError = seoReleaseError;
        scanErr.message = `${scanErr.message} (quota release failed: ${seoReleaseError.message})`;
      }

      throw scanErr;
    }
  }

  /**
   * Retrieve scan history for a website with pagination
   */
  async getScanHistory({ userId, websiteId, page = 1, limit = 10 }) {
    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(Math.max(1, parseInt(limit, 10) || 10), 100);
    const skip = (pageNum - 1) * limitNum;

    const query = { userId, websiteId };

    const [total, scans] = await Promise.all([
      MonitoringScan.countDocuments(query),
      MonitoringScan.find(query).sort({ scanStartedAt: -1 }).skip(skip).limit(limitNum)
    ]);

    return {
      scans: scans.map((s) => s.toSafeObject()),
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        totalPages: Math.ceil(total / limitNum) || 1
      }
    };
  }

  /**
   * Retrieve monitoring events / alerts with filtering and pagination
   */
  async getEvents({ userId, websiteId, eventType, isRead, page = 1, limit = 20 }) {
    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(Math.max(1, parseInt(limit, 10) || 20), 100);
    const skip = (pageNum - 1) * limitNum;

    const query = { userId, websiteId };

    if (eventType && ['new_backlink', 'lost_backlink', 'backlink_changed'].includes(eventType)) {
      query.eventType = eventType;
    }

    if (typeof isRead === 'boolean' || isRead === 'true' || isRead === 'false') {
      query.isRead = isRead === true || isRead === 'true';
    }

    const [total, events, unreadCount] = await Promise.all([
      MonitoringEvent.countDocuments(query),
      MonitoringEvent.find(query).sort({ detectedAt: -1 }).skip(skip).limit(limitNum),
      MonitoringEvent.countDocuments({ userId, websiteId, isRead: false })
    ]);

    return {
      events: events.map((e) => e.toSafeObject()),
      unreadCount,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        totalPages: Math.ceil(total / limitNum) || 1
      }
    };
  }

  /**
   * Mark a single event as read
   */
  async markEventRead({ userId, eventId }) {
    if (!userId || !eventId) {
      throw new Error('userId and eventId are required.');
    }

    const event = await MonitoringEvent.findOneAndUpdate(
      { _id: eventId, userId },
      { $set: { isRead: true } },
      { returnDocument: 'after' }
    );

    if (!event) {
      const err = new Error('Event not found or unauthorized.');
      err.status = 404;
      throw err;
    }

    return event.toSafeObject();
  }

  /**
   * Mark all events for a website as read
   */
  async markAllEventsRead({ userId, websiteId }) {
    if (!userId || !websiteId) {
      throw new Error('userId and websiteId are required.');
    }

    const result = await MonitoringEvent.updateMany(
      { userId, websiteId, isRead: false },
      { $set: { isRead: true } }
    );

    return {
      success: true,
      modifiedCount: result.modifiedCount
    };
  }

  /**
   * Get monitoring summary stats for dashboard and monitoring header
   */
  async getMonitoringSummary({ userId, websiteId }) {
    if (!userId || !websiteId) {
      throw new Error('userId and websiteId are required.');
    }

    const [settings, totalScans, totalEvents, unreadCount, newCount, lostCount, changedCount, latestScan] =
      await Promise.all([
        this.getSettings({ userId, websiteId }),
        MonitoringScan.countDocuments({ userId, websiteId }),
        MonitoringEvent.countDocuments({ userId, websiteId }),
        MonitoringEvent.countDocuments({ userId, websiteId, isRead: false }),
        MonitoringEvent.countDocuments({ userId, websiteId, eventType: 'new_backlink' }),
        MonitoringEvent.countDocuments({ userId, websiteId, eventType: 'lost_backlink' }),
        MonitoringEvent.countDocuments({ userId, websiteId, eventType: 'backlink_changed' }),
        MonitoringScan.findOne({ userId, websiteId }).sort({ scanStartedAt: -1 })
      ]);

    return {
      settings,
      stats: {
        totalScans,
        totalEvents,
        unreadCount,
        newBacklinksCount: newCount,
        lostBacklinksCount: lostCount,
        changedBacklinksCount: changedCount,
        latestScan: latestScan ? latestScan.toSafeObject() : null
      }
    };
  }

  /**
   * Get all unread alerts for a user across all their websites (for header bell)
   */
  async getUnreadAlerts({ userId, limit = 10 }) {
    if (!userId) {
      throw new Error('userId is required.');
    }

    const [totalUnread, alerts] = await Promise.all([
      MonitoringEvent.countDocuments({ userId, isRead: false }),
      MonitoringEvent.find({ userId, isRead: false })
        .populate('websiteId', 'domain name')
        .sort({ detectedAt: -1 })
        .limit(limit)
    ]);

    return {
      totalUnread,
      alerts: alerts.map((a) => {
        const safe = a.toSafeObject();
        safe.website = a.websiteId
          ? {
              id: a.websiteId._id?.toString(),
              domain: a.websiteId.domain,
              name: a.websiteId.name
            }
          : null;
        return safe;
      })
    };
  }
}

export const monitoringService = new MonitoringService();
export default monitoringService;
