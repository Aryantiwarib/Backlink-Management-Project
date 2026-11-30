import crypto from 'crypto';
import dns from 'dns/promises';
import mongoose from 'mongoose';
import Website from '../models/Website.js';
import Campaign from '../models/Campaign.js';
import CampaignProspectAssignment from '../models/CampaignProspectAssignment.js';
import CampaignActivity from '../models/CampaignActivity.js';
import ScheduledFollowUp from '../models/ScheduledFollowUp.js';
import Prospect from '../models/Prospect.js';
import Backlink from '../models/Backlink.js';
import SeoSnapshot from '../models/SeoSnapshot.js';
import MonitoringSetting from '../models/MonitoringSetting.js';
import MonitoringScan from '../models/MonitoringScan.js';
import MonitoringEvent from '../models/MonitoringEvent.js';
import { normalizeWebsiteInput } from '../utils/domainHelper.js';
import { usageService, withUserResourceLock } from '../services/usageService.js';

/**
 * Add a new website
 * POST /api/websites
 */
export const createWebsite = async (req, res) => {
  try {
    const { name, url, description } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Website name is required.'
      });
    }

    if (!url || !url.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Website URL or domain is required.'
      });
    }

    // Normalize and extract domain
    let normalized;
    try {
      normalized = normalizeWebsiteInput(url);
    } catch (normError) {
      return res.status(400).json({
        success: false,
        message: normError.message
      });
    }

    const { domain, url: cleanUrl } = normalized;

    // Enforce cumulative website plan limit atomically
    const responsePayload = await withUserResourceLock(req.user._id, 'websites', async () => {
      // Check for duplicate domain under the same user before acquiring a slot
      const existing = await Website.findOne({
        userId: req.user._id,
        domain
      });

      if (existing) {
        return {
          status: 409,
          body: {
            success: false,
            message: `The domain "${domain}" is already registered in your account.`
          }
        };
      }

      const slot = await usageService.acquireCumulativeSlot(req.user._id, 'websites', 1);
      if (!slot.allowed) {
        return {
          status: 403,
          body: slot
        };
      }

      // Generate unique verification token
      const token = `linkora_${crypto.randomBytes(16).toString('hex')}`;

      // If user has no existing websites, make this one active by default
      const existingCount = slot.used;
      const isActive = existingCount === 0;

      const website = new Website({
        userId: req.user._id,
        name: name.trim(),
        domain,
        url: cleanUrl,
        description: description ? description.trim() : '',
        verificationStatus: 'pending',
        verificationToken: token,
        verificationMethod: 'DNS TXT',
        verifiedAt: null,
        isActive
      });

      try {
        await usageService.ensureCumulativeSlotActive(slot.reservationId, {
          userId: req.user._id,
          resourceKey: 'websites'
        });

        await website.save();
      } catch (saveErr) {
        if (saveErr.code === 'QUOTA_RESERVATION_EXPIRED') {
          return {
            status: 409,
            body: {
              success: false,
              code: 'QUOTA_RESERVATION_EXPIRED',
              message: saveErr.message
            }
          };
        }

        try {
          await usageService.releaseCumulativeSlot(req.user._id, 'websites', 1, {
            reservationId: slot.reservationId
          });
        } catch (releaseErr) {
          console.error('[WebsiteController] Failed to release websites slot after save failure:', releaseErr);
          saveErr.quotaReleaseError = releaseErr;
          if (saveErr.code !== 11000) {
            saveErr.message = `${saveErr.message} (quota release failed: ${releaseErr.message})`;
          }
        }

        if (saveErr.code === 11000) {
          return {
            status: 409,
            body: {
              success: false,
              message: `The domain "${domain}" is already registered in your account.`
            }
          };
        }
        throw saveErr;
      }

      // Phase B: Commit lease separately so transient lease-delete failures never roll back a saved Website
      try {
        const commitRes = await usageService.commitCumulativeSlot(slot.reservationId, {
          userId: req.user._id,
          resourceKey: 'websites'
        });
        if (commitRes?.expiredOrReclaimed) {
          await Website.deleteOne({ _id: website._id, userId: req.user._id });
          return {
            status: 409,
            body: {
              success: false,
              code: 'QUOTA_RESERVATION_EXPIRED',
              message: 'Quota reservation expired and was reclaimed before persistence completed. Please retry.'
            }
          };
        }
      } catch (commitErr) {
        console.error(
          '[WebsiteController] Website saved, but commitCumulativeSlot lease cleanup failed (auto-recovers via TTL/reconcile):',
          commitErr
        );
      }

      return {
        status: 201,
        body: {
          success: true,
          message: 'Website added successfully. Please verify your domain ownership.',
          data: website.toSafeObject ? website.toSafeObject(true) : website
        }
      };
    });

    return res.status(responsePayload.status).json(responsePayload.body);
  } catch (error) {
    console.error('Error creating website:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to add website.',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
};

/**
 * Get all websites for authenticated user
 * GET /api/websites
 */
export const getWebsites = async (req, res) => {
  try {
    const websites = await Website.find({
      userId: req.user._id,
      isDeleting: { $ne: true }
    }).sort({ createdAt: -1 });

    return res.status(200).json({
      success: true,
      count: websites.length,
      data: websites.map((w) => w.toSafeObject(false))
    });
  } catch (error) {
    console.error('Error fetching websites:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve websites.'
    });
  }
};

