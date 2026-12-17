import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  Footer,
  Header,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  Packer,
  PageNumber,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType
} from 'docx';
import MediaAsset from '../../models/MediaAsset.js';
import { computeArticleWordCount } from './articleQualityService.js';
import {
  generateArticlePdfBuffer,
  loadArticleImageBuffer,
  parseInlineRuns,
  parseProseBlocks,
  stripInlineMarkdown
} from './articlePdfService.js';

export const ARTICLE_EXPORT_FORMATS = Object.freeze({
  HTML: 'html',
  MARKDOWN: 'markdown',
  DOCX: 'docx',
  PDF: 'pdf'
});

const MAX_DOCX_IMAGE_WIDTH_PX = 560;
const MAX_DOCX_IMAGE_HEIGHT_PX = 380;

function createExportError(message, code, status = 400) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  return err;
}

export function normalizeExportFormat(rawFormat) {
  const clean = String(rawFormat || '').trim().toLowerCase();
  if (clean === 'html' || clean === 'htm') return ARTICLE_EXPORT_FORMATS.HTML;
  if (clean === 'markdown' || clean === 'md') return ARTICLE_EXPORT_FORMATS.MARKDOWN;
  if (clean === 'docx' || clean === 'doc') return ARTICLE_EXPORT_FORMATS.DOCX;
  if (clean === 'pdf') return ARTICLE_EXPORT_FORMATS.PDF;
  throw createExportError(
    `Unsupported export format "${rawFormat || ''}". Supported formats: html, markdown, docx, pdf.`,
    'INVALID_EXPORT_FORMAT',
    400
  );
}

export function buildExportSlugFilename(article, ext) {
  const base =
    String(article?.slug || article?.metadata?.slug || article?.title || 'article')
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 80) || 'article';
  return `${base}.${ext}`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizePublicUrl(rawUrl) {
  const clean = String(rawUrl || '').replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (!clean) return '';
  if (clean.startsWith('/')) {
    return !clean.startsWith('//') && !clean.includes('\\') ? clean : '';
  }
  try {
    const parsed = new URL(clean);
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password) {
      return parsed.toString();
    }
  } catch {
    return '';
  }
  return '';
}

