import express from 'express';
import cors from 'cors';
import { safeLogger } from './middleware/safeLogger.js';
import { createAuthMiddleware, createHealthAuthMiddleware } from './middleware/auth.js';
import { ArticleStore } from './storage/articleStore.js';
import {
  extractArticleFields,
  validateCreateFields,
  buildArticleRecord,
  applyArticleUpdate,
  normalizeStatus,
  hashRequestPayload
} from './utils/articleMapper.js';
import { renderArticleHtml, renderNotFoundHtml } from './utils/articleHtmlRenderer.js';

export function createMockWebsiteApp(config) {
  const app = express();
  const store = new ArticleStore(config.dataFile);
  const requireAuth = createAuthMiddleware(config);
  const optionalHealthAuth = createHealthAuthMiddleware(config);

  app.disable('x-powered-by');
  app.use(cors());
  app.use(express.json({ limit: '5mb' }));
  app.use(safeLogger);

  app.get('/api/health', optionalHealthAuth, (req, res) => {
    res.status(200).json({
      success: true,
      status: 'ok',
      service: 'mock-website-api',
      authConfigured: Boolean(config.bearerToken || config.apiKey),
      timestamp: new Date().toISOString()
    });
  });

  app.get('/api/articles', requireAuth, async (req, res, next) => {
    try {
      const status = req.query.status ? normalizeStatus(req.query.status) : null;
      const slug = req.query.slug ? String(req.query.slug).trim().toLowerCase() : null;
      const articles = await store.listArticles({ status, slug });

      return res.status(200).json({
        success: true,
        count: articles.length,
        articles
      });
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/articles/:id', requireAuth, async (req, res, next) => {
    try {
      const article = await store.getArticleById(req.params.id);
      if (!article) {
        return res.status(404).json({
          success: false,
          code: 'ARTICLE_NOT_FOUND',
          message: `Article "${req.params.id}" was not found.`
        });
      }

      return res.status(200).json({
        success: true,
        id: article.id,
        status: article.status,
        url: article.url,
        article
      });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/articles', requireAuth, async (req, res, next) => {
    try {
      const extracted = extractArticleFields(req.body);
      validateCreateFields(extracted);

      const headerKey =
        req.get('idempotency-key') ||
        req.get('x-idempotency-key') ||
        (typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey.trim() : '');
      const idempotencyKey = headerKey ? headerKey.slice(0, 128) : null;

      // Compute fingerprint after stripping any ephemeral idempotency wrapper if needed
      const { idempotencyKey: _ignored, ...fingerprintBody } =
        req.body && typeof req.body === 'object' ? req.body : {};
      const payloadHash = idempotencyKey ? hashRequestPayload(fingerprintBody) : null;

      const { deduplicated, article } = await store.createArticle({
        idempotencyKey,
        payloadHash,
        buildArticle: (id, timestamp) =>
          buildArticleRecord({
            id,
            timestamp,
            extracted,
            publicBaseUrl: config.publicBaseUrl
          })
      });

      return res.status(deduplicated ? 200 : 201).json({
        success: true,
        deduplicated,
        id: article.id,
        status: article.status,
        url: article.url,
        article
      });
    } catch (err) {
      return next(err);
    }
  });

  async function handleUpdate(req, res, next, { isPut }) {
    try {
      const extracted = extractArticleFields(req.body);
      const updated = await store.updateArticle(req.params.id, (existing, timestamp) =>
        applyArticleUpdate({
          existing,
          timestamp,
          extracted,
          isPut,
          publicBaseUrl: config.publicBaseUrl
        })
      );

      if (!updated) {
        return res.status(404).json({
          success: false,
          code: 'ARTICLE_NOT_FOUND',
          message: `Article "${req.params.id}" was not found.`
        });
      }

      return res.status(200).json({
        success: true,
        id: updated.id,
        status: updated.status,
        url: updated.url,
        article: updated
      });
    } catch (err) {
      return next(err);
    }
  }

  app.put('/api/articles/:id', requireAuth, (req, res, next) =>
    handleUpdate(req, res, next, { isPut: true })
  );

  app.patch('/api/articles/:id', requireAuth, (req, res, next) =>
    handleUpdate(req, res, next, { isPut: false })
  );

  app.get('/blog/:slug', async (req, res, next) => {
    try {
      const article = await store.getPublishedArticleBySlug(req.params.slug);
      if (!article) {
        return res.status(404).type('html').send(renderNotFoundHtml(req.params.slug));
      }
      return res.status(200).type('html').send(renderArticleHtml(article));
    } catch (err) {
      return next(err);
    }
  });

  app.use((req, res) => {
    res.status(404).json({
      success: false,
      code: 'ENDPOINT_NOT_FOUND',
      message: `Route ${req.method} ${req.originalUrl} does not exist on Mock Website API.`
    });
  });

  app.use((err, _req, res, _next) => {
    if (err?.type === 'entity.parse.failed' || err instanceof SyntaxError) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_JSON',
        message: 'Malformed JSON request body.'
      });
    }

    const status = err?.status && Number.isInteger(err.status) ? err.status : 500;
    const code = err?.code || (status >= 500 ? 'INTERNAL_SERVER_ERROR' : 'REQUEST_ERROR');
    const message =
      status >= 500 ? 'Unexpected internal error while processing request.' : err.message;

    if (status >= 500) {
      console.error(`[mock-website-api] Internal error (${code}):`, err.message);
    }

    return res.status(status).json({
      success: false,
      code,
      message,
      ...(err?.details ? { details: err.details } : {})
    });
  });

  return { app, store };
}
