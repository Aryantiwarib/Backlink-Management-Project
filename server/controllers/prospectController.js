import mongoose from 'mongoose';
import Website from '../models/Website.js';
import Prospect, { normalizeDomain } from '../models/Prospect.js';
import { discoveryService } from '../services/discovery/discoveryService.js';
import { prospectService } from '../services/discovery/prospectService.js';
import { usageService, withUserResourceLock } from '../services/usageService.js';
import { subscriptionService } from '../services/subscriptionService.js';

/**
 * Validate website ownership helper
 */
async function validateWebsite(websiteId, userId) {
  if (!websiteId || !mongoose.Types.ObjectId.isValid(websiteId)) {
    const err = new Error('Invalid website ID format.');
    err.status = 400;
    throw err;
  }

  const website = await Website.findOne({ _id: websiteId, userId });
  if (!website) {
    const err = new Error('Website not found or does not belong to the authenticated user.');
    err.status = 404;
    throw err;
  }
  return website;
}

/**
 * GET /api/prospects/discovery/status
 */
export async function getDiscoveryStatus(req, res, next) {
  try {
    const status = discoveryService.getDiscoveryStatus();
    return res.status(200).json({
      success: true,
      status
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/prospects/:websiteId/discover/competitor
 */
export async function discoverCompetitors(req, res, next) {
  let reserved = false;
  try {
    const userId = req.user._id;
    const websiteId = req.params?.websiteId || req.body?.websiteId;
    const { competitorDomains, limit } = req.body;

    await validateWebsite(websiteId, userId);

    // Reserve 1 competitor analysis quota
    const reservation = await usageService.reserveUsage(userId, 'competitorAnalyses', 1);
    if (!reservation.allowed) {
      return res.status(403).json(reservation);
    }
    reserved = true;

    const result = await discoveryService.discoverCompetitorProspects({
      userId,
      websiteId,
      competitorDomains: Array.isArray(competitorDomains)
        ? competitorDomains
        : typeof competitorDomains === 'string'
        ? competitorDomains.split(',').map((d) => d.trim()).filter(Boolean)
        : [],
      limit: parseInt(limit, 10) || 30
    });

    return res.status(200).json(result);
  } catch (err) {
    if (reserved) {
      try {
        await usageService.releaseUsage(req.user._id, 'competitorAnalyses', 1);
      } catch (_) {}
    }
    next(err);
  }
}

/**
 * POST /api/prospects/:websiteId/discover/keyword
 */
export async function discoverKeywords(req, res, next) {
  try {
    const userId = req.user._id;
    const websiteId = req.params?.websiteId || req.body?.websiteId;
    const { keyword, limit } = req.body;

    await validateWebsite(websiteId, userId);

    const result = await discoveryService.discoverKeywordProspects({
      userId,
      websiteId,
      keyword,
      limit: parseInt(limit, 10) || 20
    });

    return res.status(200).json(result);
  } catch (err) {
    if (err.code === 'DISCOVERY_PROVIDER_UNCONFIGURED') {
      return res.status(503).json({
        success: false,
        code: 'DISCOVERY_PROVIDER_UNCONFIGURED',
        message: err.message,
        details: err.details
      });
    }
    next(err);
  }
}

/**
 * POST /api/prospects/:websiteId/enrich
 */
export async function enrichDomain(req, res, next) {
  try {
    const userId = req.user._id;
    const websiteId = req.params?.websiteId || req.body?.websiteId;
    const { domain } = req.body;

    await validateWebsite(websiteId, userId);

    const result = await discoveryService.enrichDomain({
      userId,
      websiteId,
      domain
    });

    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/prospects/:websiteId
 * Save a single prospect
 */
export async function saveProspect(req, res, next) {
  try {
    const userId = req.user._id;
    const websiteId = req.params?.websiteId || req.body?.websiteId;

    await validateWebsite(websiteId, userId);

    const domain = normalizeDomain(req.body?.prospectDomain || req.body?.prospectUrl);
    if (!domain) {
      return res.status(400).json({ success: false, message: 'A valid prospect domain or URL is required.' });
    }

    const responsePayload = await withUserResourceLock(userId, 'savedProspects', async () => {
      const existing = await Prospect.findOne({ userId, websiteId, prospectDomain: domain });
      let slotAcquired = false;
      if (!existing) {
        const slot = await usageService.acquireCumulativeSlot(userId, 'savedProspects', 1);
        if (!slot.allowed) {
          return { status: 403, body: slot };
        }
        slotAcquired = true;
      }

      try {
        const result = await prospectService.saveProspect({
          userId,
          websiteId,
          prospectData: req.body
        });

        // If a concurrent request inserted this domain first, release our extra slot
        if (slotAcquired && !result.isNew) {
          try {
            await usageService.releaseCumulativeSlot(userId, 'savedProspects', 1);
          } catch (_) {}
        }

        return {
          status: 200,
          body: {
            success: true,
            message: result.isNew ? 'Prospect saved successfully.' : 'Prospect updated.',
            ...result
          }
        };
      } catch (saveErr) {
        if (slotAcquired) {
          try {
            await usageService.releaseCumulativeSlot(userId, 'savedProspects', 1);
          } catch (_) {}
        }
        throw saveErr;
      }
    });

    return res.status(responsePayload.status).json(responsePayload.body);
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/prospects/:websiteId/bulk-save
 */
export async function bulkSaveProspects(req, res, next) {
  try {
    const userId = req.user._id;
    const websiteId = req.params?.websiteId || req.body?.websiteId;
    const prospectsList = req.body?.prospectsList || req.body?.prospects;

    await validateWebsite(websiteId, userId);

    const list = Array.isArray(prospectsList) ? prospectsList : [];
    if (list.length === 0) {
      return res.status(200).json({ success: true, totalProcessed: 0, savedCount: 0, existingCount: 0, prospects: [] });
    }

    const responsePayload = await withUserResourceLock(userId, 'savedProspects', async () => {
      // Check how many of incoming prospects are truly new vs already existing
      const candidateDomains = list
        .map(p => normalizeDomain(p.prospectDomain || p.prospectUrl))
        .filter(Boolean);

      const existingRecords = await Prospect.find({
        userId,
        websiteId,
        prospectDomain: { $in: candidateDomains }
      }, 'prospectDomain').lean();

      const existingSet = new Set(existingRecords.map(r => r.prospectDomain));
      const newDomains = new Set();
      candidateDomains.forEach(d => {
        if (!existingSet.has(d)) newDomains.add(d);
      });

      const newCount = newDomains.size;
      let reservedSlots = 0;
      if (newCount > 0) {
        const batchSlot = await usageService.acquireCumulativeSlot(userId, 'savedProspects', newCount);
        if (!batchSlot.allowed) {
          return { status: 403, body: batchSlot };
        }
        reservedSlots = newCount;
      }

      try {
        const result = await prospectService.bulkSave({
          userId,
          websiteId,
          prospectsList: list
        });

        const actualCreated = result.savedCount || 0;
        if (reservedSlots > actualCreated) {
          try {
            await usageService.releaseCumulativeSlot(userId, 'savedProspects', reservedSlots - actualCreated);
          } catch (_) {}
        }

        return {
          status: 200,
          body: result
        };
      } catch (saveErr) {
        if (reservedSlots > 0) {
          try {
            await usageService.releaseCumulativeSlot(userId, 'savedProspects', reservedSlots);
          } catch (_) {}
        }
        throw saveErr;
      }
    });

    return res.status(responsePayload.status).json(responsePayload.body);
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/prospects/:websiteId
 * Retrieve saved prospects with search, filters, sorting, and pagination
 */
export async function getSavedProspects(req, res, next) {
  try {
    const userId = req.user._id;
    const websiteId = req.params?.websiteId || req.body?.websiteId;
    const {
      page,
      limit,
      search,
      status,
      source,
      minDA,
      maxDA,
      minScore,
      maxScore,
      sortBy,
      sortOrder
    } = req.query;

    await validateWebsite(websiteId, userId);

    const result = await prospectService.getSavedProspects({
      userId,
      websiteId,
      page,
      limit,
      search,
      status,
      source,
      minDA,
      maxDA,
      minScore,
      maxScore,
      sortBy,
      sortOrder
    });

    return res.status(200).json({
      success: true,
      ...result
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/prospects/:websiteId/stats
 */
export async function getStats(req, res, next) {
  try {
    const userId = req.user._id;
    const websiteId = req.params?.websiteId || req.body?.websiteId;

    await validateWebsite(websiteId, userId);

    const stats = await prospectService.getStats({ userId, websiteId });

    return res.status(200).json({
      success: true,
      stats
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/prospects/:websiteId/:prospectId
 */
export async function getProspectById(req, res, next) {
  try {
    const userId = req.user._id;
    const { websiteId, prospectId } = req.params;

    await validateWebsite(websiteId, userId);

    const prospect = await prospectService.getProspectById({
      userId,
      websiteId,
      prospectId
    });

    return res.status(200).json({
      success: true,
      prospect
    });
  } catch (err) {
    next(err);
  }
}

/**
 * PATCH /api/prospects/:websiteId/:prospectId
 */
export async function updateProspect(req, res, next) {
  try {
    const userId = req.user._id;
    const { websiteId, prospectId } = req.params;
    const { status, notes, tags, contactEmail } = req.body;

    await validateWebsite(websiteId, userId);

    const prospect = await prospectService.updateProspect({
      userId,
      websiteId,
      prospectId,
      status,
      notes,
      tags,
      contactEmail
    });

    return res.status(200).json({
      success: true,
      message: 'Prospect updated successfully.',
      prospect
    });
  } catch (err) {
    next(err);
  }
}

/**
 * DELETE /api/prospects/:websiteId/:prospectId
 */
export async function deleteProspect(req, res, next) {
  try {
    const userId = req.user._id;
    const { websiteId, prospectId } = req.params;

    await validateWebsite(websiteId, userId);

    const result = await prospectService.deleteProspect({
      userId,
      websiteId,
      prospectId
    });

    return res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/prospects/:websiteId/bulk-update
 */
export async function bulkUpdateStatus(req, res, next) {
  try {
    const userId = req.user._id;
    const websiteId = req.params?.websiteId || req.body?.websiteId;
    const { prospectIds, status } = req.body;

    await validateWebsite(websiteId, userId);

    const result = await prospectService.bulkUpdateStatus({
      userId,
      websiteId,
      prospectIds,
      status
    });

    return res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/prospects/:websiteId/bulk-delete
 */
export async function bulkDelete(req, res, next) {
  try {
    const userId = req.user._id;
    const websiteId = req.params?.websiteId || req.body?.websiteId;
    const { prospectIds } = req.body;

    await validateWebsite(websiteId, userId);

    const result = await prospectService.bulkDelete({
      userId,
      websiteId,
      prospectIds
    });

    return res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/prospects/:websiteId/export/csv
 */
export async function exportCsv(req, res, next) {
  try {
    const userId = req.user._id;
    const websiteId = req.params?.websiteId || req.body?.websiteId;
    const { search, status, source } = req.query;

    const { plan } = await subscriptionService.getUserPlan(userId);
    if (!plan.features || !plan.features.exportCsv) {
      return res.status(403).json({
        success: false,
        error: 'FEATURE_NOT_AVAILABLE',
        code: 'FEATURE_NOT_AVAILABLE',
        feature: 'exportCsv',
        plan: plan.id,
        message: `CSV export is not included in your ${plan.name} plan. Upgrade to Starter, Growth, or Agency to enable CSV exports.`
      });
    }

    const website = await validateWebsite(websiteId, userId);

    const csvData = await prospectService.exportCsv({
      userId,
      websiteId,
      search,
      status,
      source
    });

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="linkora-prospects-${website.domain}-${new Date().toISOString().split('T')[0]}.csv"`
    );
    return res.status(200).send(csvData);
  } catch (err) {
    next(err);
  }
}