function getOrderedSections(article) {
  return [...(article?.sections || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

/**
 * Resolves accessible public R2 / storage image URLs for every attached image
 * without exposing storage keys, bucket credentials, or consuming AI credits.
 */
async function resolveAccessibleImageUrls({ article, userId }) {
  const assetIds = [];
  if (article?.featuredImage?.mediaAssetId) {
    assetIds.push(article.featuredImage.mediaAssetId);
  }
  const orderedSections = getOrderedSections(article);
  for (const sec of orderedSections) {
    if (sec.mediaAssetId) assetIds.push(sec.mediaAssetId);
  }

  const assetUrlMap = new Map();
  if (assetIds.length > 0 && userId) {
    const assets = await MediaAsset.find({ _id: { $in: assetIds }, userId })
      .select('_id publicUrl')
      .lean();
    for (const a of assets) {
      if (a.publicUrl) {
        assetUrlMap.set(String(a._id), sanitizePublicUrl(a.publicUrl));
      }
    }
  }

  const pickUrl = (mediaAssetId, directUrl) => {
    const fromDirect = sanitizePublicUrl(directUrl);
    if (fromDirect) return fromDirect;
    if (mediaAssetId) {
      return assetUrlMap.get(String(mediaAssetId)) || '';
    }
    return '';
  };

  const sectionImageUrls = new Map();
  orderedSections.forEach((sec, idx) => {
    const url = pickUrl(sec.mediaAssetId, sec.imageUrl);
    if (url) {
      sectionImageUrls.set(`section-${sec._id || idx}`, url);
    }
  });

  return {
    featuredImageUrl: pickUrl(
      article?.featuredImage?.mediaAssetId,
      article?.featuredImage?.imageUrl
    ),
    sectionImageUrls
  };
}

function formatReadableDate(dateValue) {
  if (!dateValue) return '';
  const d = new Date(dateValue);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });
}

function renderInlineHtmlRuns(rawText) {
  return parseInlineRuns(rawText)
    .map((run) => {
      if (run.type === 'bold') return `<strong>${escapeHtml(run.text)}</strong>`;
      if (run.type === 'italic') return `<em>${escapeHtml(run.text)}</em>`;
      if (run.type === 'code') return `<code>${escapeHtml(run.text)}</code>`;
      if (run.type === 'link') {
        return `<a href="${escapeHtml(run.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(run.text)}</a>`;
      }
      return escapeHtml(run.text);
    })
    .join('');
}

function renderProseBlocksToHtml(text) {
  const blocks = parseProseBlocks(text);
  if (blocks.length === 0) return '';

  return blocks
    .map((block) => {
      if (block.type === 'heading') {
        const tag = block.level <= 2 ? 'h3' : 'h4';
        return `<${tag}>${renderInlineHtmlRuns(block.rawText || block.text)}</${tag}>`;
      }
      if (block.type === 'quote') {
        return `<blockquote><p>${renderInlineHtmlRuns(block.rawText || block.text)}</p></blockquote>`;
      }
      if (block.type === 'ul') {
        const items = (block.rawItems || block.items || [])
          .map((item) => `  <li>${renderInlineHtmlRuns(item)}</li>`)
          .join('\n');
        return `<ul>\n${items}\n</ul>`;
      }
      if (block.type === 'ol') {
        const items = (block.rawItems || block.items || [])
          .map((item) => `  <li>${renderInlineHtmlRuns(item)}</li>`)
          .join('\n');
        return `<ol>\n${items}\n</ol>`;
      }
      if (block.type === 'table') {
        const ths = (block.headers || [])
          .map((h) => `      <th>${renderInlineHtmlRuns(h)}</th>`)
          .join('\n');
        const trs = (block.rows || [])
          .map(
            (row) =>
              `    <tr>\n${row.map((c) => `      <td>${renderInlineHtmlRuns(c)}</td>`).join('\n')}\n    </tr>`
          )
          .join('\n');
        return `<div class="table-wrap">\n  <table>\n    <thead><tr>\n${ths}\n    </tr></thead>\n    <tbody>\n${trs}\n    </tbody>\n  </table>\n</div>`;
      }
      return `<p>${renderInlineHtmlRuns(block.rawText || block.text)}</p>`;
    })
    .join('\n');
}

/**
 * A. Export standalone responsive HTML document preserving structure, metadata, and R2 images.
 */
export async function generateArticleHtmlExport({
  article,
  websiteDomain = '',
  websiteName = '',
  userId = null
}) {
  if (!article || !article.title) {
    throw createExportError('Valid article content is required for HTML export.', 'INVALID_ARTICLE_FOR_EXPORT', 400);
  }

  const orderedSections = getOrderedSections(article);
  const { featuredImageUrl, sectionImageUrls } = await resolveAccessibleImageUrls({
    article,
    userId
  });

  const wordCount = article.wordCount || computeArticleWordCount(article);
  const readingTimeMinutes = Math.max(1, Math.ceil(wordCount / 220));
  const seoTitle = String(article.metadata?.seoTitle || article.title || '').trim();
  const metaDescription = String(article.metadata?.metaDescription || '').trim();
  const subtitle = metaDescription || '';
  const publishedDate = formatReadableDate(article.publishedAt || article.updatedAt || article.createdAt);
  const keywordsList = [article.primaryKeyword, ...(article.secondaryKeywords || [])]
    .map((k) => String(k || '').trim())
    .filter(Boolean);

  const sectionsHtml = orderedSections
    .map((sec, idx) => {
      const secImgUrl = sectionImageUrls.get(`section-${sec._id || idx}`);
      const secImgAlt = escapeHtml(sec.imageAltText || sec.heading || `Section ${idx + 1} illustration`);
      const subsectionsHtml = (sec.subsections || [])
        .map(
          (sub) => `<div class="subsection">
  <h3>${escapeHtml(sub.title || '')}</h3>
  ${renderProseBlocksToHtml(sub.content || '')}
</div>`
        )
        .join('\n');

      return `<section class="article-section">
  <h2>${escapeHtml(sec.heading || `Section ${idx + 1}`)}</h2>
  ${
    secImgUrl
      ? `<figure class="article-figure">
    <img src="${escapeHtml(secImgUrl)}" alt="${secImgAlt}" loading="lazy" />
    ${sec.imageAltText ? `<figcaption>${escapeHtml(sec.imageAltText)}</figcaption>` : ''}
  </figure>`
      : ''
  }
  ${renderProseBlocksToHtml(sec.content || '')}
  ${subsectionsHtml}
</section>`;
    })
    .join('\n');

  const conclusionHtml = article.conclusion
    ? `<section class="article-section">
  <h2>Conclusion</h2>
  ${renderProseBlocksToHtml(article.conclusion)}
</section>`
    : '';

  const faqsHtml =
    Array.isArray(article.faqs) && article.faqs.length > 0
      ? `<section class="article-section faq-section">
  <h2>Frequently Asked Questions</h2>
  ${article.faqs
    .map(
      (faq) => `<div class="faq-item">
    <h3>${escapeHtml(faq.question || '')}</h3>
    ${renderProseBlocksToHtml(faq.answer || '')}
  </div>`
    )
    .join('\n')}
</section>`
      : '';

  const featuredFigureHtml = featuredImageUrl
    ? `<figure class="article-figure featured-figure">
  <img src="${escapeHtml(featuredImageUrl)}" alt="${escapeHtml(article.featuredImage?.altText || article.title)}" />
  ${article.featuredImage?.altText ? `<figcaption>${escapeHtml(article.featuredImage.altText)}</figcaption>` : ''}
</figure>`
    : '';

  const eyebrowParts = [
    websiteName || websiteDomain || null,
    `${wordCount.toLocaleString()} words`,
    `${readingTimeMinutes} min read`,
    publishedDate || null
  ].filter(Boolean);

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(seoTitle)}</title>
  ${metaDescription ? `<meta name="description" content="${escapeHtml(metaDescription)}" />` : ''}
  ${keywordsList.length > 0 ? `<meta name="keywords" content="${escapeHtml(keywordsList.join(', '))}" />` : ''}
  <style>
    :root {
      color-scheme: light;
      --bg: #f8fafc;
      --card: #ffffff;
      --text: #0f172a;
      --muted: #475569;
      --subtle: #64748b;
      --border: #e2e8f0;
      --accent: #059669;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: clamp(16px, 4vw, 48px) 16px;
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      line-height: 1.75;
      -webkit-font-smoothing: antialiased;
    }
    .article-shell {
      max-width: 800px;
      margin: 0 auto;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: clamp(24px, 5vw, 56px);
      box-shadow: 0 10px 30px rgba(15, 23, 42, 0.05);
    }
    .eyebrow {
      font-size: 0.8125rem;
      font-weight: 600;
      color: var(--accent);
      margin-bottom: 12px;
      letter-spacing: 0.01em;
    }
    h1 {
      margin: 0 0 14px;
      font-size: clamp(1.75rem, 3.8vw, 2.5rem);
      line-height: 1.2;
      letter-spacing: -0.025em;
      color: var(--text);
    }
    .subtitle {
      margin: 0 0 24px;
      font-size: 1.125rem;
      line-height: 1.6;
      color: var(--muted);
    }
    .article-figure {
      margin: 24px 0 28px;
    }
    .article-figure img {
      display: block;
      width: 100%;
      max-width: 100%;
      height: auto;
      object-fit: contain;
      border-radius: 12px;
      border: 1px solid var(--border);
      background: #f8fafc;
    }
    .article-figure figcaption {
      margin-top: 8px;
      font-size: 0.85rem;
      color: var(--subtle);
      text-align: center;
    }
    .article-section {
      margin-top: 32px;
    }
    h2 {
      margin: 0 0 14px;
      font-size: 1.5rem;
      line-height: 1.3;
      letter-spacing: -0.015em;
      color: var(--text);
    }
    h3 {
      margin: 22px 0 10px;
      font-size: 1.2rem;
      line-height: 1.35;
      color: var(--text);
    }
    h4 {
      margin: 18px 0 8px;
      font-size: 1.05rem;
      color: var(--text);
    }
    p {
      margin: 0 0 1.15em;
      color: #1e293b;
      font-size: 1.0625rem;
    }
    ul, ol {
      margin: 0 0 1.2em;
      padding-left: 1.5em;
      color: #1e293b;
    }
    li {
      margin-bottom: 0.45em;
      font-size: 1.03rem;
    }
    blockquote {
      margin: 1.4em 0;
      padding: 0.85em 1.2em;
      border-left: 4px solid var(--accent);
      background: #f8fafc;
      border-radius: 0 8px 8px 0;
      color: var(--muted);
    }
    blockquote p { margin: 0; color: inherit; }
    code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 0.88em;
      background: #f1f5f9;
      padding: 2px 6px;
      border-radius: 5px;
    }
    a {
      color: var(--accent);
      text-decoration: underline;
      text-underline-offset: 2px;
    }
    .table-wrap {
      width: 100%;
      overflow-x: auto;
      margin: 1.4em 0;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.95rem;
    }
    th, td {
      border: 1px solid var(--border);
      padding: 10px 12px;
      text-align: left;
      vertical-align: top;
    }
    th {
      background: #ecfdf5;
      color: var(--text);
      font-weight: 600;
    }
    .faq-item {
      padding: 16px 0;
      border-top: 1px solid var(--border);
    }
    .faq-item:first-of-type { border-top: none; }
    .article-footer {
      margin-top: 40px;
      padding-top: 18px;
      border-top: 1px solid var(--border);
      font-size: 0.8125rem;
      color: var(--subtle);
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 10px;
    }
    @media print {
      body { background: #ffffff; padding: 0; }
      .article-shell { border: none; box-shadow: none; padding: 0; max-width: 100%; }
    }
  </style>
</head>
<body>
  <main class="article-shell">
    <header>
      <div class="eyebrow">${escapeHtml(eyebrowParts.join(' · '))}</div>
      <h1>${escapeHtml(article.title)}</h1>
      ${subtitle ? `<p class="subtitle">${escapeHtml(subtitle)}</p>` : ''}
    </header>
    ${featuredFigureHtml}
    ${article.introduction ? `<div class="article-intro">${renderProseBlocksToHtml(article.introduction)}</div>` : ''}
    ${sectionsHtml}
    ${conclusionHtml}
    ${faqsHtml}
    <footer class="article-footer">
      ${article.primaryKeyword ? `<span>Primary keyword: ${escapeHtml(article.primaryKeyword)}</span>` : '<span>Exported Editorial Document</span>'}
      ${article.slug ? `<span>Slug: ${escapeHtml(article.slug)}</span>` : ''}
    </footer>
  </main>
</body>
</html>`;
}

function escapeYamlScalar(value) {
  const str = String(value ?? '').replace(/\r?\n/g, ' ').trim();
  return `"${str.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * B. Export clean, editable Markdown (.md) preserving structure, tables, links, metadata, and images.
 */
export async function generateArticleMarkdownExport({
  article,
  userId = null
}) {
  if (!article || !article.title) {
    throw createExportError('Valid article content is required for Markdown export.', 'INVALID_ARTICLE_FOR_EXPORT', 400);
  }

  const orderedSections = getOrderedSections(article);
  const { featuredImageUrl, sectionImageUrls } = await resolveAccessibleImageUrls({
    article,
    userId
  });

  const metaLines = [`title: ${escapeYamlScalar(article.title)}`];
  if (article.metadata?.seoTitle) {
    metaLines.push(`seo_title: ${escapeYamlScalar(article.metadata.seoTitle)}`);
  }
  if (article.metadata?.metaDescription) {
    metaLines.push(`meta_description: ${escapeYamlScalar(article.metadata.metaDescription)}`);
  }
  if (article.slug || article.metadata?.slug) {
    metaLines.push(`slug: ${escapeYamlScalar(article.slug || article.metadata.slug)}`);
  }
  if (article.primaryKeyword) {
    metaLines.push(`primary_keyword: ${escapeYamlScalar(article.primaryKeyword)}`);
  }
  if (Array.isArray(article.secondaryKeywords) && article.secondaryKeywords.length > 0) {
    const cleanSec = article.secondaryKeywords.map((k) => String(k || '').trim()).filter(Boolean);
    if (cleanSec.length > 0) {
      metaLines.push(`secondary_keywords: [${cleanSec.map(escapeYamlScalar).join(', ')}]`);
    }
  }
  const wordCount = article.wordCount || computeArticleWordCount(article);
  metaLines.push(`word_count: ${wordCount}`);

  const parts = [`---\n${metaLines.join('\n')}\n---`, `# ${article.title.trim()}`];

  if (article.metadata?.metaDescription && article.metadata.metaDescription.trim()) {
    parts.push(`> ${article.metadata.metaDescription.trim()}`);
  }

  if (featuredImageUrl) {
    const alt = String(article.featuredImage?.altText || article.title || 'Featured image').replace(/\]/g, '');
    parts.push(`![${alt}](${featuredImageUrl})`);
  }

  if (article.introduction && article.introduction.trim()) {
    parts.push(article.introduction.trim());
  }

  orderedSections.forEach((sec, idx) => {
    parts.push(`## ${sec.heading || `Section ${idx + 1}`}`);
    const secImgUrl = sectionImageUrls.get(`section-${sec._id || idx}`);
    if (secImgUrl) {
      const alt = String(sec.imageAltText || sec.heading || `Section ${idx + 1} image`).replace(/\]/g, '');
      parts.push(`![${alt}](${secImgUrl})`);
    }
    if (sec.content && sec.content.trim()) {
      parts.push(sec.content.trim());
    }
    if (Array.isArray(sec.subsections)) {
      for (const sub of sec.subsections) {
        if (sub.title) parts.push(`### ${sub.title.trim()}`);
        if (sub.content && sub.content.trim()) parts.push(sub.content.trim());
      }
    }
  });

  if (article.conclusion && article.conclusion.trim()) {
    parts.push('## Conclusion');
    parts.push(article.conclusion.trim());
  }

  if (Array.isArray(article.faqs) && article.faqs.length > 0) {
    parts.push('## Frequently Asked Questions');
    for (const faq of article.faqs) {
      if (faq.question) parts.push(`### ${faq.question.trim()}`);
      if (faq.answer && faq.answer.trim()) parts.push(faq.answer.trim());
    }
  }

  return `${parts.join('\n\n')}\n`;
}

