import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';

const INITIAL_STORE = () => ({
  articles: [],
  idempotency: {}
});

export class ArticleStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.writeQueue = Promise.resolve();
  }

  async ensureInitialized() {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    try {
      await fs.access(this.filePath);
    } catch {
      await this.#writeAtomic(INITIAL_STORE());
    }
  }

  async #readState() {
    await this.ensureInitialized();
    const raw = await fs.readFile(this.filePath, 'utf8');
    if (!raw.trim()) {
      return INITIAL_STORE();
    }
    const parsed = JSON.parse(raw);
    return {
      articles: Array.isArray(parsed?.articles) ? parsed.articles : [],
      idempotency:
        parsed?.idempotency && typeof parsed.idempotency === 'object' ? parsed.idempotency : {}
    };
  }

  async #writeAtomic(state) {
    const dir = path.dirname(this.filePath);
    await fs.mkdir(dir, { recursive: true });
    const tmpFile = path.join(dir, `${path.basename(this.filePath)}.${process.pid}.${Date.now()}.tmp`);
    await fs.writeFile(tmpFile, JSON.stringify(state, null, 2), 'utf8');
    await fs.rename(tmpFile, this.filePath);
  }

  #enqueue(fn) {
    const next = this.writeQueue.then(fn, fn);
    this.writeQueue = next.catch(() => {});
    return next;
  }

  async listArticles({ status = null, slug = null } = {}) {
    await this.writeQueue;
    const state = await this.#readState();
    let results = [...state.articles];

    if (status) {
      results = results.filter((a) => a.status === status);
    }
    if (slug) {
      results = results.filter((a) => a.slug === slug);
    }

    results.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
    return results;
  }

  async getArticleById(id) {
    await this.writeQueue;
    const state = await this.#readState();
    return state.articles.find((a) => a.id === id) || null;
  }

  async getPublishedArticleBySlug(slug) {
    const cleanSlug = String(slug || '').trim().toLowerCase();
    if (!cleanSlug) return null;
    await this.writeQueue;
    const state = await this.#readState();
    const matches = state.articles.filter(
      (a) => a.status === 'published' && String(a.slug || '').toLowerCase() === cleanSlug
    );
    if (matches.length === 0) return null;
    matches.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
    return matches[0];
  }

  async createArticle({ buildArticle, idempotencyKey = null, payloadHash = null }) {
    return this.#enqueue(async () => {
      const state = await this.#readState();

      if (idempotencyKey && state.idempotency[idempotencyKey]) {
        const record = state.idempotency[idempotencyKey];
        if (record.payloadHash && payloadHash && record.payloadHash !== payloadHash) {
          const err = new Error('Idempotency key was already used with a different request payload.');
          err.status = 409;
          err.code = 'IDEMPOTENCY_CONFLICT';
          throw err;
        }
        const existingArticle = state.articles.find((a) => a.id === record.articleId) || null;
        return {
          deduplicated: true,
          article: existingArticle || record.snapshot
        };
      }

      const id = `art_${crypto.randomBytes(6).toString('hex')}`;
      const now = new Date().toISOString();
      const article = buildArticle(id, now);

      state.articles.push(article);

      if (idempotencyKey) {
        state.idempotency[idempotencyKey] = {
          articleId: article.id,
          payloadHash,
          createdAt: now,
          snapshot: article
        };
      }

      await this.#writeAtomic(state);
      return {
        deduplicated: false,
        article
      };
    });
  }

  async updateArticle(id, applyUpdate) {
    return this.#enqueue(async () => {
      const state = await this.#readState();
      const idx = state.articles.findIndex((a) => a.id === id);
      if (idx === -1) {
        return null;
      }

      const existing = state.articles[idx];
      const now = new Date().toISOString();
      const updated = applyUpdate(existing, now);
      state.articles[idx] = updated;

      await this.#writeAtomic(state);
      return updated;
    });
  }
}
