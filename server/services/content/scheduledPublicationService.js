import mongoose from 'mongoose';
import Article, { ARTICLE_STATUSES } from '../../models/Article.js';
import Website from '../../models/Website.js';
import WordPressConnection, {
  WORDPRESS_CONNECTION_STATUSES
} from '../../models/WordPressConnection.js';
import CustomApiConnection, {
  CUSTOM_API_CONNECTION_STATUSES
} from '../../models/CustomApiConnection.js';
import ScheduledPublication, {
  SCHEDULED_PUBLICATION_PLATFORMS,
  SCHEDULED_PUBLICATION_STATUSES
} from '../../models/ScheduledPublication.js';
import { wordpressPublishingService } from '../wordpress/wordpressPublishingService.js';
import { customApiService } from '../customApi/customApiService.js';

const DEFAULT_MAX_RETRIES = 3;
const RETRY_BACKOFF_MS = Object.freeze([
  60 * 1000,       // Attempt 2: +1 minute
  5 * 60 * 1000,   // Attempt 3: +5 minutes
  15 * 60 * 1000   // Attempt 4 (final auto-retry): +15 minutes
]);
const MIN_FUTURE_LEAD_MS = 10 * 1000; // Must be at least 10s in future when scheduled
const MAX_SCHEDULE_HORIZON_MS = 365 * 24 * 60 * 60 * 1000; // 1 year max horizon
const STALE_PUBLISHING_LOCK_MS = 5 * 60 * 1000; // Recover crashed workers after 5 minutes

const PERMANENT_ERROR_CODES = new Set([
  'INVALID_WEBSITE_ID',
  'INVALID_ARTICLE_ID',
  'WEBSITE_NOT_FOUND',
  'ARTICLE_NOT_FOUND',
  'WP_INVALID_CONNECTION_ID',
  'WP_CONNECTION_NOT_FOUND',
  'WP_CONNECTION_DISCONNECTED',
  'WP_CREDENTIAL_DECRYPT_FAILED',
  'WP_INVALID_CREDENTIALS',
  'WP_INSUFFICIENT_PERMISSIONS',
  'WP_TITLE_REQUIRED',
  'WP_EXISTING_POST_NOT_FOUND',
  'WP_NO_EXISTING_POST',
  'WP_MEDIA_NOT_FOUND',
  'WP_MEDIA_INVALID',
  'WP_MEDIA_INVALID_TYPE',
  'WP_MEDIA_TOO_LARGE',
  'WP_HTTPS_REQUIRED',
  'WP_INVALID_URL',
  'WP_SSRF_BLOCKED',
  'DISALLOWED_NETWORK_DESTINATION',
  'SSRF_DISALLOWED_PROTOCOL',
  'CUSTOM_API_INVALID_ID',
  'CUSTOM_API_CONNECTION_NOT_FOUND',
  'CUSTOM_API_DISCONNECTED',
  'CUSTOM_API_DECRYPT_FAILED',
  'CUSTOM_API_AUTH_FAILED',
  'CUSTOM_API_DRAFT_NOT_SUPPORTED',
  'CUSTOM_API_UPDATE_NOT_SUPPORTED',
  'CUSTOM_API_NO_EXISTING_POST',
  'CUSTOM_API_HTTPS_REQUIRED',
  'CUSTOM_API_INVALID_URL'
]);

const TEMPORARY_ERROR_CODES = new Set([
  'WP_TIMEOUT',
  'WP_SITE_UNREACHABLE',
  'WP_HTTP_UNAVAILABLE',
  'WP_SSL_ERROR',
  'WP_MEDIA_UPLOAD_FAILED',
  'WP_PUBLISH_FAILED',
  'WP_PUBLISH_IN_PROGRESS',
  'CUSTOM_API_TIMEOUT',
  'CUSTOM_API_UNREACHABLE',
  'CUSTOM_API_HTTP_UNAVAILABLE',
  'CUSTOM_API_SSL_ERROR',
  'CUSTOM_API_PUBLISH_FAILED',
  'CUSTOM_API_PUBLISH_IN_PROGRESS',
  'SSRF_TIMEOUT',
  'SSRF_DNS_FAILED'
]);

function createScheduleError(message, code, status = 400, extra = {}) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  Object.assign(err, extra);
  return err;
}

/**
 * Validate an IANA timezone name (e.g. 'UTC', 'Asia/Kolkata', 'America/New_York').
 */
export function normalizeTimeZone(rawTz) {
  const tz = String(rawTz || 'UTC').trim();
  if (!tz || tz.length > 100) {
    throw createScheduleError('A valid IANA timezone is required.', 'SCHEDULE_INVALID_TIMEZONE', 400);
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
    return tz;
  } catch {
    throw createScheduleError(
      `Unsupported or invalid timezone "${tz}". Use a valid IANA timezone such as UTC, America/New_York, or Asia/Kolkata.`,
      'SCHEDULE_INVALID_TIMEZONE',
      400
    );
  }
}

/**
 * Convert a wall-clock local datetime ("YYYY-MM-DDTHH:mm" or "YYYY-MM-DDTHH:mm:ss") in a specific
 * IANA timezone into an exact UTC Date, without relying on the server OS timezone.
 */