/**
 * Inspects raster image binary headers (PNG/JPEG/GIF/BMP) for docx v9 type & aspect ratio.
 */
function detectRasterImageDimensions(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) return null;

  // PNG: signature 89 50 4E 47, IHDR width@16, height@20 (BE uint32)
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return {
      type: 'png',
      width: buf.readUInt32BE(16) || 800,
      height: buf.readUInt32BE(20) || 600
    };
  }

  // GIF: "GIF8"
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) {
    return {
      type: 'gif',
      width: buf.readUInt16LE(6) || 800,
      height: buf.readUInt16LE(8) || 600
    };
  }

  // BMP: "BM"
  if (buf[0] === 0x42 && buf[1] === 0x4d) {
    return {
      type: 'bmp',
      width: Math.abs(buf.readInt32LE(18)) || 800,
      height: Math.abs(buf.readInt32LE(22)) || 600
    };
  }

  // JPEG: FF D8 -> scan SOF markers for height/width
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buf.length) {
      if (buf[offset] !== 0xff) break;
      const marker = buf[offset + 1];
      const segLen = buf.readUInt16BE(offset + 2);
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        const height = buf.readUInt16BE(offset + 5);
        const width = buf.readUInt16BE(offset + 7);
        return { type: 'jpg', width: width || 800, height: height || 600 };
      }
      if (segLen < 2) break;
      offset += 2 + segLen;
    }
    return { type: 'jpg', width: 800, height: 600 };
  }

  return null;
}