/**
 * Get active website for authenticated user
 * GET /api/websites/active
 */
export const getActiveWebsite = async (req, res) => {
  try {
    let activeWebsite = await Website.findOne({
      userId: req.user._id,
      isActive: true,
      isDeleting: { $ne: true }
    });

    // If none active but user has websites, set the most recent one active
    if (!activeWebsite) {
      activeWebsite = await Website.findOne({
        userId: req.user._id,
        isDeleting: { $ne: true }
      }).sort({ createdAt: -1 });
      if (activeWebsite) {
        activeWebsite.isActive = true;
        await activeWebsite.save();
      }
    }

    return res.status(200).json({
      success: true,
      data: activeWebsite ? activeWebsite.toSafeObject(false) : null
    });
  } catch (error) {
    console.error('Error fetching active website:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch active website.'
    });
  }
};

/**
 * Get single website details with verification record info
 * GET /api/websites/:id
 */
export const getWebsiteById = async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid website ID.'
      });
    }

    const website = await Website.findOne({
      _id: id,
      userId: req.user._id
    });

    if (!website) {
      return res.status(404).json({
        success: false,
        message: 'Website not found or access denied.'
      });
    }

    return res.status(200).json({
      success: true,
      data: website.toSafeObject(true)
    });
  } catch (error) {
    console.error('Error fetching website by ID:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch website details.'
    });
  }
};

/**
 * Update website details
 * PUT /api/websites/:id
 */
export const updateWebsite = async (req, res) => {
  try {
    const { id } = req.params;
    const { name, url, description } = req.body;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid website ID.'
      });
    }

    const website = await Website.findOne({
      _id: id,
      userId: req.user._id
    });

    if (!website) {
      return res.status(404).json({
        success: false,
        message: 'Website not found or access denied.'
      });
    }

    if (name && name.trim()) {
      website.name = name.trim();
    }

    if (description !== undefined) {
      website.description = description ? description.trim() : '';
    }

    // If URL is updated, re-normalize and check if domain changed
    if (url && url.trim()) {
      try {
        const normalized = normalizeWebsiteInput(url);
        if (normalized.domain !== website.domain) {
          // Check if user already has this new domain
          const conflict = await Website.findOne({
            userId: req.user._id,
            domain: normalized.domain,
            _id: { $ne: website._id }
          });

          if (conflict) {
            return res.status(409).json({
              success: false,
              message: `The domain "${normalized.domain}" is already registered in your account.`
            });
          }

          // Reset verification status if domain changed
          website.domain = normalized.domain;
          website.url = normalized.url;
          website.verificationStatus = 'pending';
          website.verifiedAt = null;
          website.verificationToken = `linkora_${crypto.randomBytes(16).toString('hex')}`;
        } else {
          website.url = normalized.url;
        }
      } catch (normError) {
        return res.status(400).json({
          success: false,
          message: normError.message
        });
      }
    }

    await website.save();

    return res.status(200).json({
      success: true,
      message: 'Website updated successfully.',
      data: website.toSafeObject(true)
    });
  } catch (error) {
    console.error('Error updating website:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to update website.'
    });
  }
};