export function convertZonedWallTimeToUtc(localDateTimeStr, timeZone) {
  const tz = normalizeTimeZone(timeZone);
  const raw = String(localDateTimeStr || '').trim();
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) {
    throw createScheduleError(
      'Local scheduled date/time must use YYYY-MM-DDTHH:mm format.',
      'SCHEDULE_INVALID_DATETIME',
      400
    );
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6] || 0);

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    throw createScheduleError('Invalid date or time components.', 'SCHEDULE_INVALID_DATETIME', 400);
  }

  const targetWallUtcMs = Date.UTC(year, month - 1, day, hour, minute, second, 0);

  // Verify calendar date didn't roll over (e.g., Feb 30 -> Mar 2)
  const checkCal = new Date(targetWallUtcMs);
  if (
    checkCal.getUTCFullYear() !== year ||
    checkCal.getUTCMonth() + 1 !== month ||
    checkCal.getUTCDate() !== day
  ) {
    throw createScheduleError('Calendar date does not exist.', 'SCHEDULE_INVALID_DATETIME', 400);
  }

  const partsFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });

  const getWallMsInZone = (utcMs) => {
    const parts = {};
    for (const p of partsFormatter.formatToParts(new Date(utcMs))) {
      if (p.type !== 'literal') {
        parts[p.type] = Number(p.value);
      }
    }
    const h = parts.hour === 24 ? 0 : parts.hour;
    return Date.UTC(parts.year, parts.month - 1, parts.day, h, parts.minute, parts.second, 0);
  };

  // Iterative fixed-point offset resolution (handles half-hour & DST transitions cleanly)
  let guessMs = targetWallUtcMs;
  for (let i = 0; i < 4; i++) {
    const representedWallMs = getWallMsInZone(guessMs);
    const diffMs = targetWallUtcMs - representedWallMs;
    if (diffMs === 0) break;
    guessMs += diffMs;
  }

  return new Date(guessMs);
}

/**
 * Resolve scheduling timestamp consistently into UTC Date from either explicit ISO/UTC timestamp
 * or wall-clock localDateTime + IANA timezone.
 */
export function resolveScheduledUtcDate({
  scheduledFor = null,
  localDateTime = null,
  timezone = 'UTC',
  now = new Date()
} = {}) {
  const cleanTz = normalizeTimeZone(timezone || 'UTC');
  let targetDate = null;

  if (localDateTime && typeof localDateTime === 'string' && localDateTime.trim()) {
    const trimmed = localDateTime.trim();
    // If string already includes explicit Z or offset (e.g. +05:30), parse as exact instant
    if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) {
      targetDate = new Date(trimmed);
    } else {
      targetDate = convertZonedWallTimeToUtc(trimmed, cleanTz);
    }
  } else if (scheduledFor instanceof Date) {
    targetDate = new Date(scheduledFor.getTime());
  } else if (typeof scheduledFor === 'string' && scheduledFor.trim()) {
    const trimmed = scheduledFor.trim();
    if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) {
      targetDate = new Date(trimmed);
    } else if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?$/.test(trimmed)) {
      targetDate = convertZonedWallTimeToUtc(trimmed, cleanTz);
    } else {
      targetDate = new Date(trimmed);
    }
  }

  if (!targetDate || Number.isNaN(targetDate.getTime())) {
    throw createScheduleError('A valid scheduled date and time is required.', 'SCHEDULE_INVALID_DATETIME', 400);
  }

  const nowMs = now.getTime();
  if (targetDate.getTime() < nowMs + MIN_FUTURE_LEAD_MS) {
    throw createScheduleError(
      'Scheduled publishing time must be in the future.',
      'SCHEDULE_TIME_IN_PAST',
      400
    );
  }

  if (targetDate.getTime() > nowMs + MAX_SCHEDULE_HORIZON_MS) {
    throw createScheduleError(
      'Scheduled publishing time cannot be more than 1 year in the future.',
      'SCHEDULE_TIME_TOO_FAR',
      400
    );
  }

  return { scheduledFor: targetDate, timezone: cleanTz };
}

/**
 * Classify publishing failure as 'temporary' (retryable) or 'permanent' (stop retrying).
 */
export function classifyScheduleFailure(err) {
  const code = String(err?.code || '').trim();
  const httpStatus = Number(err?.httpStatus || err?.status || 0);

  if (PERMANENT_ERROR_CODES.has(code)) {
    return 'permanent';
  }
  if (httpStatus === 400 || httpStatus === 401 || httpStatus === 403 || httpStatus === 404) {
    return 'permanent';
  }
  if (TEMPORARY_ERROR_CODES.has(code)) {
    return 'temporary';
  }
  if (httpStatus === 408 || httpStatus === 429 || httpStatus >= 500) {
    return 'temporary';
  }
  return 'temporary';
}