function buildDocxInlineChildren(rawText, { color = '1E293B', size = 22 } = {}) {
  return parseInlineRuns(rawText).map((run) => {
    if (run.type === 'link') {
      return new ExternalHyperlink({
        link: run.url,
        children: [
          new TextRun({
            text: run.text,
            color: '059669',
            underline: {},
            size,
            font: 'Calibri'
          })
        ]
      });
    }
    if (run.type === 'bold') {
      return new TextRun({ text: run.text, bold: true, color, size, font: 'Calibri' });
    }
    if (run.type === 'italic') {
      return new TextRun({ text: run.text, italics: true, color, size, font: 'Calibri' });
    }
    if (run.type === 'code') {
      return new TextRun({
        text: run.text,
        font: 'Courier New',
        color: '0F172A',
        size: Math.max(18, size - 2),
        shading: { type: ShadingType.CLEAR, fill: 'F1F5F9', color: 'auto' }
      });
    }
    return new TextRun({ text: run.text, color, size, font: 'Calibri' });
  });
}

function buildDocxImageParagraphs(buffer, caption = '') {
  const info = detectRasterImageDimensions(buffer);
  if (!info) return [];

  const scale = Math.min(
    MAX_DOCX_IMAGE_WIDTH_PX / info.width,
    MAX_DOCX_IMAGE_HEIGHT_PX / info.height,
    1
  );
  const width = Math.max(40, Math.round(info.width * scale));
  const height = Math.max(40, Math.round(info.height * scale));

  const paragraphs = [
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 160, after: caption ? 80 : 200 },
      children: [
        new ImageRun({
          type: info.type,
          data: buffer,
          transformation: { width, height },
          altText: caption
            ? { title: caption, description: caption, name: 'article-image' }
            : undefined
        })
      ]
    })
  ];

  if (caption && caption.trim()) {
    paragraphs.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 200 },
        children: [
          new TextRun({
            text: caption.trim(),
            italics: true,
            size: 18,
            color: '64748B',
            font: 'Calibri'
          })
        ]
      })
    );
  }

  return paragraphs;
}

