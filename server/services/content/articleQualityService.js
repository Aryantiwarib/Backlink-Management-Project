import KeywordResearch from '../../models/KeywordResearch.js';
import TopicCluster from '../../models/TopicCluster.js';
import Article from '../../models/Article.js';
import { normalizeKeyword } from '../keywords/keywordResearchService.js';

export function countWords(text) {
  if (typeof text !== 'string' || !text.trim()) return 0;
  return text.trim().split(/\s+/).filter(Boolean).length;
}

export function computeArticleWordCount(article = {}) {
  let total = countWords(article.title) + countWords(article.introduction) + countWords(article.conclusion);
  for (const sec of article.sections || []) {
    total += countWords(sec.heading) + countWords(sec.content);
    for (const sub of sec.subsections || []) {
      total += countWords(sub.title) + countWords(sub.content);
    }
  }
  for (const faq of article.faqs || []) {
    total += countWords(faq.question) + countWords(faq.answer);
  }
  return total;
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function countOccurrences(haystack, needle) {
  const cleanNeedle = String(needle || '').trim();
  const cleanHaystack = String(haystack || '');
  if (!cleanNeedle || !cleanHaystack) return 0;
  const rx = new RegExp(`\\b${escapeRegExp(cleanNeedle)}\\b`, 'gi');
  const matches = cleanHaystack.match(rx);
  return matches ? matches.length : 0;
}

export async function lookupMeasuredKeywordMetrics({ userId, websiteId, primaryKeyword }) {
  const norm = normalizeKeyword(primaryKeyword);
  if (!userId || !websiteId || !norm) return null;

  const doc = await KeywordResearch.findOne({
    userId,
    websiteId,
    'keywordResults.normalizedKeyword': norm
  })
    .sort({ updatedAt: -1 })
    .lean();

  if (doc) {
    const matched = (doc.keywordResults || []).find((k) => k.normalizedKeyword === norm);
    if (matched) {
      return {
        keyword: matched.keyword,
        searchVolume: matched.searchVolume ?? null,
        keywordDifficulty: matched.keywordDifficulty ?? null,
        cpc: matched.cpc ?? null,
        competitionLevel: matched.competitionLevel ?? null,
        searchIntent: matched.searchIntent ?? null,
        source: `KeywordResearch (${doc.provider || 'provider'})`
      };
    }
  }

  return null;
}

export async function findInternalLinkOpportunities({ userId, websiteId, articleId = null, primaryKeyword = '', secondaryKeywords = [] }) {
  if (!userId || !websiteId) return [];

  const [clusters, otherArticles] = await Promise.all([
    TopicCluster.find({ userId, websiteId })
      .select('name primaryKeyword pillarTopic.title supportingTopics.title')
      .limit(10)
      .lean(),
    Article.find({
      userId,
      websiteId,
      ...(articleId ? { _id: { $ne: articleId } } : {})
    })
      .select('title slug primaryKeyword status')
      .sort({ updatedAt: -1 })
      .limit(10)
      .lean()
  ]);

  const opportunities = [];
  const normTerms = new Set(
    [primaryKeyword, ...(secondaryKeywords || [])].map(normalizeKeyword).filter(Boolean)
  );

  for (const other of otherArticles) {
    opportunities.push({
      type: 'article',
      targetId: String(other._id),
      title: other.title,
      slug: other.slug ? `/${other.slug}` : null,
      anchorSuggestion: other.primaryKeyword || other.title
    });
  }

  for (const c of clusters) {
    const cNorm = normalizeKeyword(c.primaryKeyword);
    if (!normTerms.has(cNorm) || opportunities.length < 5) {
      opportunities.push({
        type: 'topic_cluster',
        targetId: String(c._id),
        title: c.pillarTopic?.title || c.name,
        slug: null,
        anchorSuggestion: c.primaryKeyword
      });
    }
  }

  return opportunities.slice(0, 6);
}

/**
 * Evaluate structural, readability, metadata, image alt-text, and keyword placement quality.
 * Uses only measured Phase 2 provider metrics when present and never guarantees search rankings.
 */
export async function validateArticleQuality({ article, userId, websiteId }) {
  const primaryKeyword = String(article?.primaryKeyword || '').trim();
  const secondaryKeywords = Array.isArray(article?.secondaryKeywords) ? article.secondaryKeywords : [];
  const title = String(article?.title || '').trim();
  const intro = String(article?.introduction || '').trim();
  const sections = Array.isArray(article?.sections) ? article.sections : [];
  const conclusion = String(article?.conclusion || '').trim();
  const faqs = Array.isArray(article?.faqs) ? article.faqs : [];
  const metadata = article?.metadata || {};

  const fullBodyParts = [
    intro,
    ...sections.map((s) => `${s.heading || ''}\n${s.content || ''}\n${(s.subsections || []).map((sub) => `${sub.title || ''}\n${sub.content || ''}`).join('\n')}`),
    conclusion,
    ...faqs.map((f) => `${f.question || ''} ${f.answer || ''}`)
  ];
  const fullBodyText = fullBodyParts.join('\n\n');
  const fullText = `${title}\n${fullBodyText}`;
  const totalWords = computeArticleWordCount(article);

  const [measuredKeywordData, internalLinkOpportunities] = await Promise.all([
    lookupMeasuredKeywordMetrics({ userId, websiteId, primaryKeyword }),
    findInternalLinkOpportunities({
      userId,
      websiteId,
      articleId: article?._id || null,
      primaryKeyword,
      secondaryKeywords
    })
  ]);

  const checks = [];
  const warnings = [];
  const suggestions = [];

  // 1. Primary keyword presence
  const kwLower = primaryKeyword.toLowerCase();
  const inTitle = Boolean(primaryKeyword && title.toLowerCase().includes(kwLower));
  const inIntro = Boolean(primaryKeyword && intro.toLowerCase().includes(kwLower));
  const inHeadings = Boolean(
    primaryKeyword && sections.some((s) => String(s.heading || '').toLowerCase().includes(kwLower))
  );
  const bodyOccurrences = primaryKeyword ? countOccurrences(fullText, primaryKeyword) : 0;

  if (!primaryKeyword) {
    checks.push({
      key: 'primary_keyword_presence',
      label: 'Primary Keyword Presence',
      status: 'fail',
      category: 'structural',
      message: 'No primary keyword is defined for this article.'
    });
    warnings.push('Add a primary keyword to anchor title, headings, and metadata.');
  } else if (inTitle && inIntro && bodyOccurrences >= 2) {
    checks.push({
      key: 'primary_keyword_presence',
      label: 'Primary Keyword Presence',
      status: 'pass',
      category: 'structural',
      message: `Primary keyword "${primaryKeyword}" appears in title, introduction, and body (${bodyOccurrences}x).`
    });
  } else {
    checks.push({
      key: 'primary_keyword_presence',
      label: 'Primary Keyword Presence',
      status: 'warning',
      category: 'structural',
      message: `Primary keyword "${primaryKeyword}" coverage is partial (title: ${inTitle ? 'yes' : 'no'}, intro: ${inIntro ? 'yes' : 'no'}, headings: ${inHeadings ? 'yes' : 'no'}).`
    });
    if (!inTitle) suggestions.push(`Include "${primaryKeyword}" naturally in the article title.`);
    if (!inIntro) suggestions.push(`Mention "${primaryKeyword}" in the opening introduction.`);
    if (!inHeadings) suggestions.push(`Include "${primaryKeyword}" or a close variant in at least one H2 heading.`);
  }

  // 2. Keyword usage & density
  const kwWordLen = Math.max(1, countWords(primaryKeyword));
  const densityPct = totalWords > 0 ? Number((((bodyOccurrences * kwWordLen) / totalWords) * 100).toFixed(2)) : 0;
  if (!primaryKeyword || bodyOccurrences === 0) {
    checks.push({
      key: 'keyword_usage_density',
      label: 'Keyword Usage & Placement',
      status: 'fail',
      category: 'structural',
      message: 'Primary keyword has 0 detected occurrences in article content.'
    });
  } else if (densityPct > 3.0) {
    checks.push({
      key: 'keyword_usage_density',
      label: 'Keyword Usage & Placement',
      status: 'warning',
      category: 'structural',
      message: `Keyword density is ${densityPct}% (${bodyOccurrences} uses); consider reducing repetition to avoid stuffing.`
    });
    warnings.push(`Primary keyword density (${densityPct}%) exceeds typical natural range (<= 3%).`);
  } else {
    checks.push({
      key: 'keyword_usage_density',
      label: 'Keyword Usage & Placement',
      status: 'pass',
      category: 'structural',
      message: `${bodyOccurrences} natural occurrences (${densityPct}% density).`
    });
  }

  // 3. SEO Title length
  const seoTitleLen = String(metadata.seoTitle || title).trim().length;
  if (seoTitleLen === 0) {
    checks.push({
      key: 'title_length',
      label: 'Title & SEO Title Length',
      status: 'fail',
      category: 'structural',
      message: 'SEO title is empty.'
    });
    warnings.push('Set an SEO title between 30 and 60 characters.');
  } else if (seoTitleLen < 30 || seoTitleLen > 60) {
    checks.push({
      key: 'title_length',
      label: 'Title & SEO Title Length',
      status: 'warning',
      category: 'structural',
      message: `SEO title is ${seoTitleLen} characters (recommended 30–60 chars).`
    });
    suggestions.push(`Adjust SEO title length from ${seoTitleLen} chars toward 50–60 chars.`);
  } else {
    checks.push({
      key: 'title_length',
      label: 'Title & SEO Title Length',
      status: 'pass',
      category: 'structural',
      message: `SEO title length is ${seoTitleLen} characters (within 30–60 char guideline).`
    });
  }

  // 4. Meta description length
  const metaDescLen = String(metadata.metaDescription || '').trim().length;
  if (metaDescLen === 0) {
    checks.push({
      key: 'meta_description_length',
      label: 'Meta Description Length',
      status: 'fail',
      category: 'structural',
      message: 'Meta description is missing.'
    });
    warnings.push('Add a meta description (recommended 120–160 characters).');
  } else if (metaDescLen < 120 || metaDescLen > 160) {
    checks.push({
      key: 'meta_description_length',
      label: 'Meta Description Length',
      status: 'warning',
      category: 'structural',
      message: `Meta description is ${metaDescLen} characters (recommended 120–160 chars).`
    });
    suggestions.push(`Refine meta description from ${metaDescLen} chars toward 140–160 chars.`);
  } else {
    checks.push({
      key: 'meta_description_length',
      label: 'Meta Description Length',
      status: 'pass',
      category: 'structural',
      message: `Meta description length is ${metaDescLen} characters.`
    });
  }

  // 5. Heading structure
  const validHeadingsCount = sections.filter((s) => String(s.heading || '').trim().length > 0).length;
  if (validHeadingsCount < 2) {
    checks.push({
      key: 'heading_structure',
      label: 'Heading Structure',
      status: 'warning',
      category: 'structural',
      message: `Article has ${validHeadingsCount} section heading(s); add clear H2 sections for scannability.`
    });
    suggestions.push('Structure the article into at least 3 distinct H2 sections.');
  } else {
    checks.push({
      key: 'heading_structure',
      label: 'Heading Structure',
      status: 'pass',
      category: 'structural',
      message: `${validHeadingsCount} structured H2 section headings present.`
    });
  }

  // 6. Content readability (average sentence length)
  const sentences = fullBodyText.split(/[.!?]+/).map((s) => s.trim()).filter(Boolean);
  const avgWordsPerSentence = sentences.length > 0 ? Number((totalWords / sentences.length).toFixed(1)) : 0;
  if (sentences.length === 0) {
    checks.push({
      key: 'readability',
      label: 'Content Readability',
      status: 'fail',
      category: 'structural',
      message: 'Not enough body sentences to evaluate readability.'
    });
  } else if (avgWordsPerSentence > 26) {
    checks.push({
      key: 'readability',
      label: 'Content Readability',
      status: 'warning',
      category: 'structural',
      message: `Average sentence length is ${avgWordsPerSentence} words; consider shorter sentences for clarity.`
    });
    suggestions.push('Break long sentences (>25 words) into crisp, readable statements.');
  } else {
    checks.push({
      key: 'readability',
      label: 'Content Readability',
      status: 'pass',
      category: 'structural',
      message: `Clear sentence pacing (avg ${avgWordsPerSentence} words/sentence).`
    });
  }

  // 7. Paragraph length
  const paragraphs = fullBodyText.split(/\n+/).map((p) => p.trim()).filter(Boolean);
  const longParagraphs = paragraphs.filter((p) => countWords(p) > 150);
  if (longParagraphs.length > 0) {
    checks.push({
      key: 'paragraph_length',
      label: 'Paragraph Length',
      status: 'warning',
      category: 'structural',
      message: `${longParagraphs.length} paragraph(s) exceed 150 words.`
    });
    suggestions.push('Split paragraphs over 150 words into shorter 2–4 sentence blocks.');
  } else {
    checks.push({
      key: 'paragraph_length',
      label: 'Paragraph Length',
      status: 'pass',
      category: 'structural',
      message: 'All paragraphs are concisely sized (<= 150 words).'
    });
  }

  // 8. Internal linking opportunities
  checks.push({
    key: 'internal_linking',
    label: 'Internal Linking Opportunities',
    status: internalLinkOpportunities.length > 0 ? 'pass' : 'warning',
    category: 'structural',
    message:
      internalLinkOpportunities.length > 0
        ? `Found ${internalLinkOpportunities.length} related internal article/cluster linking candidate(s) in this workspace.`
        : 'No sibling articles or topic clusters found yet to suggest internal links.',
    opportunities: internalLinkOpportunities
  });
  if (internalLinkOpportunities.length === 0) {
    suggestions.push('Create related topic clusters or supporting drafts to build internal link pathways.');
  }

  // 9. Missing metadata check
  const missingMetaFields = [];
  if (!String(metadata.seoTitle || '').trim()) missingMetaFields.push('seoTitle');
  if (!String(metadata.metaDescription || '').trim()) missingMetaFields.push('metaDescription');
  if (!String(metadata.slug || article?.slug || '').trim()) missingMetaFields.push('slug');
  if (!String(metadata.ogTitle || '').trim()) missingMetaFields.push('ogTitle');
  if (!String(metadata.ogDescription || '').trim()) missingMetaFields.push('ogDescription');

  if (missingMetaFields.length > 0) {
    checks.push({
      key: 'missing_metadata',
      label: 'Metadata Completeness',
      status: missingMetaFields.includes('seoTitle') || missingMetaFields.includes('metaDescription') ? 'fail' : 'warning',
      category: 'structural',
      message: `Missing metadata field(s): ${missingMetaFields.join(', ')}.`
    });
    warnings.push(`Complete missing SEO/OG metadata fields: ${missingMetaFields.join(', ')}.`);
  } else {
    checks.push({
      key: 'missing_metadata',
      label: 'Metadata Completeness',
      status: 'pass',
      category: 'structural',
      message: 'All SEO and Open Graph metadata fields are populated.'
    });
  }

  // 10. Image alt text
  const attachedImages = [];
  if (article?.featuredImage?.imageUrl || article?.featuredImage?.mediaAssetId) {
    attachedImages.push({ label: 'Featured Image', altText: article.featuredImage.altText || metadata.featuredImageAltText || '' });
  }
  sections.forEach((s, idx) => {
    if (s.imageUrl || s.mediaAssetId) {
      attachedImages.push({ label: `Section ${idx + 1}`, altText: s.imageAltText || '' });
    }
  });
  const missingAlt = attachedImages.filter((img) => !img.altText.trim());
  if (attachedImages.length === 0) {
    checks.push({
      key: 'image_alt_text',
      label: 'Image Alt Text',
      status: article?.articleType === 'visual' ? 'warning' : 'pass',
      category: 'structural',
      message:
        article?.articleType === 'visual'
          ? 'Visual article does not have generated images attached yet.'
          : 'Text-only standard article has no attached images requiring alt text.'
    });
  } else if (missingAlt.length > 0) {
    checks.push({
      key: 'image_alt_text',
      label: 'Image Alt Text',
      status: 'fail',
      category: 'structural',
      message: `${missingAlt.length} attached image(s) missing alt text (${missingAlt.map((m) => m.label).join(', ')}).`
    });
    warnings.push(`Add descriptive alt text for: ${missingAlt.map((m) => m.label).join(', ')}.`);
  } else {
    checks.push({
      key: 'image_alt_text',
      label: 'Image Alt Text',
      status: 'pass',
      category: 'structural',
      message: `All ${attachedImages.length} attached image(s) have descriptive alt text.`
    });
  }

  // 11. FAQ availability
  const validFaqs = faqs.filter((f) => String(f.question || '').trim() && String(f.answer || '').trim());
  if (validFaqs.length < 2) {
    checks.push({
      key: 'faq_availability',
      label: 'FAQ Availability',
      status: 'warning',
      category: 'structural',
      message: `Found ${validFaqs.length} complete FAQ(s); recommended at least 2 Q&As.`
    });
    suggestions.push('Add at least 2–3 concise FAQs addressing common reader questions.');
  } else {
    checks.push({
      key: 'faq_availability',
      label: 'FAQ Availability',
      status: 'pass',
      category: 'structural',
      message: `${validFaqs.length} FAQ items included.`
    });
  }

  // 12. Structure completeness & word count
  const missingBlocks = [];
  if (!intro) missingBlocks.push('introduction');
  if (sections.length === 0) missingBlocks.push('sections');
  if (!conclusion) missingBlocks.push('conclusion');

  if (missingBlocks.length > 0) {
    checks.push({
      key: 'structure_completeness',
      label: 'Content Structure Completeness',
      status: 'fail',
      category: 'structural',
      message: `Missing structural block(s): ${missingBlocks.join(', ')}.`
    });
    warnings.push(`Complete missing article section(s): ${missingBlocks.join(', ')}.`);
  } else {
    checks.push({
      key: 'structure_completeness',
      label: 'Content Structure Completeness',
      status: 'pass',
      category: 'structural',
      message: `Introduction, ${sections.length} section(s), and conclusion present (${totalWords.toLocaleString()} words).`
    });
  }

  const passedCount = checks.filter((c) => c.status === 'pass').length;
  const warningCount = checks.filter((c) => c.status === 'warning').length;
  const failedCount = checks.filter((c) => c.status === 'fail').length;
  const overallScore = Math.round(((passedCount + warningCount * 0.5) / checks.length) * 100);

  return {
    checkedAt: new Date(),
    overallScore,
    summary: {
      totalChecks: checks.length,
      passedCount,
      warningCount,
      failedCount,
      wordCount: totalWords,
      avgWordsPerSentence
    },
    checks,
    warnings,
    suggestions,
    internalLinkOpportunities,
    measuredKeywordData,
    disclaimer:
      'Quality checks evaluate structural completeness, readability, and metadata formatting. Measured keyword metrics come strictly from saved Phase 2 provider research; does not guarantee search engine rankings.'
  };
}