export function sanitizePublishOptions(raw = {}, fallbackArticle = null) {
  const opts = raw && typeof raw === 'object' ? raw : {};
  const clean = {};

  if (opts.title !== undefined && String(opts.title).trim()) {
    clean.title = String(opts.title).trim().slice(0, 240);
  }
  if (opts.slug !== undefined && String(opts.slug).trim()) {
    clean.slug = String(opts.slug).trim().toLowerCase().slice(0, 240);
  }
  if (opts.seoTitle !== undefined) {
    clean.seoTitle = String(opts.seoTitle || '').trim().slice(0, 200);
  }
  if (opts.metaDescription !== undefined) {
    clean.metaDescription = String(opts.metaDescription || '').trim().slice(0, 400);
  }
  if (opts.excerpt !== undefined) {
    clean.excerpt = String(opts.excerpt || '').trim().slice(0, 600);
  }
  if (opts.focusKeyword !== undefined) {
    clean.focusKeyword = String(opts.focusKeyword || '').trim().slice(0, 200);
  }
  if (opts.includeFeaturedImage !== undefined) {
    clean.includeFeaturedImage = Boolean(opts.includeFeaturedImage);
  } else if (fallbackArticle) {
    clean.includeFeaturedImage = Boolean(
      fallbackArticle.featuredImage?.imageUrl || fallbackArticle.featuredImage?.mediaAssetId
    );
  }
  if (['auto', 'create', 'update'].includes(opts.mode)) {
    clean.mode = opts.mode;
  } else {
    clean.mode = 'auto';
  }
  clean.publishAsNewPost = Boolean(opts.publishAsNewPost);

  return clean;
}

function sanitizeErrorMessage(err) {
  return String(err?.message || 'Scheduled publishing failed.')
    .replace(/(bearer\s+)[a-z0-9._-]+/gi, '$1[REDACTED]')
    .replace(/(basic\s+)[a-z0-9+/=]+/gi, '$1[REDACTED]')
    .slice(0, 400);
}

async function resolveVerifiedDestination({ userId, platform, connectionId, targetPublishStatus }) {
  if (!Object.values(SCHEDULED_PUBLICATION_PLATFORMS).includes(platform)) {
    throw createScheduleError(
      'Platform must be either "wordpress" or "custom_api".',
      'SCHEDULE_INVALID_PLATFORM',
      400
    );
  }

  if (!mongoose.Types.ObjectId.isValid(String(connectionId || ''))) {
    throw createScheduleError(
      'Valid publishing connectionId is required.',
      'SCHEDULE_INVALID_CONNECTION_ID',
      400
    );
  }

  if (platform === SCHEDULED_PUBLICATION_PLATFORMS.WORDPRESS) {
    const conn = await WordPressConnection.findOne({ _id: connectionId, userId }).lean();
    if (!conn) {
      throw createScheduleError(
        'Connected WordPress website not found or access denied.',
        'WP_CONNECTION_NOT_FOUND',
        404
      );
    }
    if (conn.connectionStatus === WORDPRESS_CONNECTION_STATUSES.DISCONNECTED) {
      throw createScheduleError(
        'Selected WordPress website is disconnected. Reconnect it before scheduling.',
        'WP_CONNECTION_DISCONNECTED',
        400
      );
    }
    return {
      connection: conn,
      destinationName: conn.connectionName || conn.websiteName || conn.websiteUrl,
      destinationUrl: conn.websiteUrl || null
    };
  }

  const conn = await CustomApiConnection.findOne({ _id: connectionId, userId }).lean();
  if (!conn) {
    throw createScheduleError(
      'Custom API connection not found or access denied.',
      'CUSTOM_API_CONNECTION_NOT_FOUND',
      404
    );
  }
  if (conn.connectionStatus === CUSTOM_API_CONNECTION_STATUSES.DISCONNECTED) {
    throw createScheduleError(
      'Selected Custom API connection is disconnected. Reconnect it before scheduling.',
      'CUSTOM_API_DISCONNECTED',
      400
    );
  }
  if (targetPublishStatus === 'draft' && !conn.supportsDraftStatus) {
    throw createScheduleError(
      'Selected Custom API connection does not support draft status.',
      'CUSTOM_API_DRAFT_NOT_SUPPORTED',
      400
    );
  }

  return {
    connection: conn,
    destinationName: conn.connectionName || conn.endpointUrl,
    destinationUrl: conn.endpointUrl || null
  };
}

async function syncArticleScheduleSummary(articleId, scheduleDoc) {
  if (!articleId) return null;
  const summary = scheduleDoc
    ? {
        scheduleId: scheduleDoc._id,
        platform: scheduleDoc.platform,
        connectionId: scheduleDoc.connectionId,
        destinationName: scheduleDoc.destinationName || null,
        status: scheduleDoc.status,
        scheduledFor: scheduleDoc.scheduledFor,
        timezone: scheduleDoc.timezone || 'UTC',
        targetPublishStatus: scheduleDoc.targetPublishStatus || 'publish',
        retryCount: scheduleDoc.retryCount || 0,
        maxRetries: scheduleDoc.maxRetries ?? DEFAULT_MAX_RETRIES,
        nextRetryAt: scheduleDoc.nextRetryAt || null,
        failureType: scheduleDoc.failureType || null,
        lastErrorCode: scheduleDoc.lastErrorCode || null,
        lastErrorMessage: scheduleDoc.lastErrorMessage || null,
        publishedAt: scheduleDoc.publishedAt || null,
        publishedUrl: scheduleDoc.publishedUrl || null
      }
    : null;

  return Article.findByIdAndUpdate(
    articleId,
    { $set: { scheduledPublishing: summary } },
    { returnDocument: 'after' }
  ).lean();
}