function buildDocxBlocks(text) {
  const blocks = parseProseBlocks(text);
  const elements = [];

  for (const block of blocks) {
    if (block.type === 'heading') {
      elements.push(
        new Paragraph({
          heading: block.level <= 2 ? HeadingLevel.HEADING_3 : HeadingLevel.HEADING_4,
          spacing: { before: 220, after: 100 },
          children: buildDocxInlineChildren(block.rawText || block.text, {
            color: '0F172A',
            size: block.level <= 2 ? 26 : 24
          })
        })
      );
      continue;
    }

    if (block.type === 'quote') {
      elements.push(
        new Paragraph({
          indent: { left: 360 },
          spacing: { before: 140, after: 160, line: 310 },
          border: {
            left: { color: '059669', space: 12, size: 18, style: BorderStyle.SINGLE }
          },
          shading: { type: ShadingType.CLEAR, fill: 'F8FAFC', color: 'auto' },
          children: buildDocxInlineChildren(block.rawText || block.text, {
            color: '334155',
            size: 21
          })
        })
      );
      continue;
    }

    if (block.type === 'ul' || block.type === 'ol') {
      const items = block.rawItems || block.items || [];
      items.forEach((itemText) => {
        elements.push(
          new Paragraph(
            block.type === 'ol'
              ? {
                  numbering: { reference: 'linkora-ordered-list', level: 0 },
                  spacing: { after: 80, line: 300 },
                  children: buildDocxInlineChildren(itemText)
                }
              : {
                  bullet: { level: 0 },
                  spacing: { after: 80, line: 300 },
                  children: buildDocxInlineChildren(itemText)
                }
          )
        );
      });
      continue;
    }

    if (block.type === 'table' && block.headers?.length > 0) {
      const colWidthPct = Math.max(10, Math.floor(100 / block.headers.length));
      const headerRow = new TableRow({
        tableHeader: true,
        children: block.headers.map(
          (h) =>
            new TableCell({
              width: { size: colWidthPct, type: WidthType.PERCENTAGE },
              shading: { type: ShadingType.CLEAR, fill: 'ECFDF5', color: 'auto' },
              margins: { top: 100, bottom: 100, left: 120, right: 120 },
              children: [
                new Paragraph({
                  children: [
                    new TextRun({
                      text: stripInlineMarkdown(h),
                      bold: true,
                      size: 20,
                      color: '0F172A',
                      font: 'Calibri'
                    })
                  ]
                })
              ]
            })
        )
      });

      const bodyRows = (block.rows || []).map(
        (row) =>
          new TableRow({
            children: row.map(
              (cell) =>
                new TableCell({
                  width: { size: colWidthPct, type: WidthType.PERCENTAGE },
                  margins: { top: 90, bottom: 90, left: 120, right: 120 },
                  children: [
                    new Paragraph({
                      children: buildDocxInlineChildren(cell, { size: 20, color: '1E293B' })
                    })
                  ]
                })
            )
          })
      );

      elements.push(
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows: [headerRow, ...bodyRows]
        })
      );
      elements.push(new Paragraph({ spacing: { after: 140 } }));
      continue;
    }

    elements.push(
      new Paragraph({
        spacing: { after: 160, line: 320 },
        children: buildDocxInlineChildren(block.rawText || block.text)
      })
    );
  }

  return elements;
}

