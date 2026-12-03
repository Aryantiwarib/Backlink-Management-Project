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

  const website = await Website.findOne({
    _id: websiteId,
    userId,
    isDeleting: { $ne: true }
  });
  if (!website || website.isDeleting === true) {
    const err = new Error('Website not found or does not belong to the authenticated user.');
    err.status = 404;
    throw err;
  }
  return website;
}

/**
 * Validate website ownership and active (non-deleting) state for write operations,
 * responding cleanly with structured 400/404 payloads without invoking unexpected error middleware.
 */
async function ensureWritableWebsite(websiteId, userId, res) {
  if (!websiteId || !mongoose.Types.ObjectId.isValid(websiteId)) {
    res.status(400).json({
      success: false,
      message: 'Invalid website ID format.'
    });
    return null;
  }

  const website = await Website.findOne({ _id: websiteId, userId });
  if (!website || website.isDeleting === true) {
    res.status(404).json({
      success: false,
      code: website?.isDeleting ? 'WEBSITE_DELETED' : 'WEBSITE_NOT_FOUND',
      message: website?.isDeleting
        ? 'Website is currently being deleted.'
        : 'Website not found or does not belong to the authenticated user.'
    });
    return null;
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

    const website = await ensureWritableWebsite(websiteId, userId, res);
    if (!website) return;

    const domain = normalizeDomain(req.body?.prospectDomain || req.body?.prospectUrl);
    if (!domain) {
      return res.status(400).json({ success: false, message: 'A valid prospect domain or URL is required.' });
    }

    const responsePayload = await withUserResourceLock(userId, 'savedProspects', async () => {
      const existing = await Prospect.findOne({ userId, websiteId, prospectDomain: domain });
      let slotAcquired = false;
      let reservationId = null;
      if (!existing) {
        const slot = await usageService.acquireCumulativeSlot(userId, 'savedProspects', 1);
        if (!slot.allowed) {
          return { status: 403, body: slot };
        }
        slotAcquired = true;
        reservationId = slot.reservationId || null;
      }

      // Phase A: Persist prospect while reservation lease and parent website remain valid
      let result;
      try {
        if (slotAcquired && reservationId) {
          await usageService.ensureCumulativeSlotActive(reservationId, {
            userId,
            resourceKey: 'savedProspects'
          });
        }

        const parentSite = await Website.findOne({
          _id: websiteId,
          userId,
          isDeleting: { $ne: true }
        });
        if (!parentSite || parentSite.isDeleting === true) {
          const delErr = new Error('Website not found or is currently being deleted.');
          delErr.status = 404;
          delErr.code = 'WEBSITE_DELETED';
          throw delErr;
        }

        result = await prospectService.saveProspect({
          userId,
          websiteId,
          prospectData: req.body
        });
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

        if (slotAcquired) {
          try {
            await usageService.releaseCumulativeSlot(userId, 'savedProspects', 1, {
              reservationId
            });
          } catch (releaseErr) {
            console.error('[ProspectController] Failed to release savedProspects slot after save failure:', releaseErr);
            saveErr.quotaReleaseError = releaseErr;
            saveErr.message = `${saveErr.message} (quota release failed: ${releaseErr.message})`;
          }
        }

        if (saveErr.code === 'WEBSITE_DELETED') {
          return {
            status: 404,
            body: {
              success: false,
              code: 'WEBSITE_DELETED',
              message: saveErr.message
            }
          };
        }
        throw saveErr;
      }

      // Post-save fence against concurrent deleteWebsite whenever a new prospect was inserted
      if (result.isNew) {
        const parentAfterSave = await Website.findOne({
          _id: websiteId,
          userId,
          isDeleting: { $ne: true }
        });
        if (!parentAfterSave || parentAfterSave.isDeleting === true) {
          const compId = result.prospect?.id || result.prospect?._id;
          const compDel = compId
            ? await Prospect.deleteOne({ _id: compId, userId, websiteId })
            : { deletedCount: 0 };
          if (slotAcquired) {
            if ((compDel?.deletedCount || 0) > 0) {
              await usageService.releaseCumulativeSlot(userId, 'savedProspects', 1, {
                reservationId
              });
            } else if (reservationId) {
              try {
                await usageService.commitCumulativeSlot(reservationId, {
                  userId,
                  resourceKey: 'savedProspects'
                });
              } catch (commitErr) {
                console.error('[ProspectController] Lease cleanup error after concurrent website deletion:', commitErr);
              }
            }
          }
          return {
            status: 404,
            body: {
              success: false,
              code: 'WEBSITE_DELETED',
              message: 'Website is being deleted; prospect save was aborted.'
            }
          };
        }
      }

      // Phase B: Commit or release duplicate reservation separately from save error handling
      if (slotAcquired && !result.isNew) {
        try {
          await usageService.releaseCumulativeSlot(userId, 'savedProspects', 1, {
            reservationId
          });
        } catch (releaseErr) {
          console.error('[ProspectController] Failed to release duplicate prospect slot:', releaseErr);
          const err = new Error(`Prospect updated, but failed to release unused quota slot: ${releaseErr.message}`);
          err.code = 'QUOTA_RELEASE_FAILED';
          err.status = 500;
          err.cause = releaseErr;
          throw err;
        }
      } else if (slotAcquired && reservationId) {
        try {
          const commitRes = await usageService.commitCumulativeSlot(reservationId, {
            userId,
            resourceKey: 'savedProspects'
          });
          if (commitRes?.expiredOrReclaimed) {
            const compId = result.prospect?.id || result.prospect?._id;
            if (compId) {
              await Prospect.deleteOne({ _id: compId, userId, websiteId });
            }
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
            '[ProspectController] Prospect saved, but commitCumulativeSlot lease cleanup failed (auto-recovers via TTL/reconcile):',
            commitErr
          );
        }
      }

      return {
        status: 200,
        body: {
          success: true,
          message: result.isNew ? 'Prospect saved successfully.' : 'Prospect updated.',
          ...result
        }
      };
    });

    return res.status(responsePayload.status).json(responsePayload.body);
  } catch (err) {
    next(err);
  }
}