export class ScheduledPublicationService {
  /**
   * Create or replace an article's scheduled publication.
   */
  async createSchedule({
    userId,
    websiteId,
    articleId,
    platform,
    connectionId,
    scheduledFor = null,
    localDateTime = null,
    timezone = 'UTC',
    targetPublishStatus = 'publish',
    publishOptions = {},
    now = new Date()
  }) {
    if (!mongoose.Types.ObjectId.isValid(String(websiteId || ''))) {
      throw createScheduleError('Valid websiteId is required.', 'INVALID_WEBSITE_ID', 400);
    }
    if (!mongoose.Types.ObjectId.isValid(String(articleId || ''))) {
      throw createScheduleError('Valid articleId is required.', 'INVALID_ARTICLE_ID', 400);
    }

    const cleanStatus = targetPublishStatus === 'draft' ? 'draft' : 'publish';

    const [website, article] = await Promise.all([
      Website.findOne({ _id: websiteId, userId }).lean(),
      Article.findOne({ _id: articleId, userId, websiteId })
    ]);

    if (!website) {
      throw createScheduleError('Website not found or access denied.', 'WEBSITE_NOT_FOUND', 404);
    }
    if (!article) {
      throw createScheduleError('Article not found or access denied.', 'ARTICLE_NOT_FOUND', 404);
    }
    if (!String(publishOptions.title || article.title || '').trim()) {
      throw createScheduleError('Article title is required to schedule publication.', 'SCHEDULE_TITLE_REQUIRED', 400);
    }

    const activeExisting = await ScheduledPublication.findOne({
      articleId: article._id,
      status: {
        $in: [
          SCHEDULED_PUBLICATION_STATUSES.SCHEDULED,
          SCHEDULED_PUBLICATION_STATUSES.PUBLISHING
        ]
      }
    });

    if (activeExisting) {
      throw createScheduleError(
        'This article already has an active scheduled publication. Edit, reschedule, or cancel it instead.',
        'SCHEDULE_ALREADY_EXISTS',
        409
      );
    }

    const { scheduledFor: scheduledUtc, timezone: cleanTz } = resolveScheduledUtcDate({
      scheduledFor,
      localDateTime,
      timezone,
      now
    });

    const destination = await resolveVerifiedDestination({
      userId,
      platform,
      connectionId,
      targetPublishStatus: cleanStatus
    });

    const cleanPublishOptions = sanitizePublishOptions(publishOptions, article);

    let created;
    try {
      created = await ScheduledPublication.create({
        userId,
        websiteId,
        articleId: article._id,
        platform,
        connectionId,
        destinationName: destination.destinationName,
        destinationUrl: destination.destinationUrl,
        scheduledFor: scheduledUtc,
        timezone: cleanTz,
        targetPublishStatus: cleanStatus,
        publishOptions: cleanPublishOptions,
        status: SCHEDULED_PUBLICATION_STATUSES.SCHEDULED,
        attemptCount: 0,
        retryCount: 0,
        maxRetries: DEFAULT_MAX_RETRIES,
        nextRetryAt: null
      });
    } catch (err) {
      if (err?.code === 11000) {
        throw createScheduleError(
          'An active schedule already exists for this article.',
          'SCHEDULE_ALREADY_EXISTS',
          409
        );
      }
      throw err;
    }

    const updatedArticle = await syncArticleScheduleSummary(article._id, created);

    return {
      schedule: created.toSafeObject(),
      article: updatedArticle
    };
  }