/**
 * C. Generate editable Microsoft Word (.docx) document with embedded images, links, lists, and tables.
 */
export async function generateArticleDocxBuffer({
  article,
  websiteDomain = '',
  userId = null,
  customImageFetcher = null
}) {
  if (!article || !article.title) {
    throw createExportError('Valid article content is required for DOCX export.', 'INVALID_ARTICLE_FOR_EXPORT', 400);
  }

  const orderedSections = getOrderedSections(article);

  const imageJobs = [];
  if (article.featuredImage?.imageUrl || article.featuredImage?.mediaAssetId) {
    imageJobs.push(
      loadArticleImageBuffer({
        userId,
        mediaAssetId: article.featuredImage.mediaAssetId,
        imageUrl: article.featuredImage.imageUrl,
        customFetcher: customImageFetcher
      }).then((buf) => ({ key: 'featured', buf }))
    );
  }

  orderedSections.forEach((sec, idx) => {
    if (sec.imageUrl || sec.mediaAssetId) {
      const secKey = `section-${sec._id || idx}`;
      imageJobs.push(
        loadArticleImageBuffer({
          userId,
          mediaAssetId: sec.mediaAssetId,
          imageUrl: sec.imageUrl,
          customFetcher: customImageFetcher
        }).then((buf) => ({ key: secKey, buf }))
      );
    }
  });

  const resolvedImages = await Promise.all(
    imageJobs.map((p) =>
      p.catch((err) => {
        throw createExportError(
          `Failed loading stored image for DOCX export: ${err.message}`,
          'DOCX_IMAGE_LOAD_FAILED',
          502
        );
      })
    )
  );
  const imageBufferMap = new Map(resolvedImages.map((item) => [item.key, item.buf]));

  const wordCount = article.wordCount || computeArticleWordCount(article);
  const readingTimeMinutes = Math.max(1, Math.ceil(wordCount / 220));
  const subtitle =
    article.metadata?.metaDescription && article.metadata.metaDescription.trim()
      ? article.metadata.metaDescription.trim()
      : null;

  const children = [];

  // Eyebrow / metadata banner
  const eyebrow = `${String(article.articleType || 'standard').toUpperCase()} ARTICLE${websiteDomain ? `  •  ${websiteDomain}` : ''}`;
  children.push(
    new Paragraph({
      spacing: { after: 100 },
      children: [
        new TextRun({
          text: eyebrow,
          bold: true,
          size: 18,
          color: '059669',
          font: 'Calibri'
        })
      ]
    })
  );

  // Title
  children.push(
    new Paragraph({
      heading: HeadingLevel.TITLE,
      spacing: { after: subtitle ? 120 : 180 },
      children: [
        new TextRun({
          text: article.title,
          bold: true,
          size: 44,
          color: '0F172A',
          font: 'Calibri'
        })
      ]
    })
  );

  // Subtitle / Meta Description
  if (subtitle) {
    children.push(
      new Paragraph({
        spacing: { after: 140, line: 300 },
        children: [
          new TextRun({
            text: subtitle,
            size: 24,
            color: '475569',
            font: 'Calibri'
          })
        ]
      })
    );
  }

  // Stats / Keyword byline
  const byline = `${wordCount.toLocaleString()} words  •  ${readingTimeMinutes} min read${
    article.primaryKeyword ? `  •  Primary keyword: ${article.primaryKeyword}` : ''
  }`;
  children.push(
    new Paragraph({
      spacing: { after: 240 },
      border: {
        bottom: { color: 'E2E8F0', size: 6, space: 10, style: BorderStyle.SINGLE }
      },
      children: [
        new TextRun({
          text: byline,
          size: 19,
          color: '64748B',
          font: 'Calibri'
        })
      ]
    })
  );

  // Featured image
  if (imageBufferMap.has('featured')) {
    children.push(
      ...buildDocxImageParagraphs(
        imageBufferMap.get('featured'),
        article.featuredImage?.altText || ''
      )
    );
  }

  // Introduction
  if (article.introduction) {
    children.push(...buildDocxBlocks(article.introduction));
  }

  // Sections
  orderedSections.forEach((sec, idx) => {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_2,
        spacing: { before: 280, after: 120 },
        children: [
          new TextRun({
            text: sec.heading || `Section ${idx + 1}`,
            bold: true,
            size: 30,
            color: '0F172A',
            font: 'Calibri'
          })
        ]
      })
    );

    const secImgBuf = imageBufferMap.get(`section-${sec._id || idx}`);
    if (secImgBuf) {
      children.push(...buildDocxImageParagraphs(secImgBuf, sec.imageAltText || ''));
    }

    if (sec.content) {
      children.push(...buildDocxBlocks(sec.content));
    }

    if (Array.isArray(sec.subsections)) {
      for (const sub of sec.subsections) {
        if (sub.title) {
          children.push(
            new Paragraph({
              heading: HeadingLevel.HEADING_3,
              spacing: { before: 200, after: 80 },
              children: [
                new TextRun({
                  text: sub.title,
                  bold: true,
                  size: 25,
                  color: '0F172A',
                  font: 'Calibri'
                })
              ]
            })
          );
        }
        if (sub.content) {
          children.push(...buildDocxBlocks(sub.content));
        }
      }
    }
  });

  // Conclusion
  if (article.conclusion) {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_2,
        spacing: { before: 280, after: 120 },
        children: [
          new TextRun({
            text: 'Conclusion',
            bold: true,
            size: 30,
            color: '0F172A',
            font: 'Calibri'
          })
        ]
      })
    );
    children.push(...buildDocxBlocks(article.conclusion));
  }

  // FAQs
  if (Array.isArray(article.faqs) && article.faqs.length > 0) {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_2,
        spacing: { before: 280, after: 140 },
        children: [
          new TextRun({
            text: 'Frequently Asked Questions',
            bold: true,
            size: 30,
            color: '0F172A',
            font: 'Calibri'
          })
        ]
      })
    );
    for (const faq of article.faqs) {
      if (faq.question) {
        children.push(
          new Paragraph({
            heading: HeadingLevel.HEADING_3,
            spacing: { before: 160, after: 60 },
            children: [
              new TextRun({
                text: faq.question,
                bold: true,
                size: 23,
                color: '0F172A',
                font: 'Calibri'
              })
            ]
          })
        );
      }
      if (faq.answer) {
        children.push(...buildDocxBlocks(faq.answer));
      }
    }
  }

  const doc = new Document({
    title: article.metadata?.seoTitle || article.title,
    description: subtitle || article.primaryKeyword || 'LINKORA Exported Article',
    creator: 'LINKORA Content Studio',
    keywords: [article.primaryKeyword, ...(article.secondaryKeywords || [])]
      .filter(Boolean)
      .join(', '),
    numbering: {
      config: [
        {
          reference: 'linkora-ordered-list',
          levels: [
            {
              level: 0,
              format: LevelFormat.DECIMAL,
              text: '%1.',
              alignment: AlignmentType.START,
              style: {
                paragraph: {
                  indent: { left: 540, hanging: 260 }
                }
              }
            }
          ]
        }
      ]
    },
    sections: [
      {
        properties: {
          page: {
            margin: { top: 1080, right: 1080, bottom: 1080, left: 1080 }
          }
        },
        headers: {
          default: new Header({
            children: [
              new Paragraph({
                alignment: AlignmentType.RIGHT,
                children: [
                  new TextRun({
                    text: websiteDomain || 'LINKORA Content Studio',
                    size: 16,
                    color: '94A3B8',
                    font: 'Calibri'
                  })
                ]
              })
            ]
          })
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.RIGHT,
                children: [
                  new TextRun({
                    text: `${article.title.slice(0, 60)}   |   Page `,
                    size: 16,
                    color: '64748B',
                    font: 'Calibri'
                  }),
                  new TextRun({
                    children: [PageNumber.CURRENT],
                    size: 16,
                    color: '64748B',
                    font: 'Calibri'
                  })
                ]
              })
            ]
          })
        },
        children
      }
    ]
  });

  return Packer.toBuffer(doc);
}

