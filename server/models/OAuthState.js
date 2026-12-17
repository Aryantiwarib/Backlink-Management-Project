import mongoose from 'mongoose';

export const OAUTH_TOKEN_KINDS = [
  'gmail_state',
  'gsc_state',
  'google_login_state',
  'google_exchange_code'
];

const oauthStateSchema = new mongoose.Schema(
  {
    kind: {
      type: String,
      enum: OAUTH_TOKEN_KINDS,
      required: true,
      index: true
    },
    tokenHash: {
      type: String,
      required: true,
      unique: true,
      index: true
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true
    },
    sessionBindingHash: {
      type: String,
      default: null
    },
    returnTo: {
      type: String,
      default: '/outreach'
    },
    expiresAt: {
      type: Date,
      required: true
    },
    usedAt: {
      type: Date,
      default: null
    }
  },
  { timestamps: true }
);

// Automatically purge expired state and exchange records from MongoDB
oauthStateSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const OAuthState = mongoose.model('OAuthState', oauthStateSchema);

export default OAuthState;