/**
 * Delete website
 * DELETE /api/websites/:id
 */
export const deleteWebsite = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user._id;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid website ID.'
      });
    }

    const website = await Website.findOneAndUpdate(
      { _id: id, userId },
      { $set: { isDeleting: true } },
      { returnDocument: 'before' }
    );

    if (!website) {
      return res.status(404).json({
        success: false,
        message: 'Website not found or access denied.'
      });
    }

    const websiteId = website._id;
    const wasActive = website.isActive;

    // Delete child records strictly scoped to { userId, websiteId } BEFORE deleting Website
    // so partial failures remain retryable without double-releasing already-deleted counts.
    await Promise.all([
      CampaignProspectAssignment.deleteMany({ userId, websiteId }),
      CampaignActivity.deleteMany({ userId, websiteId }),
      ScheduledFollowUp.deleteMany({ userId, websiteId })
    ]);

    const campDeleteRes = await Campaign.deleteMany({ userId, websiteId });
    const campaignsDeleted = campDeleteRes?.deletedCount || 0;
    if (campaignsDeleted > 0) {
      await usageService.releaseCumulativeSlot(userId, 'campaigns', campaignsDeleted);
    }

    const prospectDeleteRes = await Prospect.deleteMany({ userId, websiteId });
    const prospectsDeleted = prospectDeleteRes?.deletedCount || 0;
    if (prospectsDeleted > 0) {
      await usageService.releaseCumulativeSlot(userId, 'savedProspects', prospectsDeleted);
    }

    const [backlinkRes, snapshotRes, eventRes, scanRes, settingRes] = await Promise.all([
      Backlink.deleteMany({ userId, websiteId }),
      SeoSnapshot.deleteMany({ userId, websiteId }),
      MonitoringEvent.deleteMany({ userId, websiteId }),
      MonitoringScan.deleteMany({ userId, websiteId }),
      MonitoringSetting.deleteMany({ userId, websiteId })
    ]);

    // Delete the Website last atomically so concurrent callers cannot double-release 'websites'
    const siteDeleteRes = await Website.deleteOne({ _id: websiteId, userId });
    const websitesDeleted = siteDeleteRes?.deletedCount || 0;
    if (websitesDeleted === 0) {
      return res.status(404).json({
        success: false,
        message: 'Website not found or already deleted.'
      });
    }

    await usageService.releaseCumulativeSlot(userId, 'websites', websitesDeleted);

    // If deleted website was active, select the next available one
    let nextActive = null;
    if (wasActive) {
      nextActive = await Website.findOne({ userId, isDeleting: { $ne: true } }).sort({ createdAt: -1 });
      if (nextActive) {
        nextActive.isActive = true;
        await nextActive.save();
      }
    }

    return res.status(200).json({
      success: true,
      message: `Website "${website.domain}" has been deleted.`,
      nextActiveWebsite: nextActive ? nextActive.toSafeObject(false) : null,
      cleanupSummary: {
        websitesDeleted,
        campaignsDeleted,
        prospectsDeleted,
        backlinksDeleted: backlinkRes?.deletedCount || 0,
        snapshotsDeleted: snapshotRes?.deletedCount || 0,
        monitoringEventsDeleted: eventRes?.deletedCount || 0,
        monitoringScansDeleted: scanRes?.deletedCount || 0,
        monitoringSettingsDeleted: settingRes?.deletedCount || 0
      }
    });
  } catch (error) {
    console.error('Error deleting website:', error);
    return res.status(500).json({
      success: false,
      code: error.code || 'WEBSITE_DELETE_FAILED',
      message: `Failed to delete website: ${error.message}`
    });
  }
};

