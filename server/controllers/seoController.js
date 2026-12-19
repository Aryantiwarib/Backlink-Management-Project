import { seoService } from '../services/seo/seoService.js';
import { backlinkStorageService } from '../services/backlinkStorageService.js';
import { resolveUserWebsite } from '../utils/websiteResolver.js';
import { usageService } from '../services/usageService.js';
import { subscriptionService } from '../services/subscriptionService.js';

export { resolveUserWebsite };

/**
 * Check provider integration status
 * GET /api/seo/provider-status
 */
export const getProviderStatus = (req, res) => {
  try {
    const status = seoService.getProviderStatus();
    return res.status(200).json({
      success: true,
      data: status
    });
  } catch (error) {
    console.error('Error fetching SEO provider status:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve SEO provider status.'
    });
  }
};

/**
 * Fetch SEO overview for the active/selected website and persist to MongoDB
 * GET /api/seo/overview
 */
export const getOverview = async (req, res) => {
  let reservedSeo = false;
  try {
    const website = await resolveUserWebsite(req);
    const forceRefresh = req.query.force === 'true';

    // If live refresh explicitly requested, reserve 1 SEO analysis quota
    if (forceRefresh) {
      const reservation = await usageService.reserveUsage(req.user._id, 'seoAnalyses', 1);
      if (!reservation.allowed) {
        return res.status(403).json(reservation);
      }
      reservedSeo = true;
    }

    // 1. Fetch normalized metrics from active provider (or in-memory cache)
    const result = await seoService.getOverview(website.domain, { forceRefresh });

    // If returned from in-memory cache, do not charge quota
    if (reservedSeo && result.cached) {
      await usageService.releaseUsage(req.user._id, 'seoAnalyses', 1);
      reservedSeo = false;
    }

    // 2. Persist to MongoDB (SeoSnapshot & Backlinks)
    let storage = {
      snapshotSaved: false,
      backlinksSaved: 0
    };

    try {
      // Save SEO snapshot in MongoDB (handles duplicate prevention)
      const activeProviderId = result.providerId || seoService.provider?.id || 'dataforseo';
      const snapshotResult = await backlinkStorageService.saveSnapshot({
        userId: req.user._id,
        websiteId: website._id,
        domain: website.domain,
        seoData: result,
        provider: activeProviderId
      });

      // Also attempt to fetch and persist individual backlink rows if provider provides them
      let backlinkRows = [];
      let rowFetchWarning = null;
      try {
        backlinkRows = await seoService.fetchBacklinks(website.domain, {
          limit: 50,
          forceRefresh
        });
      } catch (linkErr) {
        // Individual link rows may fail independently (e.g., tier or row-endpoint restriction); do not invalidate snapshot
        console.warn(`[SEO Overview] Row-level link fetch warning: ${linkErr.message}`);
        rowFetchWarning = linkErr.message;
      }

      let backlinkSaveResult = {
        upsertedCount: 0,
        updatedCount: 0,
        totalProcessed: 0,
        backlinkWarning: null
      };
      if (Array.isArray(backlinkRows) && backlinkRows.length > 0) {
        backlinkSaveResult = await backlinkStorageService.persistBacklinksWithQuota({
          userId: req.user._id,
          websiteId: website._id,
          backlinksList: backlinkRows,
          provider: activeProviderId
        });
      }

      storage = {
        snapshotSaved: true,
        snapshotId: snapshotResult.snapshot?.id || snapshotResult.snapshot?._id,
        snapshotDate: snapshotResult.snapshot?.snapshotDate,
        isNewSnapshot: snapshotResult.isNew,
        updatedExistingSnapshot: snapshotResult.updatedExisting,
        backlinksSaved: backlinkSaveResult.upsertedCount,
        backlinksUpdated: backlinkSaveResult.updatedCount || 0,
        totalProcessedBacklinks: backlinkSaveResult.totalProcessed,
        backlinkWarning: backlinkSaveResult.backlinkWarning || rowFetchWarning || null
      };
    } catch (storageError) {
      // Log DB failure without failing the user's data presentation
      console.error('[SEO Overview] Database storage error:', storageError.message);
      storage.storageError = storageError.message;
    }

    return res.status(200).json({
      ...result,
      website: {
        id: website._id.toString(),
        name: website.name,
        domain: website.domain,
        verificationStatus: website.verificationStatus
      },
      storage
    });
  } catch (error) {
    if (reservedSeo) {
      try {
        await usageService.releaseUsage(req.user._id, 'seoAnalyses', 1);
      } catch (_) {}
    }
    return handleSeoError(error, res);
  }
};

