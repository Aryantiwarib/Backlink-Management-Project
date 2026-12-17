const ALLOWED_HTML_TAGS = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'br',
  'hr',
  'ul',
  'ol',
  'li',
  'blockquote',
  'pre',
  'code',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'figure',
  'figcaption',
  'img',
  'a',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'div',
  'span'
]);

const VOID_TAGS = new Set(['br', 'hr', 'img']);

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizePublicUrl(rawUrl) {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  if (/^https?:\/\/.+/i.test(clean)) return clean;
  if (/^\/(?!\/)/.test(clean)) return clean;
  return '';
}

function extractAttr(attrString, attrName) {
  const re = new RegExp(
    `(?:^|\\s)${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`,
    'i'
  );
  const match = re.exec(attrString || '');
  return match ? (match[1] ?? match[2] ?? match[3] ?? '').trim() : '';
}

function sanitizeHtmlContent(rawHtml) {
  let cleaned = String(rawHtml || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\s*(script|style|iframe|object|embed|noscript|svg|form|input|button|textarea|select)\b[^>]*>[\s\S]*?<\/\s*\1\s*>/gi, '')
    .replace(/<\s*(script|style|iframe|object|embed|noscript|svg|form|input|button|textarea|select)\b[^>]*\/?>/gi, '');

  return cleaned.replace(/<\s*(\/?)\s*([a-zA-Z0-9]+)([^>]*)>/g, (_full, slash, rawTag, attrs) => {
    const tag = rawTag.toLowerCase();
    if (!ALLOWED_HTML_TAGS.has(tag)) {
      return '';
    }

    if (slash === '/') {
      return VOID_TAGS.has(tag) ? '' : `</${tag}>`;
    }

    if (tag === 'img') {
      const src = sanitizePublicUrl(extractAttr(attrs, 'src'));
      if (!src) return '';
      const alt = escapeHtml(extractAttr(attrs, 'alt'));
      const title = extractAttr(attrs, 'title');
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
      return `<img src="${escapeHtml(src)}" alt="${alt}"${titleAttr} loading="lazy" />`;
    }

    if (tag === 'a') {
      const href = sanitizePublicUrl(extractAttr(attrs, 'href'));
      if (!href) return '<span>';
      const title = extractAttr(attrs, 'title');
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
      return `<a href="${escapeHtml(href)}"${titleAttr} target="_blank" rel="noopener noreferrer">`;
    }

    if (VOID_TAGS.has(tag)) {
      return `<${tag} />`;
    }

    return `<${tag}>`;
  });
}

