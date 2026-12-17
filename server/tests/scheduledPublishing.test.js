import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import User from '../models/User.js';
import Website from '../models/Website.js';
import Article, { ARTICLE_STATUSES } from '../models/Article.js';
import WordPressConnection, {
  WORDPRESS_CONNECTION_STATUSES
} from '../models/WordPressConnection.js';
import CustomApiConnection, {
  CUSTOM_API_AUTH_TYPES,
  CUSTOM_API_CONNECTION_STATUSES
} from '../models/CustomApiConnection.js';
import ScheduledPublication, {
  SCHEDULED_PUBLICATION_STATUSES
} from '../models/ScheduledPublication.js';
import SchedulerLock from '../models/SchedulerLock.js';
import { createAuthToken } from '../utils/tokenHelper.js';
import { encryptWordPressSecret, encryptCustomApiSecret } from '../utils/crypto.js';
import { setWordPressTestOverrides } from '../services/wordpress/wordpressConnectionService.js';
import { setCustomApiTestOverrides } from '../services/customApi/customApiService.js';
import {
  scheduledPublicationService,
  convertZonedWallTimeToUtc
} from '../services/content/scheduledPublicationService.js';
import { runScheduledPublishingTick } from '../services/content/scheduledPublishingScheduler.js';

function makeJsonResponse(status, body, headers = {}) {
  return {
    status,
    headers: {
      get: (k) => headers[String(k || '').toLowerCase()] ?? headers[k] ?? null
    },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body))
  };
}