export const BULK_SAVE_CHUNK_SIZE = 20;

/**
 * POST /api/prospects/:websiteId/bulk-save
 */
export async function bulkSaveProspects(req, res, next) {
  try {
    const userId = req.user._id;
    const websiteId = req.params?.websiteId || req.body?.websiteId;
    const prospectsList = req.body?.prospectsList || req.body?.prospects;

    const website = await ensureWritableWebsite(websiteId, userId, res);
    if (!website) return;

    const list = Array.isArray(prospectsList) ? prospectsList : [];
    if (list.length === 0) {
      return res.status(200).json({ success: true, totalProcessed: 0, savedCount: 0, existingCount: 0, prospects: [] });
    }

    const responsePayload = await withUserResourceLock(userId, 'savedProspects', async () => {
      // Preflight full-batch capacity check so clearly over-limit bulk requests fail fast without partial writes
      const allCandidateDomains = list
        .map((p) => normalizeDomain(p.prospectDomain || p.prospectUrl))
        .filter(Boolean);

      const allExistingRecords = await Prospect.find(
        {
          userId,
          websiteId,
          prospectDomain: { $in: allCandidateDomains }
        },
        'prospectDomain'
      ).lean();
      const allExistingSet = new Set(allExistingRecords.map((r) => r.prospectDomain));
      const allNewDomains = new Set();
      for (const d of allCandidateDomains) {
        if (!allExistingSet.has(d)) allNewDomains.add(d);
      }

      if (allNewDomains.size > 0) {
        const preflight = await usageService.checkQuota(userId, 'savedProspects', allNewDomains.size);
        if (!preflight.allowed) {
          return { status: 403, body: preflight };
        }
      }

      const allProspects = [];
      let totalProcessed = 0;
      let totalSavedCount = 0;
      let totalExistingCount = 0;
      let chunksProcessed = 0;

      for (let start = 0; start < list.length; start += BULK_SAVE_CHUNK_SIZE) {
        const chunk = list.slice(start, start + BULK_SAVE_CHUNK_SIZE);

        const parentBeforeChunk = await Website.findOne({
          _id: websiteId,
          userId,
          isDeleting: { $ne: true }
        });
        if (!parentBeforeChunk || parentBeforeChunk.isDeleting === true) {
          if (chunksProcessed === 0) {
            return {
              status: 404,
              body: {
                success: false,
                code: 'WEBSITE_DELETED',
                message: 'Website not found or is currently being deleted.'
              }
            };
          }
          return {
            status: 200,
            body: {
              success: true,
              partialSuccess: true,
              websiteDeleted: true,
              totalProcessed,
              savedCount: totalSavedCount,
              existingCount: totalExistingCount,
              prospects: allProspects
            }
          };
        }

        const chunkDomains = chunk
          .map((p) => normalizeDomain(p.prospectDomain || p.prospectUrl))
          .filter(Boolean);

        const existingChunkRecords = await Prospect.find(
          {
            userId,
            websiteId,
            prospectDomain: { $in: chunkDomains }
          },
          'prospectDomain'
        ).lean();
        const existingChunkSet = new Set(existingChunkRecords.map((r) => r.prospectDomain));
        const newChunkDomains = new Set();
        for (const d of chunkDomains) {
          if (!existingChunkSet.has(d)) newChunkDomains.add(d);
        }

        const newInChunk = newChunkDomains.size;
        let chunkReservationId = null;

        if (newInChunk > 0) {
          const chunkSlot = await usageService.acquireCumulativeSlot(userId, 'savedProspects', newInChunk);
          if (!chunkSlot.allowed) {
            if (chunksProcessed === 0) {
              return { status: 403, body: chunkSlot };
            }
            return {
              status: 200,
              body: {
                success: true,
                partialSuccess: true,
                quotaExceeded: true,
                quotaError: chunkSlot,
                totalProcessed,
                savedCount: totalSavedCount,
                existingCount: totalExistingCount,
                prospects: allProspects
              }
            };
          }
          chunkReservationId = chunkSlot.reservationId || null;
        }

        // Phase A: Persist this chunk with its own bounded reservation
        let chunkResult;
        try {
          if (newInChunk > 0 && chunkReservationId) {
            await usageService.ensureCumulativeSlotActive(chunkReservationId, {
              userId,
              resourceKey: 'savedProspects'
            });
          }

          chunkResult = await prospectService.bulkSave({
            userId,
            websiteId,
            prospectsList: chunk
          });
        } catch (chunkErr) {
          if (chunkErr.code === 'QUOTA_RESERVATION_EXPIRED') {
            return {
              status: 409,
              body: {
                success: false,
                code: 'QUOTA_RESERVATION_EXPIRED',
                partialSavedCount: totalSavedCount,
                message: chunkErr.message
              }
            };
          }

          if (newInChunk > 0) {
            // If website was deleted mid-chunk before error, remove any partial chunk creations so zero orphans remain
            try {
              const parentOnErr = await Website.findOne({
                _id: websiteId,
                userId,
                isDeleting: { $ne: true }
              });
              if (!parentOnErr || parentOnErr.isDeleting === true) {
                await Prospect.deleteMany({
                  userId,
                  websiteId,
                  prospectDomain: { $in: Array.from(newChunkDomains) }
                });
              }
            } catch (_) {}

            // Preserve accounting for any domains in this chunk that were already written before the failure
            let alreadyPersisted = 0;
            try {
              alreadyPersisted = await Prospect.countDocuments({
                userId,
                websiteId,
                prospectDomain: { $in: Array.from(newChunkDomains) }
              });
            } catch (_) {
              alreadyPersisted = 0;
            }
            const uncreatedSlots = Math.max(0, newInChunk - alreadyPersisted);

            if (uncreatedSlots > 0) {
              try {
                await usageService.releaseCumulativeSlot(userId, 'savedProspects', uncreatedSlots, {
                  reservationId: chunkReservationId
                });
              } catch (releaseErr) {
                console.error('[ProspectController] Failed to release bulkSaveProspects chunk slots:', releaseErr);
                chunkErr.quotaReleaseError = releaseErr;
                chunkErr.message = `${chunkErr.message} (quota release failed: ${releaseErr.message})`;
              }
            } else if (chunkReservationId) {
              try {
                await usageService.commitCumulativeSlot(chunkReservationId, {
                  userId,
                  resourceKey: 'savedProspects'
                });
              } catch (commitErr) {
                console.error('[ProspectController] Failed to commit chunk lease after partial error:', commitErr);
              }
            }
          }
          throw chunkErr;
        }

        // Post-chunk website deletion fence
        const createdIds = chunkResult.createdIds || [];
        const parentAfterChunk = await Website.findOne({
          _id: websiteId,
          userId,
          isDeleting: { $ne: true }
        });
        if (!parentAfterChunk || parentAfterChunk.isDeleting === true) {
          const compDel =
            createdIds.length > 0
              ? await Prospect.deleteMany({ _id: { $in: createdIds }, userId, websiteId })
              : { deletedCount: 0 };
          const deletedByUs = compDel?.deletedCount || 0;
          const remainingSavedInChunk = Math.max(0, (chunkResult.savedCount || 0) - deletedByUs);
          const toRelease = Math.max(0, newInChunk - remainingSavedInChunk);

          if (toRelease > 0) {
            await usageService.releaseCumulativeSlot(userId, 'savedProspects', toRelease, {
              reservationId: chunkReservationId
            });
          } else if (chunkReservationId) {
            try {
              await usageService.commitCumulativeSlot(chunkReservationId, {
                userId,
                resourceKey: 'savedProspects'
              });
            } catch (commitErr) {
              console.error('[ProspectController] Lease cleanup error after concurrent website deletion:', commitErr);
            }
          }
          return {
            status: 404,
            body: {
              success: false,
              code: 'WEBSITE_DELETED',
              partialSavedCount: totalSavedCount,
              message: 'Website is being deleted; bulk prospect save aborted.'
            }
          };
        }

        // Phase B: Finalize chunk lease separately from persistence catch
        const chunkCreated = chunkResult.savedCount || 0;
        if (newInChunk > chunkCreated) {
          try {
            await usageService.releaseCumulativeSlot(
              userId,
              'savedProspects',
              newInChunk - chunkCreated,
              { reservationId: chunkReservationId }
            );
          } catch (releaseErr) {
            console.error('[ProspectController] Failed to release unused chunk slots:', releaseErr);
            const err = new Error(
              `Bulk prospects saved, but failed to release ${newInChunk - chunkCreated} unused quota slot(s): ${releaseErr.message}`
            );
            err.code = 'QUOTA_RELEASE_FAILED';
            err.status = 500;
            err.cause = releaseErr;
            throw err;
          }
        } else if (chunkReservationId) {
          try {
            const commitRes = await usageService.commitCumulativeSlot(chunkReservationId, {
              userId,
              resourceKey: 'savedProspects'
            });
            if (commitRes?.expiredOrReclaimed) {
              if (createdIds.length > 0) {
                await Prospect.deleteMany({ _id: { $in: createdIds }, userId, websiteId });
              }
              return {
                status: 409,
                body: {
                  success: false,
                  code: 'QUOTA_RESERVATION_EXPIRED',
                  partialSavedCount: totalSavedCount,
                  message:
                    'Quota reservation expired before batch chunk completed. Already committed chunks remain saved; please retry.'
                }
              };
            }
          } catch (commitErr) {
            console.error(
              '[ProspectController] Chunk prospects saved, but commitCumulativeSlot lease cleanup failed (auto-recovers via TTL/reconcile):',
              commitErr
            );
          }
        }

        chunksProcessed += 1;
        totalProcessed += chunkResult.totalProcessed || 0;
        totalSavedCount += chunkCreated;
        totalExistingCount += chunkResult.existingCount || 0;
        if (Array.isArray(chunkResult.prospects)) {
          allProspects.push(...chunkResult.prospects);
        }
      }

      return {
        status: 200,
        body: {
          success: true,
          totalProcessed,
          savedCount: totalSavedCount,
          existingCount: totalExistingCount,
          prospects: allProspects
        }
      };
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
