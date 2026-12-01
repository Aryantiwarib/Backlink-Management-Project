import mongoose from 'mongoose';
import { PLAN_KEYS } from '../config/plans.js';

export const PAID_PLAN_KEYS = Object.freeze([
  PLAN_KEYS.STARTER,
  PLAN_KEYS.GROWTH,
  PLAN_KEYS.AGENCY
]);

export const TOKEN_AUDIENCES = Object.freeze({
  ALL_USERS: 'all_users',
  SPECIFIC_USERS: 'specific_users'
});

export const TOKEN_DURATION_TYPES = Object.freeze({
  FIXED: 'fixed',
  PERMANENT: 'permanent'
});

export const TOKEN_STATUSES = Object.freeze({
  ACTIVE: 'active',
  DISABLED: 'disabled',
  EXHAUSTED: 'exhausted',
  EXPIRED: 'expired'
});

const discountTokenSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      default: '',
      trim: true,
      maxlength: [120, 'Token label cannot exceed 120 characters']
    },
    token: {
      type: String,
      required: [true, 'Discount token code is required'],
      unique: true,
      uppercase: true,
      trim: true,
      minlength: [4, 'Token code must be at least 4 characters'],
      maxlength: [48, 'Token code cannot exceed 48 characters'],
      match: [/^[A-Z0-9_-]+$/, 'Token code may only contain A-Z, 0-9, underscore, or hyphen']
    },
    discountPercentage: {
      type: Number,
      default: 100,
      required: true,
      min: [1, 'Discount percentage must be at least 1%'],
      max: [100, 'Discount percentage cannot exceed 100%']
    },
    applicablePlans: {
      type: [
        {
          type: String,
          enum: PAID_PLAN_KEYS,
          lowercase: true,
          trim: true
        }
      ],
      required: [true, 'At least one applicable paid plan is required'],
      validate: {
        validator: (arr) => Array.isArray(arr) && arr.length > 0,
        message: 'applicablePlans must include at least one paid plan (starter, growth, or agency).'
      }
    },
    audience: {
      type: String,
      enum: Object.values(TOKEN_AUDIENCES),
      default: TOKEN_AUDIENCES.ALL_USERS,
      required: true
    },
    allowedUserIds: {
      type: [
        {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'User'
        }
      ],
      default: []
    },
    durationType: {
      type: String,
      enum: Object.values(TOKEN_DURATION_TYPES),
      required: true,
      default: TOKEN_DURATION_TYPES.FIXED
    },
    durationDays: {
      type: Number,
      default: null,
      min: [1, 'Duration days must be at least 1'],
      validate: {
        validator: function (val) {
          if (this.durationType === TOKEN_DURATION_TYPES.FIXED) {
            return Number.isInteger(val) && val >= 1;
          }
          return val === null || val === undefined;
        },
        message: 'durationDays must be a positive integer for fixed duration and empty for permanent access.'
      }
    },
    maxRedemptions: {
      type: Number,
      default: 1,
      validate: {
        validator: (val) => val === null || (Number.isInteger(val) && val >= 1),
        message: 'maxRedemptions must be null (unlimited) or an integer >= 1.'
      }
    },
    allowMultiplePerUser: {
      type: Boolean,
      default: false
    },
    redeemedCount: {
      type: Number,
      default: 0,
      min: 0
    },
    expiresAt: {
      type: Date,
      default: null
    },
    status: {
      type: String,
      enum: Object.values(TOKEN_STATUSES),
      default: TOKEN_STATUSES.ACTIVE,
      required: true
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    disabledAt: {
      type: Date,
      default: null
    },
    disabledBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    }
  },
  {
    timestamps: true
  }
);

discountTokenSchema.index({ status: 1, expiresAt: 1 });
discountTokenSchema.index({ createdAt: -1 });

const DiscountToken = mongoose.model('DiscountToken', discountTokenSchema);

export default DiscountToken;