describe('LINKORA — Feature 45: Automated Content Scheduling', () => {
  let mongoServer;
  let app;
  let origMongoUri;
  let origWpKey;
  let origCustomApiKey;

  let userA;
  let tokenA;
  let websiteA;
  let wpConnA;
  let capiConnA;
  let articleWpA;
  let articleCapiA;

  let userB;
  let tokenB;

  before(async () => {
    mongoServer = await MongoMemoryServer.create({ replSet: { count: 1 } });
    const uri = mongoServer.getUri();
    origMongoUri = process.env.MONGODB_URI;
    origWpKey = process.env.WORDPRESS_ENCRYPTION_KEY;
    origCustomApiKey = process.env.CUSTOM_API_ENCRYPTION_KEY;

    process.env.MONGODB_URI = uri;
    process.env.WORDPRESS_ENCRYPTION_KEY = 'sched-wp-test-key-32-bytes-minimum-secure!';
    process.env.CUSTOM_API_ENCRYPTION_KEY = 'sched-capi-test-key-32-bytes-minimum-secure!';

    await mongoose.connect(uri);
    await Promise.all([
      User.init(),
      Website.init(),
      Article.init(),
      WordPressConnection.init(),
      CustomApiConnection.init(),
      ScheduledPublication.init(),
      SchedulerLock.init()
    ]);

    const { getMongoClientPromise } = await import('../config/db.js');
    app = (await import('../app.js')).default;
    await getMongoClientPromise();
  });

  after(async () => {
    setWordPressTestOverrides({ httpFetcher: null, dnsResolver: null });
    setCustomApiTestOverrides({ httpFetcher: null, dnsResolver: null });
    await mongoose.disconnect();
    if (mongoServer) await mongoServer.stop();
    if (origMongoUri === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = origMongoUri;
    if (origWpKey === undefined) delete process.env.WORDPRESS_ENCRYPTION_KEY;
    else process.env.WORDPRESS_ENCRYPTION_KEY = origWpKey;
    if (origCustomApiKey === undefined) delete process.env.CUSTOM_API_ENCRYPTION_KEY;
    else process.env.CUSTOM_API_ENCRYPTION_KEY = origCustomApiKey;
  });

  beforeEach(async () => {
    setWordPressTestOverrides({
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      httpFetcher: null
    });
    setCustomApiTestOverrides({
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      httpFetcher: null
    });

    await Promise.all([
      User.deleteMany({}),
      Website.deleteMany({}),
      Article.deleteMany({}),
      WordPressConnection.deleteMany({}),
      CustomApiConnection.deleteMany({}),
      ScheduledPublication.deleteMany({}),
      SchedulerLock.deleteMany({})
    ]);

    userA = await User.create({
      name: 'Alice Scheduler',
      email: 'alice.schedule@example.com',
      passwordHash: 'hash',
      role: 'user'
    });
    tokenA = createAuthToken(userA);

    userB = await User.create({
      name: 'Bob Intruder',
      email: 'bob.schedule@example.com',
      passwordHash: 'hash',
      role: 'user'
    });
    tokenB = createAuthToken(userB);

    websiteA = await Website.create({
      userId: userA._id,
      name: 'Alice Editorial',
      domain: 'alice-editorial.example',
      url: 'https://alice-editorial.example',
      verificationToken: 'verify-sched-a'
    });

    wpConnA = await WordPressConnection.create({
      userId: userA._id,
      websiteId: websiteA._id,
      connectionName: 'Alice WP Blog',
      websiteUrl: 'https://wp.alice-editorial.example',
      wordpressUsername: 'alice_editor',
      encryptedApplicationPassword: encryptWordPressSecret('wp-app-secret-1234'),
      connectionStatus: WORDPRESS_CONNECTION_STATUSES.CONNECTED
    });

    capiConnA = await CustomApiConnection.create({
      userId: userA._id,
      websiteId: websiteA._id,
      connectionName: 'Alice Custom CMS',
      endpointUrl: 'https://cms.alice-editorial.example/api/articles',
      authType: CUSTOM_API_AUTH_TYPES.BEARER,
      authHeaderName: 'Authorization',
      encryptedAuthSecret: encryptCustomApiSecret('capi-secret-9999'),
      connectionStatus: CUSTOM_API_CONNECTION_STATUSES.CONNECTED,
      supportsDraftStatus: true,
      supportsUpdate: true
    });

    articleWpA = await Article.create({
      userId: userA._id,
      websiteId: websiteA._id,
      title: 'Scheduled WordPress Deep Dive',
      slug: 'scheduled-wordpress-deep-dive',
      primaryKeyword: 'wordpress scheduling',
      status: ARTICLE_STATUSES.READY_FOR_REVIEW,
      introduction: 'Intro paragraph.',
      sections: [{ heading: 'Section One', content: 'Body text.', order: 0 }],
      conclusion: 'Conclusion paragraph.',
      metadata: {
        seoTitle: 'Scheduled WordPress Deep Dive SEO',
        metaDescription: 'Description for WP schedule.',
        slug: 'scheduled-wordpress-deep-dive'
      }
    });

    articleCapiA = await Article.create({
      userId: userA._id,
      websiteId: websiteA._id,
      title: 'Scheduled Custom API Guide',
      slug: 'scheduled-custom-api-guide',
      primaryKeyword: 'custom api publishing',
      status: ARTICLE_STATUSES.DRAFT,
      introduction: 'Intro custom API.',
      sections: [{ heading: 'API Webhook Section', content: 'Body content.', order: 0 }],
      conclusion: 'Closing thoughts.',
      metadata: {
        seoTitle: 'Scheduled Custom API Guide',
        metaDescription: 'Custom API scheduling description.',
        slug: 'scheduled-custom-api-guide'
      }
    });
  });

  it('1 & 10: converts local wall-clock timezones accurately to UTC and validates inputs', () => {
    // Asia/Kolkata is fixed UTC+05:30: 2027-03-15T14:30 IST => 2027-03-15T09:00:00.000Z
    const istUtc = convertZonedWallTimeToUtc('2027-03-15T14:30', 'Asia/Kolkata');
    assert.equal(istUtc.toISOString(), '2027-03-15T09:00:00.000Z');

    // America/New_York during EDT (UTC-4) vs EST (UTC-5)
    const nySummerUtc = convertZonedWallTimeToUtc('2027-07-10T10:00', 'America/New_York');
    assert.equal(nySummerUtc.toISOString(), '2027-07-10T14:00:00.000Z');

    const nyWinterUtc = convertZonedWallTimeToUtc('2027-01-10T10:00', 'America/New_York');
    assert.equal(nyWinterUtc.toISOString(), '2027-01-10T15:00:00.000Z');

    assert.throws(() => convertZonedWallTimeToUtc('2027-01-10T10:00', 'Mars/Phobos'), {
      code: 'SCHEDULE_INVALID_TIMEZONE'
    });
    assert.throws(() => convertZonedWallTimeToUtc('2027-02-30T10:00', 'UTC'), {
      code: 'SCHEDULE_INVALID_DATETIME'
    });
  });

  it('1, 2, 3, 4 & 11: schedules for future time, stores in MongoDB, waits until due time, publishes to WordPress, and keeps manual publish working', async () => {
    let wpPostCalls = 0;
    setWordPressTestOverrides({
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      httpFetcher: async (url, opts) => {
        if (String(url).includes('/wp-json/wp/v2/types/post')) {
          return makeJsonResponse(200, { rest_base: 'posts' });
        }
        if (String(url).includes('/wp-json/wp/v2/posts') && opts.method === 'POST') {
          wpPostCalls += 1;
          return makeJsonResponse(201, {
            id: 500 + wpPostCalls,
            link: `https://wp.alice-editorial.example/posts/${500 + wpPostCalls}`,
            status: 'publish'
          });
        }
        return makeJsonResponse(200, { name: 'Alice WP' });
      }
    });

    const futureIstWall = '2027-05-20T18:30'; // 2027-05-20T13:00:00.000Z
    const createRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${articleWpA._id}/schedule`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        platform: 'wordpress',
        connectionId: wpConnA._id.toString(),
        localDateTime: futureIstWall,
        timezone: 'Asia/Kolkata',
        targetPublishStatus: 'publish'
      });

    assert.equal(createRes.status, 201);
    assert.equal(createRes.body.schedule.status, SCHEDULED_PUBLICATION_STATUSES.SCHEDULED);
    assert.equal(createRes.body.schedule.scheduledFor, '2027-05-20T13:00:00.000Z');
    assert.equal(createRes.body.schedule.timezone, 'Asia/Kolkata');

    // Persisted in MongoDB and synced on Article
    const savedDoc = await ScheduledPublication.findById(createRes.body.schedule._id).lean();
    assert.ok(savedDoc);
    assert.equal(savedDoc.scheduledFor.toISOString(), '2027-05-20T13:00:00.000Z');

    // Tick BEFORE scheduled time must NOT publish anything
    const earlyTick = await runScheduledPublishingTick({
      now: new Date('2027-05-20T12:59:59.000Z'),
      instanceId: 'worker-early'
    });
    assert.equal(earlyTick.executed, true);
    assert.equal(earlyTick.claimedCount, 0);
    assert.equal(wpPostCalls, 0);

    // Tick AT scheduled time publishes automatically via existing WP service
    const dueTick = await runScheduledPublishingTick({
      now: new Date('2027-05-20T13:00:01.000Z'),
      instanceId: 'worker-due'
    });
    assert.equal(dueTick.claimedCount, 1);
    assert.equal(dueTick.publishedCount, 1);
    assert.equal(wpPostCalls, 1);

    const completed = await ScheduledPublication.findById(savedDoc._id).lean();
    assert.equal(completed.status, SCHEDULED_PUBLICATION_STATUSES.PUBLISHED);
    assert.equal(completed.publishedPostId, '501');
    assert.equal(completed.publishedUrl, 'https://wp.alice-editorial.example/posts/501');
    assert.equal(completed.attempts.length, 1);
    assert.equal(completed.attempts[0].resultStatus, 'succeeded');

    const refreshedArticle = await Article.findById(articleWpA._id).lean();
    assert.equal(refreshedArticle.status, ARTICLE_STATUSES.PUBLISHED);
    assert.equal(refreshedArticle.wordpressPublishing.postId, 501);
    assert.equal(refreshedArticle.scheduledPublishing.status, SCHEDULED_PUBLICATION_STATUSES.PUBLISHED);

    // Existing manual WordPress publish remains functional (updates post #501 cleanly)
    const manualRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${articleWpA._id}/publish/wordpress`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        connectionId: wpConnA._id.toString(),
        wpStatus: 'publish'
      });
    assert.equal(manualRes.status, 200);
    assert.equal(manualRes.body.publishResult.postId, 502);
  });

  it('6 & 9: schedules and publishes to Custom API while preventing duplicate execution across concurrent workers', async () => {
    let capiCalls = 0;
    setCustomApiTestOverrides({
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      httpFetcher: async (_url, opts) => {
        if (opts.method === 'POST') {
          capiCalls += 1;
          await new Promise((r) => setTimeout(r, 30));
          return makeJsonResponse(201, {
            id: `capi-post-${capiCalls}`,
            url: `https://cms.alice-editorial.example/blog/capi-post-${capiCalls}`,
            status: 'published'
          });
        }
        return makeJsonResponse(200, { ok: true });
      }
    });

    const createRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${articleCapiA._id}/schedule`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        platform: 'custom_api',
        connectionId: capiConnA._id.toString(),
        scheduledFor: '2027-06-01T10:00:00.000Z',
        timezone: 'UTC',
        targetPublishStatus: 'publish'
      });
    assert.equal(createRes.status, 201);

    // Duplicate schedule for same article must be blocked with 409
    const dupRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${articleCapiA._id}/schedule`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        platform: 'custom_api',
        connectionId: capiConnA._id.toString(),
        scheduledFor: '2027-06-01T12:00:00.000Z',
        timezone: 'UTC'
      });
    assert.equal(dupRes.status, 409);
    assert.equal(dupRes.body.code, 'SCHEDULE_ALREADY_EXISTS');

    // Simulate two concurrent scheduler workers racing at due time (different distributed lock names OR direct processDueSchedules race)
    const dueNow = new Date('2027-06-01T10:00:05.000Z');
    const [r1, r2] = await Promise.all([
      scheduledPublicationService.processDueSchedules({ workerId: 'worker-1', now: dueNow }),
      scheduledPublicationService.processDueSchedules({ workerId: 'worker-2', now: dueNow })
    ]);

    assert.equal(r1.claimedCount + r2.claimedCount, 1, 'Atomic claim guarantees exactly one worker publishes');
    assert.equal(capiCalls, 1, 'Destination Custom API must be called exactly once');

    // Also verify distributed SchedulerLock rejects overlapping instance ticks
    const tickA = runScheduledPublishingTick({
      now: new Date('2027-06-01T10:05:00.000Z'),
      instanceId: 'render-a',
      scheduleService: {
        processDueSchedules: async () => {
          await new Promise((r) => setTimeout(r, 40));
          return { claimedCount: 0, publishedCount: 0, retriedCount: 0, failedCount: 0, results: [] };
        }
      }
    });
    await new Promise((r) => setTimeout(r, 5));
    const tickB = await runScheduledPublishingTick({
      now: new Date('2027-06-01T10:05:00.000Z'),
      instanceId: 'render-b'
    });
    assert.equal(tickB.skipped, true);
    assert.equal(tickB.reason, 'distributed_lock_held');
    await tickA;
  });

  it('7: handles temporary vs permanent failures, bounded auto-retries, and manual retry', async () => {
    let mode = 'timeout';
    setCustomApiTestOverrides({
      dnsResolver: async () => [{ address: '93.184.216.34', family: 4 }],
      httpFetcher: async () => {
        if (mode === 'timeout') {
          return makeJsonResponse(503, { message: 'Temporary upstream overload' });
        }
        if (mode === 'auth_fail') {
          return makeJsonResponse(401, { message: 'Invalid token' });
        }
        return makeJsonResponse(201, {
          id: 'recovered-1',
          url: 'https://cms.alice-editorial.example/blog/recovered-1',
          status: 'published'
        });
      }
    });

    const createRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${articleCapiA._id}/schedule`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        platform: 'custom_api',
        connectionId: capiConnA._id.toString(),
        scheduledFor: '2027-06-10T10:00:00.000Z',
        timezone: 'UTC'
      });
    assert.equal(createRes.status, 201);
    const schedId = createRes.body.schedule._id;

    // 1. Temporary failure (503) schedules controlled retry +1m instead of failing permanently
    await scheduledPublicationService.processDueSchedules({
      now: new Date('2027-06-10T10:00:01.000Z'),
      workerId: 'w-retry'
    });
    let doc = await ScheduledPublication.findById(schedId).lean();
    assert.equal(
      doc.status,
      SCHEDULED_PUBLICATION_STATUSES.SCHEDULED,
      `Got status=${doc.status}, failureType=${doc.failureType}, retryCount=${doc.retryCount}, maxRetries=${doc.maxRetries}, attempts=${doc.attempts?.length}, code=${doc.lastErrorCode}, msg=${doc.lastErrorMessage}`
    );
    assert.equal(doc.retryCount, 1);
    assert.equal(doc.failureType, 'temporary');
    assert.ok(doc.nextRetryAt);

    // Tick before nextRetryAt skips cleanly
    const earlyRetryTick = await scheduledPublicationService.processDueSchedules({
      now: new Date(doc.nextRetryAt.getTime() - 5000),
      workerId: 'w-retry'
    });
    assert.equal(earlyRetryTick.claimedCount, 0);

    // 2. Permanent failure (401 auth error) immediately marks 'failed' and stops retrying automatically
    mode = 'auth_fail';
    await scheduledPublicationService.processDueSchedules({
      now: new Date(doc.nextRetryAt.getTime() + 1000),
      workerId: 'w-retry'
    });
    doc = await ScheduledPublication.findById(schedId).lean();
    assert.equal(doc.status, SCHEDULED_PUBLICATION_STATUSES.FAILED);
    assert.equal(doc.failureType, 'permanent');
    assert.equal(doc.nextRetryAt, null);
    assert.equal(doc.lastErrorCode, 'CUSTOM_API_AUTH_FAILED');
    assert.equal(doc.attempts.length, 2);

    // Fix credentials/remote status & trigger user manual retry via API endpoint
    mode = 'ok';
    const retryRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${articleCapiA._id}/schedules/${schedId}/retry`)
      .set('Authorization', `Bearer ${tokenA}`);
    assert.equal(retryRes.status, 200);
    assert.equal(retryRes.body.schedule.status, SCHEDULED_PUBLICATION_STATUSES.PUBLISHED);
    assert.equal(retryRes.body.schedule.publishedPostId, 'recovered-1');
    assert.equal(retryRes.body.schedule.attempts.length, 3);
  });

  it('8 & ownership security: supports rescheduling, cancelling, rejects past dates, and enforces per-user ownership isolation', async () => {
    // Rejects scheduling in the past
    const pastRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${articleWpA._id}/schedule`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        platform: 'wordpress',
        connectionId: wpConnA._id.toString(),
        scheduledFor: '2020-01-01T00:00:00.000Z',
        timezone: 'UTC'
      });
    assert.equal(pastRes.status, 400);
    assert.equal(pastRes.body.code, 'SCHEDULE_TIME_IN_PAST');

    // User B cannot schedule User A's article or use User A's connection
    const crossUserCreate = await request(app)
      .post(`/api/articles/${websiteA._id}/${articleWpA._id}/schedule`)
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        platform: 'wordpress',
        connectionId: wpConnA._id.toString(),
        scheduledFor: '2027-08-01T10:00:00.000Z',
        timezone: 'UTC'
      });
    assert.equal(crossUserCreate.status, 404);

    // User A creates a valid schedule
    const createRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${articleWpA._id}/schedule`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        platform: 'wordpress',
        connectionId: wpConnA._id.toString(),
        localDateTime: '2027-08-01T09:00',
        timezone: 'UTC'
      });
    assert.equal(createRes.status, 201);
    const schedId = createRes.body.schedule._id;

    // Reschedule to Europe/Berlin (+02:00 in August)
    const patchRes = await request(app)
      .patch(`/api/articles/${websiteA._id}/${articleWpA._id}/schedules/${schedId}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        localDateTime: '2027-08-02T14:00',
        timezone: 'Europe/Berlin'
      });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.body.schedule.scheduledFor, '2027-08-02T12:00:00.000Z');
    assert.equal(patchRes.body.schedule.timezone, 'Europe/Berlin');

    // User B cannot cancel User A's schedule
    const crossCancel = await request(app)
      .post(`/api/articles/${websiteA._id}/${articleWpA._id}/schedules/${schedId}/cancel`)
      .set('Authorization', `Bearer ${tokenB}`);
    assert.equal(crossCancel.status, 404);

    // User A cancels schedule cleanly; cancelled jobs never publish
    const cancelRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${articleWpA._id}/schedules/${schedId}/cancel`)
      .set('Authorization', `Bearer ${tokenA}`);
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.body.schedule.status, SCHEDULED_PUBLICATION_STATUSES.CANCELLED);

    const tickAfterCancel = await runScheduledPublishingTick({
      now: new Date('2027-08-02T12:05:00.000Z'),
      instanceId: 'worker-cancel-check'
    });
    assert.equal(tickAfterCancel.claimedCount, 0);

    // Never expose encrypted credentials in schedule endpoints
    const listRes = await request(app)
      .get(`/api/articles/${websiteA._id}/${articleWpA._id}/schedules`)
      .set('Authorization', `Bearer ${tokenA}`);
    assert.equal(listRes.status, 200);
    const jsonDump = JSON.stringify(listRes.body);
    assert.equal(jsonDump.includes('encryptedApplicationPassword'), false);
    assert.equal(jsonDump.includes('encryptedAuthSecret'), false);
    assert.equal(jsonDump.includes('wp-app-secret-1234'), false);
  });

  it('calendar backend: supports date-range, platform, status, and cancelled exclusion filters with populated article titles and ownership enforcement', async () => {
    const wpSchedRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${articleWpA._id}/schedule`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        platform: 'wordpress',
        connectionId: wpConnA._id.toString(),
        scheduledFor: '2027-09-10T10:00:00.000Z',
        timezone: 'UTC'
      });
    assert.equal(wpSchedRes.status, 201);

    const capiSchedRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${articleCapiA._id}/schedule`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        platform: 'custom_api',
        connectionId: capiConnA._id.toString(),
        scheduledFor: '2027-09-20T14:30:00.000Z',
        timezone: 'America/New_York'
      });
    assert.equal(capiSchedRes.status, 201);

    // Create and cancel a third article schedule in the same month
    const cancelArticle = await Article.create({
      userId: userA._id,
      websiteId: websiteA._id,
      title: 'Cancelled Calendar Entry',
      slug: 'cancelled-calendar-entry',
      primaryKeyword: 'cancelled schedule',
      status: ARTICLE_STATUSES.DRAFT
    });
    const cancelSchedRes = await request(app)
      .post(`/api/articles/${websiteA._id}/${cancelArticle._id}/schedule`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        platform: 'wordpress',
        connectionId: wpConnA._id.toString(),
        scheduledFor: '2027-09-25T09:00:00.000Z',
        timezone: 'UTC'
      });
    assert.equal(cancelSchedRes.status, 201);

    await request(app)
      .post(`/api/articles/${websiteA._id}/${cancelArticle._id}/schedules/${cancelSchedRes.body.schedule._id}/cancel`)
      .set('Authorization', `Bearer ${tokenA}`);

    // Default calendar query excludes cancelled items and populates articleTitle
    const defaultCalRes = await request(app)
      .get(`/api/articles/${websiteA._id}/schedules?startDate=2027-09-01T00:00:00.000Z&endDate=2027-09-30T23:59:59.999Z`)
      .set('Authorization', `Bearer ${tokenA}`);
    assert.equal(defaultCalRes.status, 200);
    assert.equal(defaultCalRes.body.schedules.length, 2);
    assert.equal(defaultCalRes.body.schedules[0].articleTitle, 'Scheduled WordPress Deep Dive');
    assert.equal(defaultCalRes.body.schedules[1].articleTitle, 'Scheduled Custom API Guide');

    // Date-range subset returns only events inside that window
    const narrowRangeRes = await request(app)
      .get(`/api/articles/${websiteA._id}/schedules?startDate=2027-09-15T00:00:00.000Z&endDate=2027-09-22T23:59:59.999Z`)
      .set('Authorization', `Bearer ${tokenA}`);
    assert.equal(narrowRangeRes.status, 200);
    assert.equal(narrowRangeRes.body.schedules.length, 1);
    assert.equal(narrowRangeRes.body.schedules[0].platform, 'custom_api');

    // Combined platform + status + includeCancelled filter
    const cancelledOnlyRes = await request(app)
      .get(`/api/articles/${websiteA._id}/schedules?platform=wordpress&status=cancelled`)
      .set('Authorization', `Bearer ${tokenA}`);
    assert.equal(cancelledOnlyRes.status, 200);
    assert.equal(cancelledOnlyRes.body.schedules.length, 1);
    assert.equal(cancelledOnlyRes.body.schedules[0].articleTitle, 'Cancelled Calendar Entry');

    // Website ownership enforced strictly
    const otherUserCalRes = await request(app)
      .get(`/api/articles/${websiteA._id}/schedules`)
      .set('Authorization', `Bearer ${tokenB}`);
    assert.equal(otherUserCalRes.status, 404);
  });
});
