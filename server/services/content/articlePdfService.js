import PDFDocument from 'pdfkit';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import MediaAsset from '../../models/MediaAsset.js';
import { getS3Client } from '../mediaStorageService.js';
import { computeArticleWordCount } from './articleQualityService.js';

const PAGE_MARGIN = 54;
const CONTENT_WIDTH = 595.28 - PAGE_MARGIN * 2; // A4 width (595.28pt) - 108pt = 487.28pt
const FOOTER_RESERVE = 46;
const PAGE_BOTTOM_Y = 841.89 - PAGE_MARGIN - FOOTER_RESERVE; // A4 height 841.89pt
const MAX_IMAGE_HEIGHT = 300;

function isPrivateHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (!h || h === 'localhost' || h === '::1' || h.endsWith('.local') || h.endsWith('.internal')) {
    return true;
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) {
    const parts = h.split('.').map(Number);
    return (
      parts[0] === 127 ||
      parts[0] === 10 ||
      parts[0] === 0 ||
      (parts[0] === 169 && parts[1] === 254) ||
      (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
      (parts[0] === 192 && parts[1] === 168)
    );
  }
  return h.includes(':');
}

async function bodyToBuffer(body) {
  if (!body) return null;
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (typeof body.transformToByteArray === 'function') {
    const bytes = await body.transformToByteArray();
    return Buffer.from(bytes);
  }
  if (typeof body[Symbol.asyncIterator] === 'function') {
    const chunks = [];
    for await (const chunk of body) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }
  return null;
}

/**
 * Resolve image bytes directly from R2/S3 via MediaAsset (avoids browser CORS),
 * or fallback safely to validated HTTPS URL fetch.
 */
