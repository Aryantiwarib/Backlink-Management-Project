import crypto from 'crypto';
import os from 'os';
import mongoose from 'mongoose';
import SchedulerLock from '../models/SchedulerLock.js';
import { imageCreditService } from './imageCreditService.js';
import { mediaStorageService } from './mediaStorageService.js';

export const MAINTENANCE_LOCK_NAME = 'phase1_maintenance';

const DEFAULT_INTERVAL_MS = 60 * 1000;
const DEFAULT_LEASE_TTL_MS = 4 * 60 * 1000;

const defaultInstanceId =
  (process.env.RENDER_INSTANCE_ID && String(process.env.RENDER_INSTANCE_ID).trim()) ||
  `${os.hostname()}-${process.pid}-${crypto.randomUUID()}`;

let schedulerIntervalId = null;
const activeInstanceTicks = new Map();

function resolvePositiveMs(value, fallbackMs) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallbackMs;
}

/**
 * Attempt atomic acquisition of the MongoDB distributed scheduler lease.
 * Uses findOneAndUpdate on expired/self-owned lock followed by unique create
 * to avoid upsert + $or E11000 hazards under concurrent startup.
 */
async function acquireDistributedLock({
  LockModel = SchedulerLock,
  lockName = MAINTENANCE_LOCK_NAME,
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
  lockName = MAINTENANCE_LOCK_NAME,
  ownerId = defaultInstanceId,
  lastRunStatus = 'ok',
  lastRunSummary = null,
  finishedAt = new Date()
}) {
  // Fence release strictly by ownerId so a slow worker never releases another instance's stolen lease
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
    console.error('[MaintenanceScheduler] Failed releasing distributed lock:', err.message);
  });
}

async function runIsolatedTask(label, fn) {
  try {
    const result = await fn();
    return { ok: true, result, error: null };
  } catch (err) {
    console.error(`[MaintenanceScheduler] ${label} failed:`, err?.message || err);
    return { ok: false, result: null, error: err?.message || String(err) };
  }
}

/**
 * Execute one non-overlapping, distributed-coordinated maintenance pass.
 */
export async function runMaintenanceTick(options = {}) {
  const {
    instanceId = defaultInstanceId,
    lockName = MAINTENANCE_LOCK_NAME,
    leaseDurationMs = resolvePositiveMs(process.env.MAINTENANCE_LOCK_TTL_MS, DEFAULT_LEASE_TTL_MS),
    now = new Date(),
    creditService = imageCreditService,
    storageService = mediaStorageService,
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
      console.error('[MaintenanceScheduler] Failed acquiring distributed lock:', lockErr.message);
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

    let creditOutcome = { ok: false, result: null, error: 'not_executed' };
    let storageOutcome = { ok: false, result: null, error: 'not_executed' };

    try {
      creditOutcome = await runIsolatedTask('recoverStaleReservations', () =>
        creditService.recoverStaleReservations()
      );
      storageOutcome = await runIsolatedTask('retryPendingDeletions', () =>
        storageService.retryPendingDeletions()
      );

      const status =
        creditOutcome.ok && storageOutcome.ok
          ? 'ok'
          : !creditOutcome.ok && !storageOutcome.ok
          ? 'failed'
          : 'partial_failure';

      return {
        executed: true,
        skipped: false,
        status,
        instanceId,
        recoverStaleReservations: creditOutcome,
        retryPendingDeletions: storageOutcome
      };
    } finally {
      const status =
        creditOutcome.ok && storageOutcome.ok
          ? 'ok'
          : !creditOutcome.ok && !storageOutcome.ok
          ? 'failed'
          : 'partial_failure';

      await releaseDistributedLock({
        LockModel,
        lockName,
        ownerId: instanceId,
        lastRunStatus: status,
        lastRunSummary: {
          recoverStaleReservations: creditOutcome.ok
            ? creditOutcome.result
            : { error: creditOutcome.error },
          retryPendingDeletions: storageOutcome.ok
            ? storageOutcome.result
            : { error: storageOutcome.error }
        }
      });
    }
  } finally {
    activeInstanceTicks.delete(instanceId);
    resolveTracked();
  }
}

export function startMaintenanceScheduler(options = {}) {
  if (schedulerIntervalId) {
    console.log('[MaintenanceScheduler] Scheduler is already active.');
    return false;
  }

  const intervalMs = resolvePositiveMs(
    options.intervalMs ?? process.env.MAINTENANCE_SCHEDULER_INTERVAL_MS,
    DEFAULT_INTERVAL_MS
  );
  const runOnStartup = options.runOnStartup !== false;
  const tickOptions = { ...options };
  delete tickOptions.intervalMs;
  delete tickOptions.runOnStartup;

  console.log(
    `[MaintenanceScheduler] Starting Phase 1 maintenance scheduler (every ${Math.round(intervalMs / 1000)}s)...`
  );

  if (runOnStartup) {
    runMaintenanceTick(tickOptions).catch((err) => {
      console.error('[MaintenanceScheduler] Startup tick error:', err.message);
    });
  }

  schedulerIntervalId = setInterval(() => {
    runMaintenanceTick(tickOptions).catch((err) => {
      console.error('[MaintenanceScheduler] Scheduled tick error:', err.message);
    });
  }, intervalMs);

  return true;
}

export function stopMaintenanceScheduler({ awaitInFlight = false } = {}) {
  const wasActive = Boolean(schedulerIntervalId);
  if (schedulerIntervalId) {
    clearInterval(schedulerIntervalId);
    schedulerIntervalId = null;
    console.log('[MaintenanceScheduler] Scheduler stopped.');
  }

  if (awaitInFlight) {
    return Promise.allSettled(Array.from(activeInstanceTicks.values())).then(() => wasActive);
  }

  return wasActive;
}

export function isMaintenanceSchedulerRunning() {
  return Boolean(schedulerIntervalId);
}