function formatInlineMarkdown(text) {
  let out = escapeHtml(text);
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, label, url) => {
    const safeUrl = sanitizePublicUrl(url);
    return safeUrl
      ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${label}</a>`
      : label;
  });
  return out;
}

function renderMarkdownOrTextToHtml(rawText) {
  const lines = String(rawText || '').replace(/\r\n/g, '\n').split('\n');
  const htmlParts = [];
  let inUl = false;
  let inOl = false;

  const closeLists = () => {
    if (inUl) {
      htmlParts.push('</ul>');
      inUl = false;
    }
    if (inOl) {
      htmlParts.push('</ol>');
      inOl = false;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      closeLists();
      continue;
    }

    if (line.startsWith('### ')) {
      closeLists();
      htmlParts.push(`<h3>${formatInlineMarkdown(line.slice(4))}</h3>`);
      continue;
    }
    if (line.startsWith('## ')) {
      closeLists();
      htmlParts.push(`<h2>${formatInlineMarkdown(line.slice(3))}</h2>`);
      continue;
    }
    if (line.startsWith('# ')) {
      closeLists();
      htmlParts.push(`<h2>${formatInlineMarkdown(line.slice(2))}</h2>`);
      continue;
    }
    if (line.startsWith('> ')) {
      closeLists();
      htmlParts.push(`<blockquote><p>${formatInlineMarkdown(line.slice(2))}</p></blockquote>`);
      continue;
    }
    if (/^[-*]\s+/.test(line)) {
      if (inOl) {
        htmlParts.push('</ol>');
        inOl = false;
      }
      if (!inUl) {
        htmlParts.push('<ul>');
        inUl = true;
      }
      htmlParts.push(`<li>${formatInlineMarkdown(line.replace(/^[-*]\s+/, ''))}</li>`);
      continue;
    }
    if (/^\d+\.\s+/.test(line)) {
      if (inUl) {
        htmlParts.push('</ul>');
        inUl = false;
      }
      if (!inOl) {
        htmlParts.push('<ol>');
        inOl = true;
      }
      htmlParts.push(`<li>${formatInlineMarkdown(line.replace(/^\d+\.\s+/, ''))}</li>`);
      continue;
    }

    closeLists();
    htmlParts.push(`<p>${formatInlineMarkdown(line)}</p>`);
  }

  closeLists();
  return htmlParts.join('\n');
}

export function renderArticleContent(rawContent) {
  const source = String(rawContent || '').trim();
  if (!source) return '';
  const hasHtmlTags = /<\s*(?:p|h[1-6]|ul|ol|li|blockquote|pre|figure|div|br|img|strong|em)\b/i.test(
    source
  );
  return hasHtmlTags ? sanitizeHtmlContent(source) : renderMarkdownOrTextToHtml(source);
}

function formatReadableDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });
}

const BASE_STYLES = `
  :root {
    color-scheme: light;
    --bg: #f4f6f8;
    --surface: #ffffff;
    --text: #0f172a;
    --muted: #475569;
    --subtle: #64748b;
    --border: #e2e8f0;
    --accent: #059669;
    --code-bg: #f1f5f9;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    line-height: 1.7;
    -webkit-font-smoothing: antialiased;
  }
  .site-header {
    background: var(--surface);
    border-bottom: 1px solid var(--border);
    padding: 14px 20px;
  }
  .site-header-inner {
    max-width: 780px;
    margin: 0 auto;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    font-size: 0.875rem;
    color: var(--muted);
  }
  .brand {
    font-weight: 700;
    color: var(--text);
    letter-spacing: -0.01em;
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }
  .brand-dot {
    width: 9px;
    height: 9px;
    border-radius: 999px;
    background: var(--accent);
    display: inline-block;
  }
  .page-wrap {
    padding: 32px 16px 64px;
  }
  .article-card {
    max-width: 780px;
    margin: 0 auto;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 16px;
    padding: clamp(24px, 5vw, 52px);
    box-shadow: 0 10px 30px rgba(15, 23, 42, 0.05);
  }
  .article-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    font-size: 0.8125rem;
    color: var(--subtle);
    margin-bottom: 14px;
  }
  .status-pill {
    background: #ecfdf5;
    color: #047857;
    border: 1px solid #a7f3d0;
    padding: 2px 10px;
    border-radius: 999px;
    font-weight: 600;
    font-size: 0.75rem;
  }
  h1.article-title {
    margin: 0 0 16px;
    font-size: clamp(1.75rem, 3.6vw, 2.5rem);
    line-height: 1.2;
    letter-spacing: -0.025em;
    color: var(--text);
  }
  .article-summary {
    margin: 0 0 28px;
    font-size: 1.125rem;
    line-height: 1.6;
    color: var(--muted);
  }
  .featured-figure {
    margin: 0 0 32px;
  }
  .featured-figure img {
    display: block;
    width: 100%;
    height: auto;
    border-radius: 12px;
    border: 1px solid var(--border);
    background: #f8fafc;
  }
  .article-body {
    font-size: 1.0625rem;
    line-height: 1.78;
    color: #1e293b;
  }
  .article-body > :first-child { margin-top: 0; }
  .article-body h2 {
    margin: 2em 0 0.7em;
    font-size: 1.5rem;
    line-height: 1.3;
    letter-spacing: -0.015em;
    color: var(--text);
  }
  .article-body h3 {
    margin: 1.6em 0 0.55em;
    font-size: 1.22rem;
    line-height: 1.35;
    color: var(--text);
  }
  .article-body p {
    margin: 0 0 1.2em;
  }
  .article-body ul, .article-body ol {
    margin: 0 0 1.3em;
    padding-left: 1.5em;
  }
  .article-body li {
    margin-bottom: 0.45em;
  }
  .article-body blockquote {
    margin: 1.5em 0;
    padding: 0.85em 1.2em;
    border-left: 4px solid var(--accent);
    background: #f8fafc;
    color: var(--muted);
    border-radius: 0 8px 8px 0;
  }
  .article-body code {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 0.88em;
    background: var(--code-bg);
    padding: 2px 6px;
    border-radius: 5px;
  }
  .article-body pre {
    overflow-x: auto;
    background: #0f172a;
    color: #e2e8f0;
    padding: 16px;
    border-radius: 10px;
    font-size: 0.875rem;
    line-height: 1.6;
  }
  .article-body pre code {
    background: transparent;
    padding: 0;
    color: inherit;
  }
  .article-body img {
    display: block;
    max-width: 100%;
    height: auto;
    border-radius: 10px;
    margin: 1.5em auto;
  }
  .article-body figure {
    margin: 1.75em 0;
  }
  .article-body figcaption {
    font-size: 0.85rem;
    color: var(--subtle);
    text-align: center;
    margin-top: 8px;
  }
  .article-body a {
    color: var(--accent);
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  .article-footer {
    margin-top: 40px;
    padding-top: 20px;
    border-top: 1px solid var(--border);
    font-size: 0.8125rem;
    color: var(--subtle);
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 10px;
  }
`;

export function renderArticleHtml(article) {
  const pageTitle = escapeHtml(article.seoTitle || article.title || 'Published Article');
  const headingTitle = escapeHtml(article.title || 'Untitled Article');
  const seoDescription = String(article.metaDescription || article.excerpt || '').trim();
  const leadSummary = String(article.excerpt || article.metaDescription || '').trim();
  const safeFeaturedUrl = sanitizePublicUrl(article.featuredImageUrl);
  const bodyHtml = renderArticleContent(article.content);
  const publishedDate = formatReadableDate(article.publishedAt || article.createdAt);
  const updatedDate = formatReadableDate(article.updatedAt);

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${pageTitle}</title>
  ${seoDescription ? `<meta name="description" content="${escapeHtml(seoDescription)}" />` : ''}
  <style>${BASE_STYLES}</style>
</head>
<body>
  <header class="site-header">
    <div class="site-header-inner">
      <span class="brand"><span class="brand-dot" aria-hidden="true"></span>Editorial Blog</span>
      <span>Published Article</span>
    </div>
  </header>
  <main class="page-wrap">
    <article class="article-card">
      <div class="article-meta">
        <span class="status-pill">Published</span>
        ${publishedDate ? `<time datetime="${escapeHtml(article.publishedAt || article.createdAt)}">${escapeHtml(publishedDate)}</time>` : ''}
        ${article.focusKeyword ? `<span>&middot; Topic: ${escapeHtml(article.focusKeyword)}</span>` : ''}
      </div>
      <h1 class="article-title">${headingTitle}</h1>
      ${leadSummary ? `<p class="article-summary">${escapeHtml(leadSummary)}</p>` : ''}
      ${
        safeFeaturedUrl
          ? `<figure class="featured-figure"><img src="${escapeHtml(safeFeaturedUrl)}" alt="${headingTitle}" /></figure>`
          : ''
      }
      <div class="article-body">
        ${bodyHtml}
      </div>
      <footer class="article-footer">
        <span>Slug: /blog/${escapeHtml(article.slug)}</span>
        ${updatedDate ? `<span>Last updated ${escapeHtml(updatedDate)}</span>` : ''}
      </footer>
    </article>
  </main>
</body>
</html>`;
}