  /**
   * List schedules for an article or website (strictly scoped to authenticated user).
   * Supports calendar date-range, platform, status, and cancelled exclusion filters.
   */
  async listSchedules({
    userId,
    websiteId,
    articleId = null,
    status = null,
    platform = null,
    startDate = null,
    endDate = null,
    includeCancelled = null,
    limit = 50
  }) {
    if (!mongoose.Types.ObjectId.isValid(String(websiteId || ''))) {
      throw createScheduleError('Valid websiteId is required.', 'INVALID_WEBSITE_ID', 400);
    }
    const website = await Website.findOne({ _id: websiteId, userId }).lean();
    if (!website) {
      throw createScheduleError('Website not found or access denied.', 'WEBSITE_NOT_FOUND', 404);
    }

    const query = { userId, websiteId };
    if (articleId) {
      if (!mongoose.Types.ObjectId.isValid(String(articleId))) {
        throw createScheduleError('Valid articleId is required.', 'INVALID_ARTICLE_ID', 400);
      }
      query.articleId = articleId;
    }

    const cleanStatus = typeof status === 'string' ? status.trim().toLowerCase() : '';
    const wantsCancelled =
      includeCancelled === true ||
      String(includeCancelled || '').toLowerCase() === 'true' ||
      cleanStatus === SCHEDULED_PUBLICATION_STATUSES.CANCELLED;

    if (cleanStatus && Object.values(SCHEDULED_PUBLICATION_STATUSES).includes(cleanStatus)) {
      query.status = cleanStatus;
    } else if (!articleId && !wantsCancelled) {
      query.status = { $ne: SCHEDULED_PUBLICATION_STATUSES.CANCELLED };
    }

    const cleanPlatform = typeof platform === 'string' ? platform.trim().toLowerCase() : '';
    if (cleanPlatform && Object.values(SCHEDULED_PUBLICATION_PLATFORMS).includes(cleanPlatform)) {
      query.platform = cleanPlatform;
    }

    if (startDate || endDate) {
      const dateFilter = {};
      if (startDate) {
        const parsedStart = new Date(startDate);
        if (Number.isNaN(parsedStart.getTime())) {
          throw createScheduleError('Invalid startDate filter.', 'SCHEDULE_INVALID_DATE_RANGE', 400);
        }
        dateFilter.$gte = parsedStart;
      }
      if (endDate) {
        const parsedEnd = new Date(endDate);
        if (Number.isNaN(parsedEnd.getTime())) {
          throw createScheduleError('Invalid endDate filter.', 'SCHEDULE_INVALID_DATE_RANGE', 400);
        }
        dateFilter.$lte = parsedEnd;
      }
      query.scheduledFor = dateFilter;
    }

    const parsedLimit = Number.parseInt(String(limit ?? ''), 10);
    const safeLimit = Number.isInteger(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 200) : 50;
    const sortOrder = startDate || endDate ? { scheduledFor: 1 } : { createdAt: -1 };

    const docs = await ScheduledPublication.find(query)
      .populate('articleId', 'title slug primaryKeyword articleType status')
      .sort(sortOrder)
      .limit(safeLimit);

    const activeSchedule =
      docs.find((d) =>
        [
          SCHEDULED_PUBLICATION_STATUSES.SCHEDULED,
          SCHEDULED_PUBLICATION_STATUSES.PUBLISHING
        ].includes(d.status)
      ) || null;
    const latestSchedule = docs[0] || null;

    return {
      activeSchedule: activeSchedule ? activeSchedule.toSafeObject() : null,
      latestSchedule: latestSchedule ? latestSchedule.toSafeObject() : null,
      schedules: docs.map((d) => d.toSafeObject())
    };
  }

  /**
   * Update / reschedule a pending or failed schedule cleanly.
   */
  async updateSchedule({
    userId,
    websiteId,
    articleId,
    scheduleId,
    updates = {},
    now = new Date()
  }) {
    if (
      !mongoose.Types.ObjectId.isValid(String(websiteId || '')) ||
      !mongoose.Types.ObjectId.isValid(String(articleId || '')) ||
      !mongoose.Types.ObjectId.isValid(String(scheduleId || ''))
    ) {
      throw createScheduleError('Valid websiteId, articleId, and scheduleId are required.', 'SCHEDULE_INVALID_ID', 400);
    }

    const [article, schedule] = await Promise.all([
      Article.findOne({ _id: articleId, userId, websiteId }),
      ScheduledPublication.findOne({ _id: scheduleId, userId, websiteId, articleId })
    ]);

    if (!article) {
      throw createScheduleError('Article not found or access denied.', 'ARTICLE_NOT_FOUND', 404);
    }
    if (!schedule) {
      throw createScheduleError('Scheduled publication not found or access denied.', 'SCHEDULE_NOT_FOUND', 404);
    }

    if (schedule.status === SCHEDULED_PUBLICATION_STATUSES.PUBLISHING) {
      throw createScheduleError(
        'Cannot modify a publication that is currently in progress.',
        'SCHEDULE_CURRENTLY_PUBLISHING',
        409
      );
    }
    if (schedule.status === SCHEDULED_PUBLICATION_STATUSES.PUBLISHED) {
      throw createScheduleError(
        'Cannot reschedule an already completed publication. Create a new schedule to republish or update.',
        'SCHEDULE_ALREADY_PUBLISHED',
        400
      );
    }
    if (schedule.status === SCHEDULED_PUBLICATION_STATUSES.CANCELLED) {
      throw createScheduleError(
        'Cannot edit a cancelled schedule. Create a new schedule instead.',
        'SCHEDULE_ALREADY_CANCELLED',
        400
      );
    }

    const nextPlatform = updates.platform || schedule.platform;
    const nextConnectionId = updates.connectionId || schedule.connectionId;
    const nextPublishStatus =
      updates.targetPublishStatus !== undefined
        ? updates.targetPublishStatus === 'draft'
          ? 'draft'
          : 'publish'
        : schedule.targetPublishStatus;

    if (
      updates.platform !== undefined ||
      updates.connectionId !== undefined ||
      updates.targetPublishStatus !== undefined
    ) {
      const dest = await resolveVerifiedDestination({
        userId,
        platform: nextPlatform,
        connectionId: nextConnectionId,
        targetPublishStatus: nextPublishStatus
      });
      schedule.platform = nextPlatform;
      schedule.connectionId = nextConnectionId;
      schedule.destinationName = dest.destinationName;
      schedule.destinationUrl = dest.destinationUrl;
      schedule.targetPublishStatus = nextPublishStatus;
    }

    if (
      updates.scheduledFor !== undefined ||
      updates.localDateTime !== undefined ||
      updates.timezone !== undefined
    ) {
      const hasTimeUpdate = updates.scheduledFor !== undefined || updates.localDateTime !== undefined;
      if (hasTimeUpdate) {
        const { scheduledFor: scheduledUtc, timezone: cleanTz } = resolveScheduledUtcDate({
          scheduledFor: updates.scheduledFor,
          localDateTime: updates.localDateTime,
          timezone: updates.timezone || schedule.timezone || 'UTC',
          now
        });
        schedule.scheduledFor = scheduledUtc;
        schedule.timezone = cleanTz;
      } else if (updates.timezone !== undefined) {
        schedule.timezone = normalizeTimeZone(updates.timezone);
      }
    }

    if (updates.publishOptions && typeof updates.publishOptions === 'object') {
      schedule.publishOptions = sanitizePublishOptions(
        { ...(schedule.publishOptions?.toObject?.() || schedule.publishOptions || {}), ...updates.publishOptions },
        article
      );
    }

    // If rescheduling a previously failed schedule, reset state cleanly to scheduled
    if (schedule.status === SCHEDULED_PUBLICATION_STATUSES.FAILED) {
      schedule.status = SCHEDULED_PUBLICATION_STATUSES.SCHEDULED;
      schedule.retryCount = 0;
      schedule.nextRetryAt = null;
      schedule.failureType = null;
      schedule.lastErrorCode = null;
      schedule.lastErrorMessage = null;
    }

    await schedule.save();
    const updatedArticle = await syncArticleScheduleSummary(article._id, schedule);

    return {
      schedule: schedule.toSafeObject(),
      article: updatedArticle
    };
  }

