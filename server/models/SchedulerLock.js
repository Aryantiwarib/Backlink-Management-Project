import mongoose from 'mongoose';

const schedulerLockSchema = new mongoose.Schema(
  {
    lockName: {
      type: String,
      required: true,
      unique: true,
      trim: true
    },
    ownerId: {
      type: String,
      default: null
    },
    lockedUntil: {
      type: Date,
      default: null,
      index: true
    },
    acquiredAt: {
      type: Date,
      default: null
    },
    heartbeatAt: {
      type: Date,
      default: null
    },
    lastRunStartedAt: {
      type: Date,
      default: null
    },
    lastRunFinishedAt: {
      type: Date,
      default: null
    },
    lastRunStatus: {
      type: String,
      default: null
    },
    lastRunSummary: {
      type: mongoose.Schema.Types.Mixed,
      default: null
    }
  },
  {
    timestamps: true
  }
);

const SchedulerLock = mongoose.model('SchedulerLock', schedulerLockSchema);

export default SchedulerLock;