export async function loadArticleImageBuffer({ userId, mediaAssetId = null, imageUrl = null, customFetcher = null }) {
  if (customFetcher && typeof customFetcher === 'function') {
    return customFetcher({ mediaAssetId, imageUrl });
  }

  if (mediaAssetId) {
    const asset = await MediaAsset.findOne({ _id: mediaAssetId, userId }).lean();
    if (asset?.bucket && asset?.storageKey) {
      const s3 = getS3Client();
      const obj = await s3.send(
        new GetObjectCommand({
          Bucket: asset.bucket,
          Key: asset.storageKey
        })
      );
      const buf = await bodyToBuffer(obj?.Body);
      if (buf && buf.length > 0) {
        return buf;
      }
    }
  }

  if (typeof imageUrl === 'string' && /^https?:\/\/.+/i.test(imageUrl.trim())) {
    const parsed = new URL(imageUrl.trim());
    if (isPrivateHost(parsed.hostname)) {
      throw new Error('Blocked image fetch from private or loopback host.');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch(parsed.toString(), { signal: controller.signal });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} fetching article image`);
      }
      const arr = await res.arrayBuffer();
      const buf = Buffer.from(arr);
      if (buf.length === 0) throw new Error('Fetched empty image buffer');
      return buf;
    } finally {
      clearTimeout(timer);
    }
  }

  return null;
}

function sanitizeHrefUrl(rawUrl) {
  const clean = String(rawUrl || '').trim();
  if (/^https?:\/\/.+/i.test(clean) || /^\/(?!\/)/.test(clean)) {
    return clean;
  }
  return '';
}

/**
 * Splits inline prose into structured runs supporting **bold**, *italic*, `code`,
 * and Markdown links [label](url). Used cleanly across HTML, DOCX, and PDF exporters.
 */
export function parseInlineRuns(text) {
  const source = String(text || '');
  const tokenRegex = /(\[[^\]]+\]\([^)]+\)|\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;
  const runs = [];
  let lastIndex = 0;
  let match;

  while ((match = tokenRegex.exec(source)) !== null) {
    if (match.index > lastIndex) {
      runs.push({ type: 'text', text: source.slice(lastIndex, match.index) });
    }
    const token = match[0];
    if (token.startsWith('[')) {
      const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (linkMatch) {
        const safeUrl = sanitizeHrefUrl(linkMatch[2]);
        if (safeUrl) {
          runs.push({ type: 'link', text: linkMatch[1], url: safeUrl });
        } else {
          runs.push({ type: 'text', text: linkMatch[1] });
        }
      } else {
        runs.push({ type: 'text', text: token });
      }
    } else if (token.startsWith('**') && token.endsWith('**') && token.length > 4) {
      runs.push({ type: 'bold', text: token.slice(2, -2) });
    } else if (token.startsWith('*') && token.endsWith('*') && token.length > 2) {
      runs.push({ type: 'italic', text: token.slice(1, -1) });
    } else if (token.startsWith('`') && token.endsWith('`') && token.length > 2) {
      runs.push({ type: 'code', text: token.slice(1, -1) });
    } else {
      runs.push({ type: 'text', text: token });
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < source.length) {
    runs.push({ type: 'text', text: source.slice(lastIndex) });
  }

  return runs;
}

export function stripInlineMarkdown(text) {
  return parseInlineRuns(text)
    .map((r) => r.text)
    .join('')
    .trim();
}

function splitTableCells(line) {
  const trimmed = String(line || '').trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function isTableSeparatorLine(line) {
  const trimmed = String(line || '').trim();
  if (!trimmed.includes('|')) return false;
  const cells = splitTableCells(trimmed);
  return cells.length >= 2 && cells.every((cell) => /^:?-{2,}:?$/.test(cell));
}

export function parseProseBlocks(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      blocks.push({
        type: 'heading',
        level: headingMatch[1].length,
        rawText: headingMatch[2].trim(),
        text: stripInlineMarkdown(headingMatch[2])
      });
      i += 1;
      continue;
    }

    // Markdown pipe table (header row + separator row + optional body rows)
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
      const headers = splitTableCells(trimmed);
      i += 2;
      const rows = [];
      while (i < lines.length) {
        const rowTrimmed = lines[i].trim();
        if (!rowTrimmed || !rowTrimmed.includes('|')) break;
        const cells = splitTableCells(rowTrimmed);
        while (cells.length < headers.length) cells.push('');
        rows.push(cells.slice(0, headers.length));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    if (trimmed.startsWith('>')) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      const joined = quoteLines.join(' ');
      blocks.push({
        type: 'quote',
        rawText: joined,
        text: stripInlineMarkdown(joined)
      });
      continue;
    }

    if (/^[-*•]\s+/.test(trimmed)) {
      const items = [];
      const rawItems = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        const itemRaw = lines[i].trim().replace(/^[-*•]\s+/, '').trim();
        rawItems.push(itemRaw);
        items.push(stripInlineMarkdown(itemRaw));
        i += 1;
      }
      blocks.push({ type: 'ul', items, rawItems });
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      const rawItems = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        const itemRaw = lines[i].trim().replace(/^\d+\.\s+/, '').trim();
        rawItems.push(itemRaw);
        items.push(stripInlineMarkdown(itemRaw));
        i += 1;
      }
      blocks.push({ type: 'ol', items, rawItems });
      continue;
    }

    const paraLines = [];
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (
        !cur ||
        /^(#{1,4})\s+/.test(cur) ||
        cur.startsWith('>') ||
        /^[-*•]\s+/.test(cur) ||
        /^\d+\.\s+/.test(cur) ||
        (cur.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }
    if (paraLines.length > 0) {
      const joined = paraLines.join(' ');
      blocks.push({
        type: 'paragraph',
        rawText: joined,
        text: stripInlineMarkdown(joined)
      });
    }
  }

  return blocks;
}

function ensureSpace(doc, neededHeight) {
  const usableBottom = doc.page.height - doc.page.margins.bottom;
  if (doc.y + neededHeight > usableBottom && doc.y > PAGE_MARGIN + 20) {
    doc.addPage();
  }
}

function paintWhitePageBackground(doc) {
  doc.save();
  doc.rect(0, 0, doc.page.width, doc.page.height).fill('#FFFFFF');
  doc.restore();
}

function renderTableToPdf(doc, headers, rows) {
  if (!Array.isArray(headers) || headers.length === 0) return;
  const colCount = headers.length;
  const colWidth = CONTENT_WIDTH / colCount;
  const cellPadX = 6;
  const cellPadY = 5;

  const drawRow = (cells, isHeader = false) => {
    doc.font(isHeader ? 'Helvetica-Bold' : 'Helvetica').fontSize(9.5);
    const cleaned = cells.map((c) => stripInlineMarkdown(c));
    const maxTextH = cleaned.reduce((maxH, cellText) => {
      const h = doc.heightOfString(cellText || ' ', { width: Math.max(24, colWidth - cellPadX * 2) });
      return Math.max(maxH, h);
    }, 12);
    const rowHeight = maxTextH + cellPadY * 2;
    ensureSpace(doc, rowHeight + 4);

    const rowY = doc.y;
    cleaned.forEach((cellText, colIdx) => {
      const cellX = PAGE_MARGIN + colIdx * colWidth;
      doc.save();
      if (isHeader) {
        doc.rect(cellX, rowY, colWidth, rowHeight).fillAndStroke('#ECFDF5', '#CBD5E1');
      } else {
        doc.rect(cellX, rowY, colWidth, rowHeight).fillAndStroke('#FFFFFF', '#E2E8F0');
      }
      doc.restore();

      doc
        .font(isHeader ? 'Helvetica-Bold' : 'Helvetica')
        .fontSize(9.5)
        .fillColor('#0F172A')
        .text(cellText || '', cellX + cellPadX, rowY + cellPadY, {
          width: Math.max(24, colWidth - cellPadX * 2)
        });
    });
    doc.y = rowY + rowHeight;
  };

  drawRow(headers, true);
  rows.forEach((row) => drawRow(row, false));
  doc.moveDown(0.75);
}

function renderProseBlocksToPdf(doc, text) {
  const blocks = parseProseBlocks(text);
  for (const block of blocks) {
    if (block.type === 'table') {
      renderTableToPdf(doc, block.headers, block.rows);
      continue;
    }

    if (block.type === 'heading') {
      doc.font('Helvetica-Bold').fontSize(block.level <= 2 ? 13.5 : 12);
      const h = doc.heightOfString(block.text, { width: CONTENT_WIDTH });
      ensureSpace(doc, h + 34);
      doc.fillColor('#0F172A').text(block.text, PAGE_MARGIN, doc.y, { width: CONTENT_WIDTH });
      doc.moveDown(0.35);
      continue;
    }

    if (block.type === 'quote') {
      doc.font('Helvetica-Oblique').fontSize(10.8);
      const quoteWidth = CONTENT_WIDTH - 24;
      const h = doc.heightOfString(block.text, { width: quoteWidth, lineGap: 3 });
      ensureSpace(doc, h + 16);
      const topY = doc.y;
      doc.save();
      doc.rect(PAGE_MARGIN, topY, 3, h + 12).fill('#059669');
      doc.restore();
      doc.fillColor('#334155').text(block.text, PAGE_MARGIN + 14, topY + 6, {
        width: quoteWidth,
        lineGap: 3
      });
      doc.y = Math.max(doc.y, topY + h + 12) + 8;
      continue;
    }

    if (block.type === 'ul' || block.type === 'ol') {
      block.items.forEach((item, idx) => {
        const prefix = block.type === 'ol' ? `${idx + 1}. ` : '•  ';
        doc.font('Helvetica').fontSize(11);
        const h = doc.heightOfString(`${prefix}${item}`, { width: CONTENT_WIDTH - 14, lineGap: 3.5 });
        ensureSpace(doc, h + 6);
        doc.fillColor('#1E293B').text(`${prefix}${item}`, PAGE_MARGIN + 12, doc.y, {
          width: CONTENT_WIDTH - 14,
          lineGap: 3.5
        });
        doc.moveDown(0.25);
      });
      doc.moveDown(0.35);
      continue;
    }

    doc.font('Helvetica').fontSize(11);
    const h = doc.heightOfString(block.text, { width: CONTENT_WIDTH, lineGap: 4 });
    // Avoid orphaned 1-line stub or awkward mid-short-paragraph split
    if (h < 120) {
      ensureSpace(doc, h + 8);
    } else {
      ensureSpace(doc, 44);
    }
    doc.fillColor('#1E293B').text(block.text, PAGE_MARGIN, doc.y, {
      width: CONTENT_WIDTH,
      lineGap: 4,
      align: 'left'
    });
    doc.moveDown(0.65);
  }
}

function renderUncroppedImageToPdf(doc, buffer, caption = '') {
  if (!buffer) return;
  let opened;
  try {
    opened = doc.openImage(buffer);
  } catch {
    return;
  }

  const natW = opened?.width || 1024;
  const natH = opened?.height || 1024;
  const scale = Math.min(CONTENT_WIDTH / natW, MAX_IMAGE_HEIGHT / natH, 1);
  const renderW = Math.max(40, Math.round(natW * scale));
  const renderH = Math.max(40, Math.round(natH * scale));
  const captionText = typeof caption === 'string' && caption.trim() ? caption.trim() : '';

  doc.font('Helvetica').fontSize(9);
  const captionH = captionText
    ? doc.heightOfString(captionText, { width: CONTENT_WIDTH }) + 8
    : 0;

  ensureSpace(doc, renderH + captionH + 18);

  const imgX = PAGE_MARGIN + Math.round((CONTENT_WIDTH - renderW) / 2);
  const imgY = doc.y + 4;

  doc.image(opened, imgX, imgY, { width: renderW, height: renderH });
  doc.y = imgY + renderH + 8;

  if (captionText) {
    doc
      .font('Helvetica-Oblique')
      .fontSize(9)
      .fillColor('#64748B')
      .text(captionText, PAGE_MARGIN, doc.y, {
        width: CONTENT_WIDTH,
        align: 'center'
      });
    doc.moveDown(0.7);
  } else {
    doc.moveDown(0.4);
  }
}

/**
 * Generate a clean, white-background, multi-page PDF Buffer from a saved Article.
 * Consumes 0 AI image credits and loads stored R2 images directly without browser CORS constraints.
 */
export async function generateArticlePdfBuffer({
  article,
  websiteDomain = '',
  userId,
  customImageFetcher = null
}) {
  if (!article || !article.title) {
    const err = new Error('Valid article content is required for PDF generation.');
    err.code = 'INVALID_ARTICLE_FOR_PDF';
    err.status = 400;
    throw err;
  }

  const orderedSections = [...(article.sections || [])].sort(
    (a, b) => (a.order ?? 0) - (b.order ?? 0)
  );

  // Pre-fetch all attached images before writing PDF stream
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
        const e = new Error(`Failed loading stored image for PDF export: ${err.message}`);
        e.code = 'PDF_IMAGE_LOAD_FAILED';
        e.status = 502;
        throw e;
      })
    )
  );
  const imageBufferMap = new Map(resolvedImages.map((item) => [item.key, item.buf]));

  return new Promise((resolve, reject) => {
    const bodyMargins = {
      top: PAGE_MARGIN,
      bottom: PAGE_MARGIN + FOOTER_RESERVE,
      left: PAGE_MARGIN,
      right: PAGE_MARGIN
    };

    const doc = new PDFDocument({
      size: 'A4',
      margins: bodyMargins,
      bufferPages: true,
      info: {
        Title: article.title,
        Subject: article.metadata?.metaDescription || article.primaryKeyword || 'LINKORA Article'
      }
    });

    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', (err) => reject(err));

    paintWhitePageBackground(doc);
    doc.on('pageAdded', () => {
      paintWhitePageBackground(doc);
    });

    const wordCount = article.wordCount || computeArticleWordCount(article);
    const readingTimeMinutes = Math.max(1, Math.ceil(wordCount / 220));
    const subtitle =
      article.metadata?.metaDescription && article.metadata.metaDescription.trim()
        ? article.metadata.metaDescription.trim()
        : null;

    // Header badge & metadata
    doc
      .font('Helvetica-Bold')
      .fontSize(9)
      .fillColor('#059669')
      .text(
        `${String(article.articleType || 'standard').toUpperCase()} ARTICLE${websiteDomain ? `  •  ${websiteDomain}` : ''}`,
        PAGE_MARGIN,
        PAGE_MARGIN,
        { width: CONTENT_WIDTH }
      );
    doc.moveDown(0.35);

    // Article Title
    doc
      .font('Helvetica-Bold')
      .fontSize(22)
      .fillColor('#0F172A')
      .text(article.title, PAGE_MARGIN, doc.y, {
        width: CONTENT_WIDTH,
        lineGap: 2
      });
    doc.moveDown(0.45);

    // Subtitle
    if (subtitle) {
      doc
        .font('Helvetica')
        .fontSize(12)
        .fillColor('#475569')
        .text(subtitle, PAGE_MARGIN, doc.y, {
          width: CONTENT_WIDTH,
          lineGap: 3
        });
      doc.moveDown(0.45);
    }

    // Byline / Stats row
    doc
      .font('Helvetica')
      .fontSize(9.5)
      .fillColor('#64748B')
      .text(
        `${wordCount.toLocaleString()} words  •  ${readingTimeMinutes} min read${
          article.primaryKeyword ? `  •  Primary keyword: ${article.primaryKeyword}` : ''
        }`,
        PAGE_MARGIN,
        doc.y,
        { width: CONTENT_WIDTH }
      );
    doc.moveDown(0.5);

    // Divider line
    doc
      .save()
      .moveTo(PAGE_MARGIN, doc.y)
      .lineTo(PAGE_MARGIN + CONTENT_WIDTH, doc.y)
      .strokeColor('#E2E8F0')
      .lineWidth(1)
      .stroke()
      .restore();
    doc.moveDown(0.9);

    // Featured Image
    if (imageBufferMap.has('featured')) {
      renderUncroppedImageToPdf(
        doc,
        imageBufferMap.get('featured'),
        article.featuredImage?.altText || ''
      );
    }

    // Introduction
    if (article.introduction) {
      renderProseBlocksToPdf(doc, article.introduction);
    }

    // Ordered Sections
    orderedSections.forEach((sec, idx) => {
      doc.font('Helvetica-Bold').fontSize(16);
      const headingHeight = doc.heightOfString(sec.heading || '', { width: CONTENT_WIDTH });
      ensureSpace(doc, headingHeight + 60);

      doc.moveDown(0.3);
      doc
        .font('Helvetica-Bold')
        .fontSize(16)
        .fillColor('#0F172A')
        .text(sec.heading || `Section ${idx + 1}`, PAGE_MARGIN, doc.y, {
          width: CONTENT_WIDTH,
          lineGap: 2
        });
      doc.moveDown(0.45);

      const secImgBuf = imageBufferMap.get(`section-${sec._id || idx}`);
      if (secImgBuf) {
        renderUncroppedImageToPdf(doc, secImgBuf, sec.imageAltText || '');
      }

      if (sec.content) {
        renderProseBlocksToPdf(doc, sec.content);
      }

      if (Array.isArray(sec.subsections) && sec.subsections.length > 0) {
        for (const sub of sec.subsections) {
          doc.font('Helvetica-Bold').fontSize(12.5);
          const subH = doc.heightOfString(sub.title || '', { width: CONTENT_WIDTH });
          ensureSpace(doc, subH + 38);
          doc
            .font('Helvetica-Bold')
            .fontSize(12.5)
            .fillColor('#0F172A')
            .text(sub.title || '', PAGE_MARGIN, doc.y, { width: CONTENT_WIDTH });
          doc.moveDown(0.3);
          if (sub.content) {
            renderProseBlocksToPdf(doc, sub.content);
          }
        }
      }
    });

    // Conclusion
    if (article.conclusion) {
      ensureSpace(doc, 72);
      doc.moveDown(0.4);
      doc
        .font('Helvetica-Bold')
        .fontSize(16)
        .fillColor('#0F172A')
        .text('Conclusion', PAGE_MARGIN, doc.y, { width: CONTENT_WIDTH });
      doc.moveDown(0.45);
      renderProseBlocksToPdf(doc, article.conclusion);
    }

    // FAQs
    if (Array.isArray(article.faqs) && article.faqs.length > 0) {
      ensureSpace(doc, 80);
      doc.moveDown(0.5);
      doc
        .font('Helvetica-Bold')
        .fontSize(16)
        .fillColor('#0F172A')
        .text('Frequently Asked Questions', PAGE_MARGIN, doc.y, { width: CONTENT_WIDTH });
      doc.moveDown(0.5);

      for (const faq of article.faqs) {
        doc.font('Helvetica-Bold').fontSize(11.5);
        const qH = doc.heightOfString(faq.question || '', { width: CONTENT_WIDTH });
        ensureSpace(doc, qH + 36);
        doc
          .font('Helvetica-Bold')
          .fontSize(11.5)
          .fillColor('#0F172A')
          .text(faq.question || '', PAGE_MARGIN, doc.y, { width: CONTENT_WIDTH });
        doc.moveDown(0.25);
        if (faq.answer) {
          renderProseBlocksToPdf(doc, faq.answer);
        }
      }
    }

    // Page footers ("Page X of Y") across all buffered pages.
    // Temporarily clear bottom margin on each switched page so drawing in the footer band
    // below bodyMargins.bottom never causes PDFKit to auto-append blank trailing pages.
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i += 1) {
      doc.switchToPage(i);
      const savedBottom = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;

      const pageNum = i - range.start + 1;
      const footerY = doc.page.height - PAGE_MARGIN + 8;

      doc
        .save()
        .moveTo(PAGE_MARGIN, footerY - 8)
        .lineTo(PAGE_MARGIN + CONTENT_WIDTH, footerY - 8)
        .strokeColor('#E2E8F0')
        .lineWidth(0.75)
        .stroke()
        .restore();

      doc
        .font('Helvetica')
        .fontSize(8.5)
        .fillColor('#64748B')
        .text(article.title.slice(0, 70), PAGE_MARGIN, footerY, {
          width: CONTENT_WIDTH - 90,
          align: 'left',
          lineBreak: false
        });

      doc
        .font('Helvetica')
        .fontSize(8.5)
        .fillColor('#64748B')
        .text(`Page ${pageNum} of ${range.count}`, PAGE_MARGIN + CONTENT_WIDTH - 90, footerY, {
          width: 90,
          align: 'right',
          lineBreak: false
        });

      doc.page.margins.bottom = savedBottom;
    }

    doc.end();
  });
}
