# Mock Website API (for Testing LINKORA Custom API Publishing)

Standalone Node.js + Express mock CMS backend for manually and automatically testing **LINKORA Custom API Publishing**.  
This project is completely independent of LINKORA (`client/` and `server/`) and persists articles cleanly in a local JSON file (`data/articles.json`).

---

## 1. Installation & Configuration

```bash
cd mock-website-api
npm install
cp .env.example .env
```

Edit `.env` to set your preferred port and local test credentials:

```env
PORT=4100
PUBLIC_BASE_URL=https://seventh-phases-combine-copyright.trycloudflare.com
MOCK_API_BEARER_TOKEN=your-local-bearer-token
MOCK_API_KEY=your-local-api-key
MOCK_API_KEY_HEADER=X-API-Key
REQUIRE_AUTH_ON_HEALTH=false
```

---

## 2. Startup

Start the server:

```bash
npm start
```

Or with file-watch reload:

```bash
npm run dev
```

Run the automated endpoint & persistence test suite:

```bash
npm test
```

---

## 3. Authentication

All article endpoints (`/api/articles`, `/api/articles/:id`) require one of:

- **Bearer Token**: `Authorization: Bearer <MOCK_API_BEARER_TOKEN>`
- **API Key**: `X-API-Key: <MOCK_API_KEY>` (or your configured `MOCK_API_KEY_HEADER`)

`GET /api/health` works unauthenticated for quick uptime checks by default (`REQUIRE_AUTH_ON_HEALTH=false`), **or** validates credentials if an auth header is included (useful when testing credentials via LINKORA's **Test Connection** button).

Credentials and auth headers are never logged to stdout.

---

## 4. Endpoints & Examples

### Health Check — `GET /api/health`

```bash
curl -s http://localhost:4100/api/health
```

With auth validation:

```bash
curl -s -H "Authorization: Bearer your-local-bearer-token" http://localhost:4100/api/health
```

### List Articles — `GET /api/articles`

Supports optional query filters `?status=draft|published` and `?slug=<slug>`.

```bash
curl -s -H "X-API-Key: your-local-api-key" http://localhost:4100/api/articles
```

### Get Single Article — `GET /api/articles/:id`

```bash
curl -s -H "Authorization: Bearer your-local-bearer-token" http://localhost:4100/api/articles/art_1234abcd
```

### Create Article — `POST /api/articles`

Supports both LINKORA's default fields (`title`, `content`, `slug`, `excerpt`, `seoTitle`, `metaDescription`, `focusKeyword`, `featuredImageUrl`, `status`) and nested custom mappings (`post_title`, `body.html`, `seo.metaTitle`, `seo.metaDescription`, `heroImageUrl`, `publicationState`).

Supports duplicate-request protection via `Idempotency-Key` header (or `idempotencyKey` body field).

```bash
curl -s -X POST http://localhost:4100/api/articles \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer your-local-bearer-token" \
  -H "Idempotency-Key: test-create-001" \
  -d '{
    "title": "Technical SEO Architecture Guide",
    "content": "<h2>Introduction</h2><p>Clean structured CMS article body.</p>",
    "slug": "technical-seo-architecture-guide",
    "excerpt": "How to structure scalable SEO content pipelines.",
    "seoTitle": "Technical SEO Architecture Guide (2026)",
    "metaDescription": "Best practices for technical SEO publishing.",
    "featuredImageUrl": "https://cdn.example.com/seo-guide.png",
    "status": "published"
  }'
```

Example response (`201 Created`):

```json
{
  "success": true,
  "deduplicated": false,
  "id": "art_a1b2c3d4e5f6",
  "status": "published",
  "url": "https://mock-cms.example.com/blog/technical-seo-architecture-guide",
  "article": {
    "id": "art_a1b2c3d4e5f6",
    "title": "Technical SEO Architecture Guide",
    "slug": "technical-seo-architecture-guide",
    "status": "published",
    "url": "https://mock-cms.example.com/blog/technical-seo-architecture-guide"
  }
}
```

### Full Update — `PUT /api/articles/:id`

```bash
curl -s -X PUT http://localhost:4100/api/articles/art_a1b2c3d4e5f6 \
  -H "Content-Type: application/json" \
  -H "X-API-Key: your-local-api-key" \
  -d '{
    "title": "Technical SEO Architecture Guide (Updated)",
    "content": "<p>Updated article body.</p>",
    "status": "published"
  }'
```

### Partial Update — `PATCH /api/articles/:id`

```bash
curl -s -X PATCH http://localhost:4100/api/articles/art_a1b2c3d4e5f6 \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer your-local-bearer-token" \
  -d '{
    "status": "draft",
    "seoTitle": "Updated Draft SEO Title"
  }'
```

### Public Article Page — `GET /blog/:slug`

Serves a responsive HTML blog page for any `published` article matching `:slug`, or a `404` HTML page if the article does not exist or is still a `draft`.

```bash
open http://localhost:4100/blog/technical-seo-architecture-guide
```

---

## 5. Testing End-to-End Against LINKORA

Because LINKORA's Custom API integration enforces **HTTPS** and blocks private/loopback URLs (`localhost`, `127.0.0.1`) for SSRF protection, expose your running mock server over an HTTPS tunnel during live browser testing with LINKORA:

```bash
# Example with Cloudflare Quick Tunnel (or ngrok: ngrok http 4100)
cloudflared tunnel --url http://localhost:4100
```

Then set `PUBLIC_BASE_URL` in `.env` to your tunnel origin (currently configured to `https://seventh-phases-combine-copyright.trycloudflare.com`), restart `mock-website-api`, and in LINKORA -> **Custom APIs** -> **Add Custom API** enter:

- **Create Endpoint URL**: `https://<your-tunnel-domain>/api/articles`
- **Update Endpoint Template**: `https://<your-tunnel-domain>/api/articles/{id}`
- **Test Endpoint URL**: `https://<your-tunnel-domain>/api/health` (or `/api/articles`)
- **Auth Type**: `Bearer Token` (`Authorization`) or `API Key` (`X-API-Key`) matching your `.env`
- **Response Mappings**: default `id` and `url` work automatically.
