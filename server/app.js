import './config/loadEnv.js';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import session from 'express-session';
import MongoStore from 'connect-mongo';
import mongoose from 'mongoose';
import { getMongoClientPromise } from './config/db.js';
import passport, { configurePassport } from './config/passport.js';
import authRoutes from './routes/authRoutes.js';
import dashboardRoutes from './routes/dashboardRoutes.js';
import campaignRoutes from './routes/campaignRoutes.js';
import websiteRoutes from './routes/websiteRoutes.js';
import seoRoutes from './routes/seoRoutes.js';
import backlinkRoutes from './routes/backlinkRoutes.js';
import monitoringRoutes from './routes/monitoringRoutes.js';
import prospectRoutes from './routes/prospectRoutes.js';
import outreachRoutes from './routes/outreachRoutes.js';
import assistantRoutes from './routes/assistantRoutes.js';
import analyticsRoutes from './routes/analyticsRoutes.js';
import aiEmailRoutes from './routes/aiEmailRoutes.js';
import subscriptionRoutes from './routes/subscriptionRoutes.js';
import webhookRoutes from './routes/webhookRoutes.js';
import adminDiscountTokenRoutes from './routes/adminDiscountTokenRoutes.js';
import discountTokenRoutes from './routes/discountTokenRoutes.js';
import keywordRoutes from './routes/keywordRoutes.js';
import topicClusterRoutes from './routes/topicClusterRoutes.js';
import articleRoutes from './routes/articleRoutes.js';
import imageCreditRoutes from './routes/imageCreditRoutes.js';
import adminImageCreditRoutes from './routes/adminImageCreditRoutes.js';
import wordpressRoutes from './routes/wordpressRoutes.js';
import customApiRoutes from './routes/customApiRoutes.js';
import searchConsoleRoutes from './routes/searchConsoleRoutes.js';
import { handleImageCreditWebhook } from './controllers/imageCreditController.js';
import { ensureAuthenticated, ensureAdmin } from './middleware/authMiddleware.js';
import { createCorsOptions } from './middleware/corsConfig.js';
import { csrfProtection } from './middleware/csrfMiddleware.js';
import { resolveSessionSecret, validateProductionSecrets } from './config/secrets.js';
import { getSessionCookieOptions } from './config/cookies.js';
import { rejectNoSqlInjection } from './utils/querySanitizer.js';

if (process.env.NODE_ENV === 'production') {
  validateProductionSecrets();
}

const app = express();

// Trust reverse proxy (essential for Render, Heroku, Cloudflare, etc. to recognize HTTPS & set secure cookies)
app.set('trust proxy', 1);

// Enforce HTTP security headers across API responses with OAuth & Razorpay-compatible policies
const isProd = process.env.NODE_ENV === 'production';
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        fontSrc: ["'self'", 'https:', 'data:'],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        imgSrc: ["'self'", 'https:', 'data:'],
        objectSrc: ["'none'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", 'https:', "'unsafe-inline'"],
        ...(isProd ? { upgradeInsecureRequests: [] } : {})
      }
    },
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    frameguard: { action: 'deny' },
    hsts: isProd ? { maxAge: 31536000, includeSubDomains: true } : false,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' }
  })
);

// Enforce explicit CORS origin allowlist (never reflect untrusted origins)
app.use(cors(createCorsOptions()));

// Webhook routes MUST be mounted before express.json() to preserve raw body bytes for HMAC signature verification
app.use('/api/webhooks', webhookRoutes);
app.post(
  '/api/image-credits/webhook',
  express.raw({ type: 'application/json', limit: '2mb' }),
  handleImageCreditWebhook
);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use('/api', rejectNoSqlInjection);

// Express Session with MongoDB store
const mongoSessionStore = MongoStore.create({
  clientPromise: getMongoClientPromise(),
  collectionName: 'sessions',
  ttl: 7 * 24 * 60 * 60, // 7 days
  autoRemove: 'native'
});