export function renderNotFoundHtml(slug = '') {
  const safeSlug = escapeHtml(String(slug || '').trim());
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Article Not Found</title>
  <style>${BASE_STYLES}
    .not-found-box {
      max-width: 560px;
      margin: 48px auto;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 40px 28px;
      text-align: center;
      box-shadow: 0 10px 30px rgba(15, 23, 42, 0.05);
    }
    .code-404 {
      display: inline-block;
      font-size: 0.8125rem;
      font-weight: 700;
      color: #b91c1c;
      background: #fef2f2;
      border: 1px solid #fecaca;
      padding: 3px 12px;
      border-radius: 999px;
      margin-bottom: 14px;
    }
    .not-found-box h1 {
      margin: 0 0 10px;
      font-size: 1.75rem;
    }
    .not-found-box p {
      margin: 0;
      color: var(--muted);
    }
  </style>
</head>
<body>
  <header class="site-header">
    <div class="site-header-inner">
      <span class="brand"><span class="brand-dot" aria-hidden="true"></span>Editorial Blog</span>
      <span>404 Not Found</span>
    </div>
  </header>
  <main class="page-wrap">
    <section class="not-found-box">
      <span class="code-404">404 &middot; Not Found</span>
      <h1>Article Not Found</h1>
      <p>${
        safeSlug
          ? `No published article was found at <code>/blog/${safeSlug}</code>.`
          : 'This article does not exist or is not published yet.'
      }</p>
    </section>
  </main>
</body>
</html>`;
}