/**
 * Fetch domain-level metrics
 * GET /api/seo/domain-metrics
 */
export const getDomainMetrics = async (req, res) => {
  try {
    const website = await resolveUserWebsite(req);
    const forceRefresh = req.query.force === 'true';

    const result = await seoService.getDomainMetrics(website.domain, { forceRefresh });

    return res.status(200).json({
      ...result,
      website: {
        id: website._id.toString(),
        name: website.name,
        domain: website.domain,
        verificationStatus: website.verificationStatus
      }
    });
  } catch (error) {
    return handleSeoError(error, res);
  }
};

/**
 * Fetch detailed backlink summary
 * GET /api/seo/backlink-summary
 */
export const getBacklinkSummary = async (req, res) => {
  try {
    const website = await resolveUserWebsite(req);
    const forceRefresh = req.query.force === 'true';

    const result = await seoService.getBacklinkSummary(website.domain, { forceRefresh });

    return res.status(200).json({
      ...result,
      website: {
        id: website._id.toString(),
        name: website.name,
        domain: website.domain,
        verificationStatus: website.verificationStatus
      }
    });
  } catch (error) {
    return handleSeoError(error, res);
  }
};

/**
 * Retrieve the latest saved SEO snapshot from MongoDB
 * GET /api/seo/snapshots/latest
 */
export const getLatestSnapshot = async (req, res) => {
  try {
    const website = await resolveUserWebsite(req);

    const snapshot = await backlinkStorageService.getLatestSnapshot({
      userId: req.user._id,
      websiteId: website._id
    });

    return res.status(200).json({
      success: true,
      website: {
        id: website._id.toString(),
        name: website.name,
        domain: website.domain
      },
      data: snapshot
    });
  } catch (error) {
    return handleSeoError(error, res);
  }
};

/**
 * Retrieve historical SEO snapshots for growth charts / comparisons
 * GET /api/seo/snapshots/history
 */
export const getSnapshotHistory = async (req, res) => {
  try {
    const website = await resolveUserWebsite(req);
    const { limit, startDate, endDate } = req.query;

    // Enforce plan historical analytics window at the query level
    const { plan } = await subscriptionService.getUserPlan(req.user._id);
    const maxDays = plan.features?.historicalAnalyticsDays || 7;
    const minAllowedDate = new Date(Date.now() - maxDays * 24 * 60 * 60 * 1000);

    let effectiveStartDate = startDate ? new Date(startDate) : minAllowedDate;
    if (effectiveStartDate < minAllowedDate) {
      effectiveStartDate = minAllowedDate;
    }

    const snapshots = await backlinkStorageService.getSnapshotHistory({
      userId: req.user._id,
      websiteId: website._id,
      limit,
      startDate: effectiveStartDate,
      endDate
    });

    return res.status(200).json({
      success: true,
      website: {
        id: website._id.toString(),
        name: website.name,
        domain: website.domain
      },
      count: snapshots.length,
      data: snapshots
    });
  } catch (error) {
    return handleSeoError(error, res);
  }
};

/**
 * Trigger an explicit live SEO fetch and save snapshot & backlinks
 * POST /api/seo/sync
 */