  /**
   * Cancel a pending or failed scheduled publication atomically.
   */
  async cancelSchedule({ userId, websiteId, articleId, scheduleId, now = new Date() }) {
    if (
      !mongoose.Types.ObjectId.isValid(String(websiteId || '')) ||
      !mongoose.Types.ObjectId.isValid(String(articleId || '')) ||
      !mongoose.Types.ObjectId.isValid(String(scheduleId || ''))
    ) {
      throw createScheduleError('Valid websiteId, articleId, and scheduleId are required.', 'SCHEDULE_INVALID_ID', 400);
    }

    const updated = await ScheduledPublication.findOneAndUpdate(
      {
        _id: scheduleId,
        userId,
        websiteId,
        articleId,
        status: {
          $in: [
            SCHEDULED_PUBLICATION_STATUSES.SCHEDULED,
            SCHEDULED_PUBLICATION_STATUSES.FAILED
          ]
        }
      },
      {
        $set: {
          status: SCHEDULED_PUBLICATION_STATUSES.CANCELLED,
          cancelledAt: now,
          nextRetryAt: null,
          lockedBy: null,
          lockedAt: null
        }
      },
      { returnDocument: 'after' }
    );

    if (!updated) {
      const existing = await ScheduledPublication.findOne({ _id: scheduleId, userId, websiteId, articleId }).lean();
      if (!existing) {
        throw createScheduleError('Scheduled publication not found or access denied.', 'SCHEDULE_NOT_FOUND', 404);
      }
      if (existing.status === SCHEDULED_PUBLICATION_STATUSES.PUBLISHING) {
        throw createScheduleError(
          'Cannot cancel while publication is actively running.',
          'SCHEDULE_CURRENTLY_PUBLISHING',
          409
        );
      }
      throw createScheduleError(
        `Cannot cancel a schedule in "${existing.status}" status.`,
        'SCHEDULE_CANNOT_CANCEL',
        400
      );
    }

    const updatedArticle = await syncArticleScheduleSummary(articleId, updated);
    return {
      schedule: updated.toSafeObject(),
      article: updatedArticle
    };
  }

  /**
   * Manual retry for a failed scheduled publication (or immediate execution trigger).
   */
  async retrySchedule({
    userId,
    websiteId,
    articleId,
    scheduleId,
    now = new Date(),
    publishers = {}
  }) {
    if (
      !mongoose.Types.ObjectId.isValid(String(websiteId || '')) ||
      !mongoose.Types.ObjectId.isValid(String(articleId || '')) ||
      !mongoose.Types.ObjectId.isValid(String(scheduleId || ''))
    ) {
      throw createScheduleError('Valid websiteId, articleId, and scheduleId are required.', 'SCHEDULE_INVALID_ID', 400);
    }

    const existing = await ScheduledPublication.findOne({
      _id: scheduleId,
      userId,
      websiteId,
      articleId
    });

    if (!existing) {
      throw createScheduleError('Scheduled publication not found or access denied.', 'SCHEDULE_NOT_FOUND', 404);
    }
    if (existing.status === SCHEDULED_PUBLICATION_STATUSES.PUBLISHED) {
      throw createScheduleError(
        'This scheduled publication has already completed.',
        'SCHEDULE_ALREADY_PUBLISHED',
        400
      );
    }
    if (existing.status === SCHEDULED_PUBLICATION_STATUSES.CANCELLED) {
      throw createScheduleError(
        'Cancelled schedules cannot be retried. Create a new schedule instead.',
        'SCHEDULE_ALREADY_CANCELLED',
        400
      );
    }
    if (existing.status === SCHEDULED_PUBLICATION_STATUSES.PUBLISHING) {
      throw createScheduleError(
        'Publication is already in progress.',
        'SCHEDULE_CURRENTLY_PUBLISHING',
        409
      );
    }

    const claimed = await ScheduledPublication.findOneAndUpdate(
      {
        _id: existing._id,
        userId,
        status: {
          $in: [
            SCHEDULED_PUBLICATION_STATUSES.FAILED,
            SCHEDULED_PUBLICATION_STATUSES.SCHEDULED
          ]
        }
      },
      {
        $set: {
          status: SCHEDULED_PUBLICATION_STATUSES.PUBLISHING,
          lockedBy: 'manual-retry',
          lockedAt: now,
          nextRetryAt: null,
          lastAttemptAt: now
        },
        $inc: { attemptCount: 1 }
      },
      { returnDocument: 'after' }
    );

    if (!claimed) {
      throw createScheduleError('Schedule could not be claimed for retry.', 'SCHEDULE_CLAIM_CONFLICT', 409);
    }

    return this.executeClaimedSchedule(claimed, {
      now,
      isManualRetry: true,
      publishers
    });
  }

