import mongoose from 'mongoose';
import Website from '../../models/Website.js';
import KeywordResearch from '../../models/KeywordResearch.js';
import TopicCluster from '../../models/TopicCluster.js';
import { generateKeywordClustersWithAI } from '../openaiService.js';
import { normalizeKeyword } from './keywordResearchService.js';

function createClusterError(message, code, status = 400, extra = {}) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  Object.assign(err, extra);
  return err;
}

function normalizeName(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

async function verifyOwnedWebsite(websiteId, userId) {
  if (!websiteId || !mongoose.Types.ObjectId.isValid(String(websiteId))) {
    throw createClusterError('Valid websiteId is required.', 'INVALID_WEBSITE_ID', 400);
  }
  const website = await Website.findOne({
    _id: websiteId,
    userId,
    isDeleting: { $ne: true }
  });
  if (!website) {
    throw createClusterError(
      'Website not found or does not belong to the authenticated user.',
      'WEBSITE_NOT_FOUND',
      404
    );
  }
  return website;
}

function buildClusterKeywordEntry(rawInput, metricMap = new Map()) {
  const text = typeof rawInput === 'string' ? rawInput.trim() : String(rawInput?.keyword || '').trim();
  if (!text) return null;
  const norm = normalizeKeyword(text);
  const dbMetrics = metricMap.get(norm) || null;
  const srcObj = typeof rawInput === 'object' && rawInput !== null ? rawInput : {};

  return {
    keyword: dbMetrics?.keyword || text,
    normalizedKeyword: norm,
    searchVolume: dbMetrics?.searchVolume ?? (typeof srcObj.searchVolume === 'number' ? srcObj.searchVolume : null),
    keywordDifficulty:
      dbMetrics?.keywordDifficulty ??
      (typeof srcObj.keywordDifficulty === 'number' ? srcObj.keywordDifficulty : null),
    cpc: dbMetrics?.cpc ?? (typeof srcObj.cpc === 'number' ? srcObj.cpc : null),
    competition: dbMetrics?.competition ?? (typeof srcObj.competition === 'number' ? srcObj.competition : null),
    competitionLevel: dbMetrics?.competitionLevel ?? srcObj.competitionLevel ?? null,
    searchIntent: dbMetrics?.searchIntent ?? srcObj.searchIntent ?? null,
    sourceResearchId: dbMetrics?.researchId || srcObj.sourceResearchId || null
  };
}

function sanitizeSupportingTopics(topics = []) {
  if (!Array.isArray(topics)) return [];
  const clean = [];
  for (const t of topics) {
    const title = typeof t === 'string' ? t.trim() : String(t?.title || '').trim();
    if (!title) continue;
    const rawKeywords = Array.isArray(t?.keywords) ? t.keywords : [];
    const dedupKw = Array.from(
      new Set(rawKeywords.map((k) => String(k || '').trim()).filter(Boolean))
    );
    const validStatus = ['planned', 'brief_ready', 'drafted', 'published'].includes(t?.status)
      ? t.status
      : 'planned';

    clean.push({
      ...(t?._id && mongoose.Types.ObjectId.isValid(String(t._id)) ? { _id: t._id } : {}),
      title: title.slice(0, 200),
      targetKeyword: String(t?.targetKeyword || '').trim().slice(0, 200),
      searchIntent:
        typeof t?.searchIntent === 'string' && t.searchIntent.trim()
          ? t.searchIntent.trim().toLowerCase()
          : null,
      keywords: dedupKw,
      status: validStatus,
      notes: String(t?.notes || '').trim().slice(0, 1000)
    });
  }
  return clean;
}

export class TopicClusterService {
  async _lookupWebsiteKeywordMetrics(userId, websiteId, normalizedKeywords = []) {
    const metricMap = new Map();
    const targetSet = new Set(normalizedKeywords.filter(Boolean));
    if (targetSet.size === 0) return metricMap;

    const docs = await KeywordResearch.find({
      userId,
      websiteId,
      'keywordResults.normalizedKeyword': { $in: Array.from(targetSet) }
    })
      .sort({ updatedAt: -1 })
      .lean();

    for (const doc of docs) {
      for (const row of doc.keywordResults || []) {
        if (!targetSet.has(row.normalizedKeyword)) continue;
        if (!metricMap.has(row.normalizedKeyword)) {
          metricMap.set(row.normalizedKeyword, {
            ...row,
            researchId: doc._id
          });
        }
      }
    }

    return metricMap;
  }

  async _findDuplicateCluster({
    userId,
    websiteId,
    normalizedName,
    normalizedPrimaryKeyword,
    excludeClusterId = null
  }) {
    const orClauses = [];
    if (normalizedName) orClauses.push({ normalizedName });
    if (normalizedPrimaryKeyword) orClauses.push({ normalizedPrimaryKeyword });
    if (orClauses.length === 0) return null;

    const query = {
      userId,
      websiteId,
      $or: orClauses,
      ...(excludeClusterId ? { _id: { $ne: excludeClusterId } } : {})
    };
    return TopicCluster.findOne(query).lean();
  }

  async createCluster({
    userId,
    websiteId,
    name,
    primaryKeyword,
    secondaryKeywords = [],
    pillarTopic = {},
    supportingTopics = [],
    confirmDuplicate = false,
    generationSource = 'manual',
    aiMetadata = null
  }) {
    await verifyOwnedWebsite(websiteId, userId);

    const cleanName = typeof name === 'string' ? name.trim() : '';
    const cleanPrimary = typeof primaryKeyword === 'string' ? primaryKeyword.trim() : '';

    if (!cleanName || cleanName.length > 140) {
      throw createClusterError(
        'Cluster name is required and must be 140 characters or fewer.',
        'INVALID_CLUSTER_NAME',
        400
      );
    }
    if (!cleanPrimary || cleanPrimary.length > 200) {
      throw createClusterError(
        'Primary keyword is required and must be 200 characters or fewer.',
        'INVALID_PRIMARY_KEYWORD',
        400
      );
    }

    const normalizedName = normalizeName(cleanName);
    const normalizedPrimaryKeyword = normalizeKeyword(cleanPrimary);

    if (!confirmDuplicate) {
      const existing = await this._findDuplicateCluster({
        userId,
        websiteId,
        normalizedName,
        normalizedPrimaryKeyword
      });
      if (existing) {
        throw createClusterError(
          `A topic cluster ("${existing.name}") with matching name or primary keyword already exists for this website.`,
          'DUPLICATE_TOPIC_CLUSTER',
          409,
          {
            existingCluster: {
              _id: existing._id,
              name: existing.name,
              primaryKeyword: existing.primaryKeyword
            }
          }
        );
      }
    }

    const rawSecondaries = Array.isArray(secondaryKeywords) ? secondaryKeywords : [];
    const allNorms = [
      normalizedPrimaryKeyword,
      ...rawSecondaries.map((k) => normalizeKeyword(typeof k === 'string' ? k : k?.keyword))
    ].filter(Boolean);

    const metricMap = await this._lookupWebsiteKeywordMetrics(userId, websiteId, allNorms);
    const primaryEntry = buildClusterKeywordEntry(cleanPrimary, metricMap);

    const secondarySeen = new Set([normalizedPrimaryKeyword]);
    const cleanSecondaries = [];
    for (const item of rawSecondaries) {
      const entry = buildClusterKeywordEntry(item, metricMap);
      if (!entry || secondarySeen.has(entry.normalizedKeyword)) continue;
      secondarySeen.add(entry.normalizedKeyword);
      cleanSecondaries.push(entry);
    }

    const cleanPillar = {
      title: String(pillarTopic?.title || '').trim().slice(0, 200),
      targetKeyword: String(pillarTopic?.targetKeyword || cleanPrimary).trim().slice(0, 200),
      angle: String(pillarTopic?.angle || '').trim().slice(0, 1000)
    };

    const created = await TopicCluster.create({
      userId,
      websiteId,
      name: cleanName,
      normalizedName,
      primaryKeyword: primaryEntry.keyword,
      normalizedPrimaryKeyword,
      primaryKeywordMetrics: primaryEntry,
      secondaryKeywords: cleanSecondaries,
      pillarTopic: cleanPillar,
      supportingTopics: sanitizeSupportingTopics(supportingTopics),
      generationSource: generationSource === 'ai' ? 'ai' : 'manual',
      aiMetadata: aiMetadata || { model: null, intentSummary: null }
    });

    return created.toObject();
  }

  async listClusters({ userId, websiteId }) {
    await verifyOwnedWebsite(websiteId, userId);
    return TopicCluster.find({ userId, websiteId }).sort({ createdAt: -1 }).lean();
  }

  async getClusterById({ userId, websiteId, clusterId }) {
    await verifyOwnedWebsite(websiteId, userId);
    if (!mongoose.Types.ObjectId.isValid(String(clusterId || ''))) {
      throw createClusterError('Valid clusterId is required.', 'INVALID_CLUSTER_ID', 400);
    }
    const cluster = await TopicCluster.findOne({ _id: clusterId, userId, websiteId }).lean();
    if (!cluster) {
      throw createClusterError('Topic cluster not found.', 'CLUSTER_NOT_FOUND', 404);
    }
    return cluster;
  }

  async updateCluster({
    userId,
    websiteId,
    clusterId,
    updates = {},
    confirmDuplicate = false
  }) {
    await verifyOwnedWebsite(websiteId, userId);
    if (!mongoose.Types.ObjectId.isValid(String(clusterId || ''))) {
      throw createClusterError('Valid clusterId is required.', 'INVALID_CLUSTER_ID', 400);
    }

    const cluster = await TopicCluster.findOne({ _id: clusterId, userId, websiteId });
    if (!cluster) {
      throw createClusterError('Topic cluster not found.', 'CLUSTER_NOT_FOUND', 404);
    }

    const nextName =
      typeof updates.name === 'string' && updates.name.trim()
        ? updates.name.trim()
        : cluster.name;
    const nextPrimary =
      typeof updates.primaryKeyword === 'string' && updates.primaryKeyword.trim()
        ? updates.primaryKeyword.trim()
        : cluster.primaryKeyword;

    const nextNormName = normalizeName(nextName);
    const nextNormPrimary = normalizeKeyword(nextPrimary);

    if (
      !confirmDuplicate &&
      (nextNormName !== cluster.normalizedName || nextNormPrimary !== cluster.normalizedPrimaryKeyword)
    ) {
      const dup = await this._findDuplicateCluster({
        userId,
        websiteId,
        normalizedName: nextNormName,
        normalizedPrimaryKeyword: nextNormPrimary,
        excludeClusterId: cluster._id
      });
      if (dup) {
        throw createClusterError(
          `Another topic cluster ("${dup.name}") already uses this name or primary keyword.`,
          'DUPLICATE_TOPIC_CLUSTER',
          409,
          { existingCluster: { _id: dup._id, name: dup.name, primaryKeyword: dup.primaryKeyword } }
        );
      }
    }

    cluster.name = nextName;
    cluster.normalizedName = nextNormName;

    if (nextNormPrimary !== cluster.normalizedPrimaryKeyword || updates.primaryKeyword !== undefined) {
      const metricMap = await this._lookupWebsiteKeywordMetrics(userId, websiteId, [nextNormPrimary]);
      const entry = buildClusterKeywordEntry(nextPrimary, metricMap);
      cluster.primaryKeyword = entry.keyword;
      cluster.normalizedPrimaryKeyword = nextNormPrimary;
      cluster.primaryKeywordMetrics = entry;
      // Ensure primary is not duplicated in secondaryKeywords
      cluster.secondaryKeywords = (cluster.secondaryKeywords || []).filter(
        (k) => k.normalizedKeyword !== nextNormPrimary
      );
    }

    if (Array.isArray(updates.secondaryKeywords)) {
      const allNorms = updates.secondaryKeywords
        .map((k) => normalizeKeyword(typeof k === 'string' ? k : k?.keyword))
        .filter(Boolean);
      const metricMap = await this._lookupWebsiteKeywordMetrics(userId, websiteId, allNorms);
      const seen = new Set([cluster.normalizedPrimaryKeyword]);
      const cleanSec = [];
      for (const item of updates.secondaryKeywords) {
        const entry = buildClusterKeywordEntry(item, metricMap);
        if (!entry || seen.has(entry.normalizedKeyword)) continue;
        seen.add(entry.normalizedKeyword);
        cleanSec.push(entry);
      }
      cluster.secondaryKeywords = cleanSec;
    }

    if (updates.pillarTopic && typeof updates.pillarTopic === 'object') {
      cluster.pillarTopic = {
        title: String(updates.pillarTopic.title ?? cluster.pillarTopic?.title ?? '').trim().slice(0, 200),
        targetKeyword: String(
          updates.pillarTopic.targetKeyword ?? cluster.pillarTopic?.targetKeyword ?? cluster.primaryKeyword
        )
          .trim()
          .slice(0, 200),
        angle: String(updates.pillarTopic.angle ?? cluster.pillarTopic?.angle ?? '').trim().slice(0, 1000)
      };
    }

    if (Array.isArray(updates.supportingTopics)) {
      cluster.supportingTopics = sanitizeSupportingTopics(updates.supportingTopics);
    }

    await cluster.save();
    return cluster.toObject();
  }

  async addKeywordsToCluster({ userId, websiteId, clusterId, keywords = [] }) {
    await verifyOwnedWebsite(websiteId, userId);
    if (!mongoose.Types.ObjectId.isValid(String(clusterId || ''))) {
      throw createClusterError('Valid clusterId is required.', 'INVALID_CLUSTER_ID', 400);
    }

    const rawList = Array.isArray(keywords) ? keywords : [keywords];
    if (rawList.length === 0) {
      throw createClusterError('At least one keyword is required.', 'INVALID_KEYWORDS', 400);
    }

    const cluster = await TopicCluster.findOne({ _id: clusterId, userId, websiteId });
    if (!cluster) {
      throw createClusterError('Topic cluster not found.', 'CLUSTER_NOT_FOUND', 404);
    }

    const existingSet = new Set([
      cluster.normalizedPrimaryKeyword,
      ...(cluster.secondaryKeywords || []).map((k) => k.normalizedKeyword)
    ]);

    const candidateNorms = rawList
      .map((k) => normalizeKeyword(typeof k === 'string' ? k : k?.keyword))
      .filter(Boolean);
    const metricMap = await this._lookupWebsiteKeywordMetrics(userId, websiteId, candidateNorms);

    let addedCount = 0;
    const skippedDuplicates = [];

    for (const item of rawList) {
      const entry = buildClusterKeywordEntry(item, metricMap);
      if (!entry) continue;
      if (existingSet.has(entry.normalizedKeyword)) {
        skippedDuplicates.push(entry.keyword);
        continue;
      }
      existingSet.add(entry.normalizedKeyword);
      cluster.secondaryKeywords.push(entry);
      addedCount += 1;
    }

    if (addedCount > 0) {
      await cluster.save();
    }

    return {
      cluster: cluster.toObject(),
      addedCount,
      skippedDuplicates
    };
  }

  async removeKeywordFromCluster({ userId, websiteId, clusterId, keyword }) {
    await verifyOwnedWebsite(websiteId, userId);
    if (!mongoose.Types.ObjectId.isValid(String(clusterId || ''))) {
      throw createClusterError('Valid clusterId is required.', 'INVALID_CLUSTER_ID', 400);
    }

    const norm = normalizeKeyword(keyword);
    if (!norm) {
      throw createClusterError('Valid keyword is required.', 'INVALID_KEYWORD', 400);
    }

    const cluster = await TopicCluster.findOne({ _id: clusterId, userId, websiteId });
    if (!cluster) {
      throw createClusterError('Topic cluster not found.', 'CLUSTER_NOT_FOUND', 404);
    }

    if (cluster.normalizedPrimaryKeyword === norm) {
      throw createClusterError(
        'Cannot remove the primary keyword directly. Update primaryKeyword instead.',
        'CANNOT_REMOVE_PRIMARY_KEYWORD',
        400
      );
    }

    const beforeLen = cluster.secondaryKeywords.length;
    cluster.secondaryKeywords = cluster.secondaryKeywords.filter(
      (k) => k.normalizedKeyword !== norm
    );
    const removed = cluster.secondaryKeywords.length < beforeLen;
    if (removed) {
      await cluster.save();
    }

    return {
      cluster: cluster.toObject(),
      removed
    };
  }

  async deleteCluster({ userId, websiteId, clusterId }) {
    await verifyOwnedWebsite(websiteId, userId);
    if (!mongoose.Types.ObjectId.isValid(String(clusterId || ''))) {
      throw createClusterError('Valid clusterId is required.', 'INVALID_CLUSTER_ID', 400);
    }

    const deleted = await TopicCluster.findOneAndDelete({
      _id: clusterId,
      userId,
      websiteId
    });
    if (!deleted) {
      throw createClusterError('Topic cluster not found.', 'CLUSTER_NOT_FOUND', 404);
    }

    // Never deletes original KeywordResearch history documents
    return { deleted: true, clusterId: deleted._id };
  }

  /**
   * AI-powered keyword grouping for a user-owned website.
   * Re-attaches verified provider metrics only and never invents numeric SEO metrics.
   */
  async aiGroupKeywords({
    userId,
    websiteId,
    keywords = [],
    researchId = null,
    save = false,
    confirmDuplicate = false,
    targetClusterCount = null,
    mockHandler = null
  }) {
    const website = await verifyOwnedWebsite(websiteId, userId);

    // 1. Collect candidate keywords from explicit payload, researchId, or saved website keywords
    let candidateItems = [];
    if (Array.isArray(keywords) && keywords.length > 0) {
      candidateItems = keywords;
    } else if (researchId && mongoose.Types.ObjectId.isValid(String(researchId))) {
      const research = await KeywordResearch.findOne({ _id: researchId, userId, websiteId }).lean();
      if (!research) {
        throw createClusterError('Keyword research record not found.', 'RESEARCH_NOT_FOUND', 404);
      }
      candidateItems = research.keywordResults || [];
    } else {
      const savedDocs = await KeywordResearch.find({
        userId,
        websiteId,
        'keywordResults.isSaved': true
      })
        .sort({ updatedAt: -1 })
        .limit(10)
        .lean();
      for (const doc of savedDocs) {
        for (const row of doc.keywordResults || []) {
          if (row.isSaved) candidateItems.push(row);
        }
      }
    }

    const uniqueNorms = [];
    const providedMap = new Map();
    for (const raw of candidateItems) {
      const text = typeof raw === 'string' ? raw.trim() : String(raw?.keyword || '').trim();
      if (!text) continue;
      const norm = normalizeKeyword(text);
      if (!providedMap.has(norm)) {
        uniqueNorms.push(norm);
        providedMap.set(norm, { keyword: text });
      }
      if (uniqueNorms.length >= 100) break;
    }

    if (uniqueNorms.length < 2) {
      throw createClusterError(
        'Select or save at least 2 keywords to run AI topic clustering.',
        'INVALID_CLUSTERING_INPUT',
        400
      );
    }

    // Load authoritative metrics from DB without trusting AI-supplied numbers
    const dbMetricMap = await this._lookupWebsiteKeywordMetrics(userId, websiteId, uniqueNorms);
    const enrichedInputs = uniqueNorms.map((norm) => {
      const dbRow = dbMetricMap.get(norm);
      return {
        keyword: dbRow?.keyword || providedMap.get(norm).keyword,
        searchVolume: dbRow?.searchVolume ?? null,
        keywordDifficulty: dbRow?.keywordDifficulty ?? null,
        cpc: dbRow?.cpc ?? null,
        competition: dbRow?.competition ?? null,
        competitionLevel: dbRow?.competitionLevel ?? null,
        searchIntent: dbRow?.searchIntent ?? null
      };
    });

    const aiResponse = await generateKeywordClustersWithAI({
      websiteDomain: website.domain,
      websiteName: website.name || '',
      keywords: enrichedInputs,
      targetClusterCount,
      mockHandler
    });

    const sanitizedClusters = [];
    const existingClusters = await TopicCluster.find({ userId, websiteId })
      .select('name normalizedName primaryKeyword normalizedPrimaryKeyword')
      .lean();
    const existingNameMap = new Map(existingClusters.map((c) => [c.normalizedName, c]));
    const existingPrimaryMap = new Map(
      existingClusters.map((c) => [c.normalizedPrimaryKeyword, c])
    );

    for (const rawCluster of aiResponse.clusters) {
      if (!rawCluster || typeof rawCluster !== 'object') continue;
      const name = String(rawCluster.name || '').trim().slice(0, 140);
      if (!name) continue;

      // Filter strictly to supplied keywords so AI cannot hallucinate external keywords/metrics
      const rawPrimary = normalizeKeyword(rawCluster.primaryKeyword);
      const rawSecs = Array.isArray(rawCluster.secondaryKeywords)
        ? rawCluster.secondaryKeywords.map((k) => normalizeKeyword(k)).filter(Boolean)
        : [];

      let chosenPrimaryNorm = providedMap.has(rawPrimary) ? rawPrimary : null;
      const validSecNorms = [];
      const seenInGroup = new Set();

      for (const sNorm of rawSecs) {
        if (!providedMap.has(sNorm)) continue;
        if (!chosenPrimaryNorm) {
          chosenPrimaryNorm = sNorm;
          seenInGroup.add(sNorm);
          continue;
        }
        if (sNorm === chosenPrimaryNorm || seenInGroup.has(sNorm)) continue;
        seenInGroup.add(sNorm);
        validSecNorms.push(sNorm);
      }

      if (!chosenPrimaryNorm) continue;

      const primaryEntry = buildClusterKeywordEntry(
        providedMap.get(chosenPrimaryNorm).keyword,
        dbMetricMap
      );
      const secondaryEntries = validSecNorms.map((sNorm) =>
        buildClusterKeywordEntry(providedMap.get(sNorm).keyword, dbMetricMap)
      );

      const dupByName = existingNameMap.get(normalizeName(name));
      const dupByPrimary = existingPrimaryMap.get(chosenPrimaryNorm);
      const duplicateMatch = dupByName || dupByPrimary || null;

      sanitizedClusters.push({
        name,
        primaryKeyword: primaryEntry.keyword,
        primaryKeywordMetrics: primaryEntry,
        secondaryKeywords: secondaryEntries,
        pillarTopic: {
          title: String(rawCluster.pillarTopic?.title || name).trim().slice(0, 200),
          targetKeyword: primaryEntry.keyword,
          angle: String(rawCluster.pillarTopic?.angle || '').trim().slice(0, 1000)
        },
        supportingTopics: sanitizeSupportingTopics(rawCluster.supportingTopics || []),
        aiMetadata: {
          model: aiResponse.model,
          intentSummary: rawCluster.intentSummary
            ? String(rawCluster.intentSummary).trim().slice(0, 400)
            : null
        },
        duplicateConflict: duplicateMatch
          ? {
              _id: duplicateMatch._id,
              name: duplicateMatch.name,
              primaryKeyword: duplicateMatch.primaryKeyword
            }
          : null
      });
    }

    if (sanitizedClusters.length === 0) {
      throw createClusterError(
        'AI clustering did not produce any valid clusters matching the supplied keywords.',
        'AI_CLUSTERING_INVALID_RESPONSE',
        502
      );
    }

    if (!save) {
      return {
        saved: false,
        model: aiResponse.model,
        clusters: sanitizedClusters,
        skippedDuplicates: []
      };
    }

    const createdClusters = [];
    const skippedDuplicates = [];

    for (const candidate of sanitizedClusters) {
      try {
        const created = await this.createCluster({
          userId,
          websiteId,
          name: candidate.name,
          primaryKeyword: candidate.primaryKeyword,
          secondaryKeywords: candidate.secondaryKeywords,
          pillarTopic: candidate.pillarTopic,
          supportingTopics: candidate.supportingTopics,
          confirmDuplicate,
          generationSource: 'ai',
          aiMetadata: candidate.aiMetadata
        });
        createdClusters.push(created);
      } catch (err) {
        if (err.code === 'DUPLICATE_TOPIC_CLUSTER') {
          skippedDuplicates.push({
            proposedName: candidate.name,
            primaryKeyword: candidate.primaryKeyword,
            existingCluster: err.existingCluster
          });
          continue;
        }
        throw err;
      }
    }

    return {
      saved: true,
      model: aiResponse.model,
      clusters: createdClusters,
      skippedDuplicates
    };
  }
}

export const topicClusterService = new TopicClusterService();