app.use(
  session({
    secret: resolveSessionSecret(),
    resave: false,
    saveUninitialized: false,
    proxy: true, // Enables proxy cookie forwarding on Render/Cloudflare/Vercel
    store: mongoSessionStore,
    cookie: getSessionCookieOptions()
  })
);

// Initialize Passport & Session
configurePassport();
app.use(passport.initialize());
app.use(passport.session());

// Enforce CSRF protection across all API routes mounted after webhooks
app.use('/api', csrfProtection);

// Public Health Check
app.get('/api/health', (req, res) => {
  res.status(200).json({
    status: 'healthy',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    service: 'Linkora Backend API',
    database: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
    version: '1.0.0'
  });
});

// Authentication Routes (Public)
app.use('/api/auth', authRoutes);

// Direct root routes matching Google Cloud Console callback paths
app.get('/auth/google/callback', (req, res, next) => {
  import('./controllers/authController.js').then(m => m.handleGoogleCallback(req, res, next));
});
app.get('/auth/google', (req, res, next) => {
  import('./controllers/authController.js').then(m => m.initiateGoogleAuth(req, res, next));
});

// Protected Dashboard, Campaign, Website and SEO Provider API Routes
app.use('/api/dashboard', ensureAuthenticated, dashboardRoutes);
app.use('/api/campaigns', ensureAuthenticated, campaignRoutes);
app.use('/api/websites', ensureAuthenticated, websiteRoutes);
app.use('/api/seo', ensureAuthenticated, seoRoutes);
app.use('/api/backlinks', ensureAuthenticated, backlinkRoutes);
app.use('/api/monitoring', ensureAuthenticated, monitoringRoutes);
app.use('/api/prospects', ensureAuthenticated, prospectRoutes);
app.use('/api/outreach', outreachRoutes);
app.use('/api/gsc', searchConsoleRoutes);
app.use('/api/assistant', ensureAuthenticated, assistantRoutes);
app.use('/api/analytics', ensureAuthenticated, analyticsRoutes);
app.use('/api/reports', ensureAuthenticated, analyticsRoutes);
app.use('/api/ai-email', ensureAuthenticated, aiEmailRoutes);
app.use('/api/outreach/ai', ensureAuthenticated, aiEmailRoutes);
app.use('/api/subscription', ensureAuthenticated, subscriptionRoutes);
app.use('/api/discount-tokens', ensureAuthenticated, discountTokenRoutes);
app.use('/api/admin/discount-tokens', ensureAuthenticated, ensureAdmin, adminDiscountTokenRoutes);
app.use('/api/keywords', ensureAuthenticated, keywordRoutes);
app.use('/api/clusters', ensureAuthenticated, topicClusterRoutes);
app.use('/api/articles', ensureAuthenticated, articleRoutes);
app.use('/api/image-credits', ensureAuthenticated, imageCreditRoutes);
app.use('/api/admin/image-credits', ensureAuthenticated, ensureAdmin, adminImageCreditRoutes);
app.use('/api/integrations/wordpress', ensureAuthenticated, wordpressRoutes);
app.use('/api/integrations/custom-api', ensureAuthenticated, customApiRoutes);

// 404 Handler for undefined API routes
app.use('/api/*', (req, res) => {
  res.status(404).json({
    success: false,
    message: `API endpoint not found: ${req.method} ${req.originalUrl}`
  });
});

// Global Error Handler
app.use((err, req, res, next) => {
  if (err?.code === 'CORS_ORIGIN_FORBIDDEN') {
    return res.status(403).json({
      success: false,
      code: 'CORS_ORIGIN_FORBIDDEN',
      message: 'Origin not allowed by CORS policy'
    });
  }
  console.error('[Linkora Server Error]:', err);
  res.status(err.status || err.statusCode || 500).json({
    success: false,
    ...(err?.code && { code: err.code }),
    ...(err?.gscDetails && { details: err.gscDetails }),
    message: err.message || 'Internal Server Error',
    ...(process.env.NODE_ENV === 'development' && { stack: err.stack })
  });
});

export default app;
