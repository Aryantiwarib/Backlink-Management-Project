import mongoose from 'mongoose';
import { CUMULATIVE_METRICS } from '../config/plans.js';

/**
 * CumulativeReservation Model
 * Tracks short-lived in-flight cumulative quota reservations (`websites`, `campaigns`, `savedProspects`)
 * between atomic slot acquisition and database entity persistence.
 *
 * Ensures drift recovery never erases valid concurrent in-flight creations while allowing
 * expired/crashed reservations to be safely reclaimed across backend instances.
 */
const cumulativeReservationSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User ID is required for cumulative reservation'],
      index: true
    },
    resourceKey: {
      type: String,
      enum: CUMULATIVE_METRICS,
      required: [true, 'Resource key is required'],
      index: true
    },
    amount: {
      type: Number,
      required: true,
      min: 1
    },
    status: {
      type: String,
      enum: ['pending', 'active', 'releasing'],
      default: 'pending',
      index: true
    },
    expiresAt: {
      type: Date,
      required: true,
      index: { expireAfterSeconds: 60 }
    }
  },
  {
    timestamps: true
  }
);

cumulativeReservationSchema.index({ userId: 1, resourceKey: 1, expiresAt: 1 });

const CumulativeReservation =
  mongoose.models.CumulativeReservation ||
  mongoose.model('CumulativeReservation', cumulativeReservationSchema);

export default CumulativeReservation;