export const syncSeoData = async (req, res) => {
  let reservedSeo = false;
  try {
    const website = await resolveUserWebsite(req);

    // Reserve 1 SEO analysis quota before executing live provider fetch
    const seoReservation = await usageService.reserveUsage(req.user._id, 'seoAnalyses', 1);
    if (!seoReservation.allowed) {
      return res.status(403).json(seoReservation);
    }
    reservedSeo = true;

    // Bypass in-memory cache to guarantee a fresh live provider query
    const overview = await seoService.getOverview(website.domain, { forceRefresh: true });

    // Save snapshot
    const activeProviderId = overview.providerId || seoService.provider?.id || 'dataforseo';
    const snapshotResult = await backlinkStorageService.saveSnapshot({
      userId: req.user._id,
      websiteId: website._id,
      domain: website.domain,
      seoData: overview,
      provider: activeProviderId
    });

    // Fetch backlinks and persist strictly within atomic backlinkRows quota
    // Existing backlinks always update without consuming quota; new rows reserve quota upfront.
    let backlinkRows = [];
    let backlinkWarning = null;

    try {
      backlinkRows = await seoService.fetchBacklinks(website.domain, {
        limit: 50,
        forceRefresh: true
      });
    } catch (e) {
      console.warn(`[Sync SEO] Backlink row fetch note: ${e.message}`);
      backlinkWarning = e.message;
    }

    const backlinkSaveResult = await backlinkStorageService.persistBacklinksWithQuota({
      userId: req.user._id,
      websiteId: website._id,
      backlinksList: backlinkRows,
      provider: activeProviderId
    });

    if (backlinkSaveResult.backlinkWarning && !backlinkWarning) {
      backlinkWarning = backlinkSaveResult.backlinkWarning;
    }

    return res.status(200).json({
      success: true,
      message: `Successfully synchronized SEO data and backlinks for ${website.domain}.`,
      website: {
        id: website._id.toString(),
        name: website.name,
        domain: website.domain
      },
      snapshot: snapshotResult.snapshot,
      backlinksSaved: backlinkSaveResult.upsertedCount,
      backlinksUpdated: backlinkSaveResult.updatedCount || 0,
      totalProcessedBacklinks: backlinkSaveResult.totalProcessed,
      backlinkWarning,
      overview
    });
  } catch (error) {
    if (reservedSeo) {
      try {
        await usageService.releaseUsage(req.user._id, 'seoAnalyses', 1);
      } catch (_) {}
    }
    return handleSeoError(error, res);
  }
};

/**
 * Standardized SEO Error Handler
 */
function handleSeoError(error, res) {
  const status = error.status || 500;
  console.error(`[SEO API Error] (${status}):`, error.message);

  if (error.code === 'PROVIDER_UNCONFIGURED') {
    const isMoz = (process.env.SEO_PROVIDER || 'dataforseo').toLowerCase().trim() === 'moz';
    return res.status(503).json({
      success: false,
      code: 'PROVIDER_UNCONFIGURED',
      message: error.message,
      setup: error.setup || (isMoz
        ? {
            provider: 'Moz API',
            requiredEnvVars: ['MOZ_API_TOKEN', 'SEO_PROVIDER'],
            signupUrl: 'https://moz.com/api/dashboard',
            docsUrl: 'https://moz.com/api/docs'
          }
        : {
            provider: 'DataForSEO',
            requiredEnvVars: ['DATAFORSEO_LOGIN', 'DATAFORSEO_PASSWORD', 'SEO_PROVIDER'],
            signupUrl: 'https://app.dataforseo.com/register',
            docsUrl: 'https://docs.dataforseo.com/v3/backlinks/summary/live/'
          })
    });
  }

  if (error.code === 'PROVIDER_AUTH_FAILED') {
    return res.status(401).json({
      success: false,
      code: 'PROVIDER_AUTH_FAILED',
      message: error.message
    });
  }

  if (error.code === 'PROVIDER_FORBIDDEN') {
    return res.status(403).json({
      success: false,
      code: 'PROVIDER_FORBIDDEN',
      message: error.message
    });
  }

  if (error.code === 'PROVIDER_INSUFFICIENT_FUNDS') {
    return res.status(402).json({
      success: false,
      code: 'PROVIDER_INSUFFICIENT_FUNDS',
      message: error.message
    });
  }

  if (error.code === 'PROVIDER_RATE_LIMIT' || error.code === 'RATE_LIMIT_COOLDOWN') {
    return res.status(429).json({
      success: false,
      code: error.code,
      message: error.message
    });
  }

  return res.status(status).json({
    success: false,
    code: error.code || 'SEO_REQUEST_FAILED',
    message: error.message || 'An unexpected error occurred while processing SEO request.'
  });
}