  /**
   * Claim and execute due scheduled publications (called by scheduler worker).
   */
  async processDueSchedules({
    workerId = 'scheduler-worker',
    now = new Date(),
    batchLimit = 10,
    publishers = {}
  } = {}) {
    const staleLockCutoff = new Date(now.getTime() - STALE_PUBLISHING_LOCK_MS);
    const processedInBatch = [];
    const summary = {
      checkedAt: now.toISOString(),
      claimedCount: 0,
      publishedCount: 0,
      retriedCount: 0,
      failedCount: 0,
      results: []
    };

    for (let i = 0; i < batchLimit; i++) {
      // Atomically claim the next due item:
      // 1) Status=scheduled whose scheduledFor <= now AND (nextRetryAt == null || nextRetryAt <= now)
      // 2) Or crashed worker in 'publishing' whose lockedAt < staleLockCutoff
      const claimed = await ScheduledPublication.findOneAndUpdate(
        {
          ...(processedInBatch.length > 0 ? { _id: { $nin: processedInBatch } } : {}),
          $or: [
            {
              status: SCHEDULED_PUBLICATION_STATUSES.SCHEDULED,
              scheduledFor: { $lte: now },
              $or: [{ nextRetryAt: null }, { nextRetryAt: { $lte: now } }]
            },
            {
              status: SCHEDULED_PUBLICATION_STATUSES.PUBLISHING,
              lockedAt: { $lte: staleLockCutoff }
            }
          ]
        },
        {
          $set: {
            status: SCHEDULED_PUBLICATION_STATUSES.PUBLISHING,
            lockedBy: workerId,
            lockedAt: now,
            lastAttemptAt: now
          },
          $inc: { attemptCount: 1 }
        },
        {
          sort: { nextRetryAt: 1, scheduledFor: 1, _id: 1 },
          returnDocument: 'after'
        }
      );

      if (!claimed) {
        break;
      }

      processedInBatch.push(claimed._id);
      summary.claimedCount += 1;
      const outcome = await this.executeClaimedSchedule(claimed, {
        now,
        isManualRetry: false,
        publishers
      });

      summary.results.push({
        scheduleId: claimed._id.toString(),
        articleId: claimed.articleId.toString(),
        platform: claimed.platform,
        status: outcome.schedule.status,
        errorCode: outcome.schedule.lastErrorCode || null
      });

      if (outcome.schedule.status === SCHEDULED_PUBLICATION_STATUSES.PUBLISHED) {
        summary.publishedCount += 1;
      } else if (outcome.schedule.status === SCHEDULED_PUBLICATION_STATUSES.SCHEDULED) {
        summary.retriedCount += 1;
      } else if (outcome.schedule.status === SCHEDULED_PUBLICATION_STATUSES.FAILED) {
        summary.failedCount += 1;
      }
    }

    return summary;
  }