/**
 * Unified export entry point returning binary buffer + HTTP download metadata.
 * Consumes 0 AI image credits and never modifies stored article content.
 */
export async function exportArticleDocument({
  article,
  format,
  websiteDomain = '',
  websiteName = '',
  userId = null,
  customImageFetcher = null
}) {
  const normalized = normalizeExportFormat(format);

  if (normalized === ARTICLE_EXPORT_FORMATS.HTML) {
    const html = await generateArticleHtmlExport({
      article,
      websiteDomain,
      websiteName,
      userId
    });
    return {
      format: normalized,
      buffer: Buffer.from(html, 'utf8'),
      contentType: 'text/html; charset=utf-8',
      filename: buildExportSlugFilename(article, 'html')
    };
  }

  if (normalized === ARTICLE_EXPORT_FORMATS.MARKDOWN) {
    const md = await generateArticleMarkdownExport({
      article,
      userId
    });
    return {
      format: normalized,
      buffer: Buffer.from(md, 'utf8'),
      contentType: 'text/markdown; charset=utf-8',
      filename: buildExportSlugFilename(article, 'md')
    };
  }

  if (normalized === ARTICLE_EXPORT_FORMATS.DOCX) {
    const buffer = await generateArticleDocxBuffer({
      article,
      websiteDomain,
      userId,
      customImageFetcher
    });
    return {
      format: normalized,
      buffer,
      contentType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      filename: buildExportSlugFilename(article, 'docx')
    };
  }

  const buffer = await generateArticlePdfBuffer({
    article,
    websiteDomain,
    userId,
    customImageFetcher
  });
  return {
    format: ARTICLE_EXPORT_FORMATS.PDF,
    buffer,
    contentType: 'application/pdf',
    filename: buildExportSlugFilename(article, 'pdf')
  };
}
