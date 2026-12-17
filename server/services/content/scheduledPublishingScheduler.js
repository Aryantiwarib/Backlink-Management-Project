import crypto from 'crypto';
import os from 'os';
import mongoose from 'mongoose';
import SchedulerLock from '../../models/SchedulerLock.js';
import { scheduledPublicationService } from './scheduledPublicationService.js';

export const SCHEDULED_PUBLISHING_LOCK_NAME = 'scheduled_content_publishing';

const DEFAULT_INTERVAL_MS = 30 * 1000;
const DEFAULT_LEASE_TTL_MS = 3 * 60 * 1000;

const defaultInstanceId =
  (process.env.RENDER_INSTANCE_ID && String(process.env.RENDER_INSTANCE_ID).trim()) ||
  `${os.hostname()}-${process.pid}-${crypto.randomUUID()}`;

let schedulerIntervalId = null;
const activeInstanceTicks = new Map();

function resolvePositiveMs(value, fallbackMs) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallbackMs;
}

async function acquireDistributedLock({
  LockModel = SchedulerLock,
  lockName = SCHEDULED_PUBLISHING_LOCK_NAME,
  ownerId = defaultInstanceId,
  leaseDurationMs = DEFAULT_LEASE_TTL_MS,
  now = new Date()
}) {
  const leaseUntil = new Date(now.getTime() + leaseDurationMs);

  const existing = await LockModel.findOneAndUpdate(
    {
      lockName,
      $or: [
        { lockedUntil: null },
        { lockedUntil: { $lte: now } },
        { ownerId }
      ]
    },
    {
      $set: {
        ownerId,
        lockedUntil: leaseUntil,
        acquiredAt: now,
        heartbeatAt: now,
        lastRunStartedAt: now
      }
    },
    { returnDocument: 'after' }
  );

  if (existing) {
    return { acquired: true, lock: existing };
  }

  try {
    const created = await LockModel.create({
      lockName,
      ownerId,
      lockedUntil: leaseUntil,
      acquiredAt: now,
      heartbeatAt: now,
      lastRunStartedAt: now
    });
    return { acquired: true, lock: created };
  } catch (err) {
    if (err?.code === 11000) {
      return { acquired: false, reason: 'distributed_lock_held' };
    }
    throw err;
  }
}

async function releaseDistributedLock({
  LockModel = SchedulerLock,
  lockName = SCHEDULED_PUBLISHING_LOCK_NAME,
  ownerId = defaultInstanceId,
  lastRunStatus = 'ok',
  lastRunSummary = null,
  finishedAt = new Date()
}) {
  await LockModel.findOneAndUpdate(
    { lockName, ownerId },
    {
      $set: {
        ownerId: null,
        lockedUntil: finishedAt,
        heartbeatAt: finishedAt,
        lastRunFinishedAt: finishedAt,
        lastRunStatus,
        lastRunSummary
      }
    },
    { returnDocument: 'after' }
  ).catch((err) => {
    console.error('[ScheduledPublishingScheduler] Failed releasing lock:', err.message);
  });
}

/**
 * Execute one non-overlapping, distributed-lock-coordinated scheduled publishing pass.
 */
export async function runScheduledPublishingTick(options = {}) {
  const {
    instanceId = defaultInstanceId,
    lockName = SCHEDULED_PUBLISHING_LOCK_NAME,
    leaseDurationMs = resolvePositiveMs(
      process.env.CONTENT_SCHEDULE_LOCK_TTL_MS,
      DEFAULT_LEASE_TTL_MS
    ),
    now = new Date(),
    batchLimit = 10,
    publishers = {},
    scheduleService = scheduledPublicationService,
    LockModel = SchedulerLock,
    skipDbReadyCheck = false
  } = options;

  if (activeInstanceTicks.has(instanceId)) {
    return {
      executed: false,
      skipped: true,
      reason: 'in_process_overlap'
    };
  }

  let resolveTracked;
  const trackedPromise = new Promise((resolve) => {
    resolveTracked = resolve;
  });
  activeInstanceTicks.set(instanceId, trackedPromise);

  try {
    if (!skipDbReadyCheck && LockModel === SchedulerLock && mongoose.connection.readyState !== 1) {
      return {
        executed: false,
        skipped: true,
        reason: 'db_not_connected'
      };
    }

    let lockResult;
    try {
      lockResult = await acquireDistributedLock({
        LockModel,
        lockName,
        ownerId: instanceId,
        leaseDurationMs,
        now
      });
    } catch (lockErr) {
      console.error('[ScheduledPublishingScheduler] Failed acquiring distributed lock:', lockErr.message);
      return {
        executed: false,
        skipped: true,
        reason: 'lock_error',
        error: lockErr.message
      };
    }

    if (!lockResult.acquired) {
      return {
        executed: false,
        skipped: true,
        reason: lockResult.reason || 'distributed_lock_held'
      };
    }

    let summary = null;
    let status = 'ok';
    try {
      summary = await scheduleService.processDueSchedules({
        workerId: instanceId,
        now,
        batchLimit,
        publishers
      });
      if (summary.failedCount > 0 && summary.publishedCount === 0) {
        status = 'partial_failure';
      }
      return {
        executed: true,
        skipped: false,
        status,
        instanceId,
        ...summary
      };
    } catch (err) {
      status = 'failed';
      summary = { error: err?.message || String(err) };
      console.error('[ScheduledPublishingScheduler] Tick error:', err?.message || err);
      return {
        executed: true,
        skipped: false,
        status,
        error: summary.error
      };
    } finally {
      await releaseDistributedLock({
        LockModel,
        lockName,
        ownerId: instanceId,
        lastRunStatus: status,
        lastRunSummary: summary
      });
    }
  } finally {
    activeInstanceTicks.delete(instanceId);
    resolveTracked();
  }
}

export function startScheduledPublishingScheduler(options = {}) {
  if (schedulerIntervalId) {
    console.log('[ScheduledPublishingScheduler] Scheduler is already active.');
    return false;
  }

  const intervalMs = resolvePositiveMs(
    options.intervalMs ?? process.env.CONTENT_SCHEDULE_INTERVAL_MS,
    DEFAULT_INTERVAL_MS
  );
  const runOnStartup = options.runOnStartup !== false;
  const tickOptions = { ...options };
  delete tickOptions.intervalMs;
  delete tickOptions.runOnStartup;

  console.log(
    `[ScheduledPublishingScheduler] Starting automated content scheduler (every ${Math.round(intervalMs / 1000)}s)...`
  );

  if (runOnStartup) {
    runScheduledPublishingTick(tickOptions).catch((err) => {
      console.error('[ScheduledPublishingScheduler] Startup tick error:', err.message);
    });
  }

  schedulerIntervalId = setInterval(() => {
    runScheduledPublishingTick(tickOptions).catch((err) => {
      console.error('[ScheduledPublishingScheduler] Scheduled tick error:', err.message);
    });
  }, intervalMs);

  return true;
}

export function stopScheduledPublishingScheduler({ awaitInFlight = false } = {}) {
  const wasActive = Boolean(schedulerIntervalId);
  if (schedulerIntervalId) {
    clearInterval(schedulerIntervalId);
    schedulerIntervalId = null;
    console.log('[ScheduledPublishingScheduler] Scheduler stopped.');
  }

  if (awaitInFlight) {
    return Promise.allSettled(Array.from(activeInstanceTicks.values())).then(() => wasActive);
  }

  return wasActive;
}

export function isScheduledPublishingSchedulerRunning() {
  return Boolean(schedulerIntervalId);
}