  /**
   * Execute an already-claimed schedule in 'publishing' state against the existing WordPress or Custom API publisher.
   */
  async executeClaimedSchedule(scheduleDoc, { now = new Date(), isManualRetry = false, publishers = {} } = {}) {
    await syncArticleScheduleSummary(scheduleDoc.articleId, scheduleDoc);

    const attemptNumber = scheduleDoc.attemptCount || 1;
    const idempotencyKey = `sched-${scheduleDoc._id.toString()}-a${attemptNumber}`;
    const startedAt = now;
    const rawOpts = scheduleDoc.publishOptions?.toObject?.() || scheduleDoc.publishOptions || {};

    try {
      let result;

      if (scheduleDoc.platform === SCHEDULED_PUBLICATION_PLATFORMS.WORDPRESS) {
        const wpPublisher = publishers.wordpress || wordpressPublishingService;
        result = await wpPublisher.publishArticle({
          userId: scheduleDoc.userId,
          websiteId: scheduleDoc.websiteId,
          articleId: scheduleDoc.articleId,
          connectionId: scheduleDoc.connectionId,
          publishOptions: {
            title: rawOpts.title,
            slug: rawOpts.slug,
            seoTitle: rawOpts.seoTitle,
            metaDescription: rawOpts.metaDescription,
            wpStatus: scheduleDoc.targetPublishStatus === 'draft' ? 'draft' : 'publish',
            includeFeaturedImage: rawOpts.includeFeaturedImage,
            mode: rawOpts.mode || 'auto',
            publishAsNewPost: Boolean(rawOpts.publishAsNewPost),
            idempotencyKey
          }
        });
      } else {
        const customPublisher = publishers.customApi || customApiService;
        result = await customPublisher.publishArticle({
          userId: scheduleDoc.userId,
          websiteId: scheduleDoc.websiteId,
          articleId: scheduleDoc.articleId,
          connectionId: scheduleDoc.connectionId,
          publishOptions: {
            title: rawOpts.title,
            slug: rawOpts.slug,
            excerpt: rawOpts.excerpt,
            seoTitle: rawOpts.seoTitle,
            metaDescription: rawOpts.metaDescription,
            focusKeyword: rawOpts.focusKeyword,
            publishStatus: scheduleDoc.targetPublishStatus === 'draft' ? 'draft' : 'published',
            mode: rawOpts.mode || 'auto',
            publishAsNewPost: Boolean(rawOpts.publishAsNewPost),
            idempotencyKey
          }
        });
      }

      const pubInfo = result?.publishResult || {};
      const destId =
        pubInfo.postId !== undefined && pubInfo.postId !== null
          ? String(pubInfo.postId)
          : pubInfo.destinationArticleId || null;
      const destUrl = pubInfo.publishedUrl || pubInfo.destinationUrl || null;
      const finishedAt = new Date();

      scheduleDoc.status = SCHEDULED_PUBLICATION_STATUSES.PUBLISHED;
      scheduleDoc.publishedAt = finishedAt;
      scheduleDoc.publishedPostId = destId;
      scheduleDoc.publishedUrl = destUrl;
      scheduleDoc.nextRetryAt = null;
      scheduleDoc.failureType = null;
      scheduleDoc.lastErrorCode = null;
      scheduleDoc.lastErrorMessage = null;
      scheduleDoc.lockedBy = null;
      scheduleDoc.lockedAt = null;
      scheduleDoc.attempts.push({
        attemptNumber,
        startedAt,
        finishedAt,
        resultStatus: 'succeeded',
        platform: scheduleDoc.platform,
        operationType: pubInfo.operationType || null,
        destinationId: destId,
        publishedUrl: destUrl
      });

      await scheduleDoc.save();
      const updatedArticle = await syncArticleScheduleSummary(scheduleDoc.articleId, scheduleDoc);

      return {
        success: true,
        schedule: scheduleDoc.toSafeObject(),
        article: updatedArticle,
        publishResult: pubInfo
      };
    } catch (err) {
      const finishedAt = new Date();
      const failureType = classifyScheduleFailure(err);
      const errCode = String(err?.code || 'SCHEDULE_PUBLISH_FAILED').slice(0, 80);
      const errMsg = sanitizeErrorMessage(err);

      const currentRetries = scheduleDoc.retryCount || 0;
      const maxRetries = scheduleDoc.maxRetries ?? DEFAULT_MAX_RETRIES;
      const shouldAutoRetry = !isManualRetry && failureType === 'temporary' && currentRetries < maxRetries;

      let retryScheduledFor = null;
      if (shouldAutoRetry) {
        const backoffMs =
          RETRY_BACKOFF_MS[Math.min(currentRetries, RETRY_BACKOFF_MS.length - 1)] ||
          RETRY_BACKOFF_MS[RETRY_BACKOFF_MS.length - 1];
        const baseRetryMs = Math.max(now.getTime(), finishedAt.getTime());
        retryScheduledFor = new Date(baseRetryMs + backoffMs);

        scheduleDoc.status = SCHEDULED_PUBLICATION_STATUSES.SCHEDULED;
        scheduleDoc.retryCount = currentRetries + 1;
        scheduleDoc.nextRetryAt = retryScheduledFor;
      } else {
        scheduleDoc.status = SCHEDULED_PUBLICATION_STATUSES.FAILED;
        scheduleDoc.nextRetryAt = null;
      }

      scheduleDoc.failureType = failureType;
      scheduleDoc.lastErrorCode = errCode;
      scheduleDoc.lastErrorMessage = errMsg;
      scheduleDoc.lockedBy = null;
      scheduleDoc.lockedAt = null;
      scheduleDoc.attempts.push({
        attemptNumber,
        startedAt,
        finishedAt,
        resultStatus: 'failed',
        platform: scheduleDoc.platform,
        errorCode: errCode,
        errorMessage: errMsg,
        failureType,
        retryScheduledFor
      });

      await scheduleDoc.save();
      const updatedArticle = await syncArticleScheduleSummary(scheduleDoc.articleId, scheduleDoc);

      return {
        success: false,
        schedule: scheduleDoc.toSafeObject(),
        article: updatedArticle,
        error: {
          code: errCode,
          message: errMsg,
          failureType
        }
      };
    }
  }
}

export const scheduledPublicationService = new ScheduledPublicationService();