/**
 * Set a website as active workspace
 * PUT /api/websites/:id/active
 */
export const setActiveWebsite = async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid website ID.'
      });
    }

    const website = await Website.findOne({
      _id: id,
      userId: req.user._id
    });

    if (!website) {
      return res.status(404).json({
        success: false,
        message: 'Website not found or access denied.'
      });
    }

    // Set all other websites for this user to inactive
    await Website.updateMany(
      { userId: req.user._id, _id: { $ne: website._id } },
      { $set: { isActive: false } }
    );

    website.isActive = true;
    await website.save();

    return res.status(200).json({
      success: true,
      message: `Active workspace switched to "${website.domain}".`,
      data: website.toSafeObject(false)
    });
  } catch (error) {
    console.error('Error setting active website:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to set active website.'
    });
  }
};

/**
 * Verify domain ownership using real DNS TXT query
 * POST /api/websites/:id/verify
 */
export const verifyDomain = async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid website ID.'
      });
    }

    const website = await Website.findOne({
      _id: id,
      userId: req.user._id
    });

    if (!website) {
      return res.status(404).json({
        success: false,
        message: 'Website not found or access denied.'
      });
    }

    if (website.verificationStatus === 'verified') {
      return res.status(200).json({
        success: true,
        message: 'Domain is already verified.',
        data: website.toSafeObject(true)
      });
    }

    const expectedHost = `_linkora-verification.${website.domain}`;
    const expectedValue = `linkora-verification=${website.verificationToken}`;
    const tokenOnly = website.verificationToken;

    // Collect all TXT records from both subdomain and root domain
    const foundRecords = [];
    let lookupSuccess = false;

    // Lookup 1: Dedicated verification subdomain
    try {
      const records1 = await dns.resolveTxt(expectedHost);
      const flattened1 = records1.map((chunk) => chunk.join(''));
      foundRecords.push(...flattened1);
    } catch (err1) {
      // Ignore ENOTFOUND / ENODATA, continue to root fallback
    }

    // Lookup 2: Fallback on root domain in case user added TXT to apex
    try {
      const records2 = await dns.resolveTxt(website.domain);
      const flattened2 = records2.map((chunk) => chunk.join(''));
      foundRecords.push(...flattened2);
    } catch (err2) {
      // Ignore
    }

    // Check if any TXT record matches
    const matched = foundRecords.some((rec) => {
      const clean = rec.trim();
      return (
        clean === expectedValue ||
        clean === tokenOnly ||
        clean.includes(expectedValue) ||
        clean.includes(tokenOnly)
      );
    });

    if (matched) {
      website.verificationStatus = 'verified';
      website.verifiedAt = new Date();
      await website.save();

      return res.status(200).json({
        success: true,
        message: `Domain ${website.domain} verified successfully! Ownership has been confirmed.`,
        data: website.toSafeObject(true)
      });
    }

    // If record not found or doesn't match
    return res.status(400).json({
      success: false,
      message: `DNS TXT record not found for "${website.domain}".`,
      details: {
        host: expectedHost,
        expectedValue,
        recordsFound: foundRecords.length > 0 ? foundRecords.slice(0, 5) : ['No TXT records found'],
        tip: 'DNS changes typically propagate within a few minutes, but can take up to 24-48 hours depending on TTL and DNS provider. Please check your DNS settings and retry.'
      }
    });
  } catch (error) {
    console.error('Error during domain verification:', error);
    return res.status(500).json({
      success: false,
      message: 'An unexpected error occurred while querying DNS. Please try again.',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
};
