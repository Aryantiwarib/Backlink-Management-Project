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

function normalizeForComparison(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function analyzeRepetition({ sections = [], fullBodyText = '', primaryKeyword = '' }) {
  const headingNorms = sections
    .map((s) => normalizeForComparison(s.heading))
    .filter((h) => h.length > 0);
  const headingCounts = new Map();
  for (const h of headingNorms) {
    headingCounts.set(h, (headingCounts.get(h) || 0) + 1);
  }
  const duplicateHeadings = [...headingCounts.entries()]
    .filter(([, count]) => count > 1)
    .map(([heading]) => heading);

  // Extract prose paragraphs (>= 8 words) across intro, sections, subsections, conclusion
  const rawParagraphs = String(fullBodyText || '')
    .split(/\n+/)
    .map((p) => p.replace(/^#{1,6}\s+|^[-*•>]\s+|^\d+\.\s+/, '').trim())
    .filter((p) => countWords(p) >= 8);

  const normalizedParagraphs = rawParagraphs.map((p) => {
    const norm = normalizeForComparison(p);
    const words = norm.split(' ').filter(Boolean);
    return { norm, words, tokenSet: new Set(words) };
  });

  let duplicateParagraphPairs = 0;
  for (let i = 0; i < normalizedParagraphs.length; i += 1) {
    for (let j = i + 1; j < normalizedParagraphs.length; j += 1) {
      const a = normalizedParagraphs[i];
      const b = normalizedParagraphs[j];
      if (a.norm === b.norm) {
        duplicateParagraphPairs += 1;
        continue;
      }
      // Jaccard token overlap for near-identical copied/lightly reworded paragraphs
      let intersection = 0;
      for (const tok of a.tokenSet) {
        if (b.tokenSet.has(tok)) intersection += 1;
      }
      const union = a.tokenSet.size + b.tokenSet.size - intersection;
      const jaccard = union > 0 ? intersection / union : 0;
      if (jaccard >= 0.72 && Math.min(a.words.length, b.words.length) >= 8) {
        duplicateParagraphPairs += 1;
      }
    }
  }

  // Detect repeated 5-word phrases across the article (excluding exact primary keyword if short)
  const normBodyWords = normalizeForComparison(fullBodyText).split(' ').filter(Boolean);
  const normPrimary = normalizeForComparison(primaryKeyword);
  const ngramCounts = new Map();
  for (let i = 0; i <= normBodyWords.length - 5; i += 1) {
    const phrase = normBodyWords.slice(i, i + 5).join(' ');
    if (normPrimary && phrase.includes(normPrimary) && normPrimary.split(' ').length >= 3) {
      continue;
    }
    ngramCounts.set(phrase, (ngramCounts.get(phrase) || 0) + 1);
  }
  const repeatedPhrases = [...ngramCounts.entries()]
    .filter(([, count]) => count >= 3)
    .sort((a, b) => b[1] - a[1]);

  return {
    duplicateHeadings,
    duplicateParagraphPairs,
    repeatedPhrasesCount: repeatedPhrases.length,
    topRepeatedPhrase: repeatedPhrases[0]?.[0] || null
  };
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

export async function findInternalLinkOpportunities({
  userId,
  websiteId,
  articleId = null,
  primaryKeyword = '',
  secondaryKeywords = []
}) {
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
 * Genuine, weighted 0–100 article quality evaluation across content depth,
 * structural hierarchy, introduction/conclusion quality, readability, keyword usage,
 * formatting, repetition detection, metadata completeness, and alt text.
 * Uses only measured Phase 2 provider metrics when present and never guarantees rankings.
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
    ...sections.map(
      (s) =>
        `${s.heading || ''}\n${s.content || ''}\n${(s.subsections || [])
          .map((sub) => `${sub.title || ''}\n${sub.content || ''}`)
          .join('\n')}`
    ),
    conclusion,
    ...faqs.map((f) => `${f.question || ''} ${f.answer || ''}`)
  ];
  const proseBodyParts = [
    intro,
    ...sections.map(
      (s) =>
        `${s.content || ''}\n${(s.subsections || [])
          .map((sub) => `${sub.content || ''}`)
          .join('\n')}`
    ),
    conclusion
  ].filter((p) => String(p).trim().length > 0);

  const fullBodyText = fullBodyParts.join('\n\n');
  const proseBodyText = proseBodyParts.join('\n\n');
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

  const round1 = (n) => Math.round(n * 10) / 10;

  // 1. Title quality & SEO title length (7 pts)
  const titleLen = title.length;
  const titleWords = countWords(title);
  const seoTitle = String(metadata.seoTitle || '').trim();
  const effectiveSeoLen = (seoTitle || title).length;
  const titleKwPresent = Boolean(primaryKeyword && title.toLowerCase().includes(primaryKeyword.toLowerCase()));

  let titleScore = 0;
  let titleStatus = 'fail';
  let titleMsg = '';
  if (!title) {
    titleScore = 0;
    titleStatus = 'fail';
    titleMsg = 'Article title is missing.';
    warnings.push('Add a descriptive editorial article title.');
  } else {
    let editorialPts = 0;
    if (titleWords >= 4 && titleLen >= 25 && titleLen <= 85) editorialPts = 3;
    else if (titleWords >= 2 && titleLen >= 12 && titleLen <= 110) editorialPts = 1.5;
    else editorialPts = 0.5;

    let seoPts = 0;
    if (effectiveSeoLen >= 30 && effectiveSeoLen <= 60) seoPts = 2.5;
    else if (effectiveSeoLen >= 15 && effectiveSeoLen <= 75) seoPts = 1.2;

    const kwPts = primaryKeyword ? (titleKwPresent ? 1.5 : 0) : 0;
    titleScore = round1(editorialPts + seoPts + kwPts);

    if (effectiveSeoLen === 0 || titleWords < 2) {
      titleStatus = 'fail';
      titleMsg = `Title "${title}" (${titleLen} chars) is too brief or SEO title is empty.`;
      warnings.push('Write a clear, descriptive title and set an SEO title (30–60 chars).');
    } else if (titleScore >= 6.5) {
      titleStatus = 'pass';
      titleMsg = `Strong title (${titleWords} words, ${titleLen} chars; SEO title ${effectiveSeoLen} chars).`;
    } else {
      titleStatus = 'warning';
      titleMsg = `Title is ${titleLen} chars (${titleWords} words; SEO title ${effectiveSeoLen} chars, target 30–60).`;
      if (effectiveSeoLen < 30 || effectiveSeoLen > 60) {
        suggestions.push(`Adjust SEO title length from ${effectiveSeoLen} chars toward 35–60 chars.`);
      }
      if (titleWords < 4) {
        suggestions.push('Make the article headline more specific and descriptive (at least 4 words).');
      }
    }
  }
  checks.push({
    key: 'title_length',
    label: 'Title Quality & SEO Title Length',
    criterion: 'Title quality',
    status: titleStatus,
    category: 'structural',
    score: titleScore,
    maxScore: 7,
    message: titleMsg
  });

  // 2. Content length & depth (10 pts)
  let lengthScore = 0;
  let lengthStatus = 'fail';
  let lengthMsg = '';
  if (totalWords < 150) {
    lengthScore = round1((totalWords / 150) * 1.5);
    lengthStatus = 'fail';
    lengthMsg = `Article has only ${totalWords} words; very thin coverage (recommended 800+ words).`;
    warnings.push(`Article length is critically short (${totalWords} words). Add meaningful sections and explanations.`);
  } else if (totalWords < 350) {
    lengthScore = 3;
    lengthStatus = 'fail';
    lengthMsg = `Article has ${totalWords} words, below minimum depth threshold (350+ words).`;
    warnings.push(`Expand article depth from ${totalWords} words toward at least 800 words.`);
  } else if (totalWords < 650) {
    lengthScore = 5.5;
    lengthStatus = 'warning';
    lengthMsg = `Article has ${totalWords} words (light coverage; 800–1,500 words recommended).`;
    suggestions.push(`Add deeper examples or subheadings to expand from ${totalWords} to 900+ words.`);
  } else if (totalWords < 1000) {
    lengthScore = 8;
    lengthStatus = 'pass';
    lengthMsg = `Solid article length (${totalWords.toLocaleString()} words).`;
  } else {
    lengthScore = 10;
    lengthStatus = 'pass';
    lengthMsg = `Comprehensive long-form depth (${totalWords.toLocaleString()} words).`;
  }
  checks.push({
    key: 'content_length',
    label: 'Content Length & Depth',
    criterion: 'Content length',
    status: lengthStatus,
    category: 'content',
    score: lengthScore,
    maxScore: 10,
    message: lengthMsg
  });

  // 3. Introduction quality (6 pts)
  const introWords = countWords(intro);
  const introSentences = intro.split(/[.!?]+/).map((s) => s.trim()).filter(Boolean).length;
  let introScore = 0;
  let introStatus = 'fail';
  let introMsg = '';
  if (introWords === 0) {
    introScore = 0;
    introStatus = 'fail';
    introMsg = 'Introduction is missing.';
    warnings.push('Write an opening introduction setting context and summarizing what the reader will learn.');
  } else if (introWords < 25) {
    introScore = 2;
    introStatus = 'warning';
    introMsg = `Introduction is very brief (${introWords} words); aim for 40–150 words.`;
    suggestions.push(`Expand the introduction (${introWords} words) to hook readers and frame the topic.`);
  } else if (introWords > 240) {
    introScore = 4;
    introStatus = 'warning';
    introMsg = `Introduction is lengthy (${introWords} words); keep openings focused under 200 words.`;
    suggestions.push('Tighten the introduction so readers reach the first main section quickly.');
  } else if (introSentences >= 2) {
    introScore = 6;
    introStatus = 'pass';
    introMsg = `Well-paced introduction (${introWords} words across ${introSentences} sentences).`;
  } else {
    introScore = 4.5;
    introStatus = 'warning';
    introMsg = `Introduction has ${introWords} words in a single sentence; aim for 2–4 concise sentences.`;
    suggestions.push('Split the introduction into 2–3 crisp sentences for better readability.');
  }
  checks.push({
    key: 'introduction_quality',
    label: 'Introduction Quality',
    criterion: 'Introduction',
    status: introStatus,
    category: 'content',
    score: introScore,
    maxScore: 6,
    message: introMsg
  });

  // 4. Heading structure (7 pts)
  const validHeadingsCount = sections.filter((s) => countWords(s.heading) >= 2).length;
  const anyHeadingsCount = sections.filter((s) => String(s.heading || '').trim().length > 0).length;
  const subsectionCount = sections.reduce((acc, s) => acc + (s.subsections?.length || 0), 0);
  let headingScore = 0;
  let headingStatus = 'fail';
  let headingMsg = '';
  if (anyHeadingsCount === 0) {
    headingScore = 0;
    headingStatus = 'fail';
    headingMsg = 'No section headings (H2) are present.';
    warnings.push('Break your article into clear H2 sections so readers and crawlers can scan key topics.');
  } else if (validHeadingsCount < 2) {
    headingScore = 2;
    headingStatus = 'fail';
    headingMsg = `Only ${anyHeadingsCount} section heading found; use descriptive multi-word H2 headings.`;
    suggestions.push('Organize the body into at least 3 descriptive H2 sections.');
  } else if (validHeadingsCount < 3) {
    headingScore = 4.5;
    headingStatus = 'warning';
    headingMsg = `Article has ${validHeadingsCount} H2 headings; adding 1–2 more sections improves hierarchy.`;
    suggestions.push('Structure the article into at least 3 distinct H2 sections.');
  } else {
    headingScore = subsectionCount > 0 ? 7 : 6.5;
    headingStatus = 'pass';
    headingMsg = `${validHeadingsCount} descriptive H2 headings${
      subsectionCount > 0 ? ` and ${subsectionCount} subheading(s)` : ''
    } present.`;
  }
  checks.push({
    key: 'heading_structure',
    label: 'Heading & Section Organization',
    criterion: 'Structure',
    status: headingStatus,
    category: 'structural',
    score: headingScore,
    maxScore: 7,
    message: headingMsg
  });

  // 5. Section content completeness (8 pts)
  let sectionCompScore = 0;
  let sectionCompStatus = 'fail';
  let sectionCompMsg = '';
  if (sections.length === 0) {
    sectionCompScore = 0;
    sectionCompStatus = 'fail';
    sectionCompMsg = 'Article has no body sections.';
    warnings.push('Add structured body sections covering each aspect of your topic.');
  } else {
    const emptySecHeadings = [];
    const thinSecHeadings = [];
    let sectionCreditSum = 0;
    sections.forEach((sec, idx) => {
      const subWords = (sec.subsections || []).reduce(
        (sum, sub) => sum + countWords(sub.title) + countWords(sub.content),
        0
      );
      const secWords = countWords(sec.content) + subWords;
      const label = String(sec.heading || '').trim() || `Section ${idx + 1}`;
      if (secWords === 0) {
        emptySecHeadings.push(label);
      } else if (secWords < 35) {
        thinSecHeadings.push(`${label} (${secWords}w)`);
        sectionCreditSum += 0.4;
      } else {
        sectionCreditSum += 1;
      }
    });

    sectionCompScore = round1((sectionCreditSum / sections.length) * 8);
    if (emptySecHeadings.length > 0) {
      sectionCompStatus = 'fail';
      sectionCompMsg = `${emptySecHeadings.length} section(s) have no body content (${emptySecHeadings.slice(0, 3).join(', ')}).`;
      warnings.push(`Complete empty section(s): ${emptySecHeadings.slice(0, 3).join(', ')}.`);
    } else if (thinSecHeadings.length > 0) {
      sectionCompStatus = thinSecHeadings.length === sections.length ? 'fail' : 'warning';
      sectionCompMsg = `${thinSecHeadings.length} section(s) are under 35 words: ${thinSecHeadings.slice(0, 3).join(', ')}.`;
      suggestions.push(`Elaborate brief section(s) (${thinSecHeadings.slice(0, 2).join(', ')}) with concrete details or examples.`);
    } else {
      sectionCompStatus = 'pass';
      sectionCompMsg = `All ${sections.length} sections contain meaningful explanatory content.`;
    }
  }
  checks.push({
    key: 'section_completeness',
    label: 'Section Content Completeness',
    criterion: 'Content completeness',
    status: sectionCompStatus,
    category: 'content',
    score: sectionCompScore,
    maxScore: 8,
    message: sectionCompMsg
  });

  // 6. Conclusion quality (6 pts)
  const conclusionWords = countWords(conclusion);
  let conclusionScore = 0;
  let conclusionStatus = 'fail';
  let conclusionMsg = '';
  if (conclusionWords === 0) {
    conclusionScore = 0;
    conclusionStatus = 'fail';
    conclusionMsg = 'Conclusion is missing.';
    warnings.push('Conclusion is missing — add a closing section summarizing key takeaways and next steps.');
    suggestions.push('Write a clear 35–120 word conclusion wrapping up the article.');
  } else if (conclusionWords < 20) {
    conclusionScore = 2.5;
    conclusionStatus = 'warning';
    conclusionMsg = `Conclusion is too brief (${conclusionWords} words) to wrap up key insights.`;
    suggestions.push(`Expand the conclusion (${conclusionWords} words) to at least 25–80 words.`);
  } else if (conclusionWords > 220) {
    conclusionScore = 4.5;
    conclusionStatus = 'warning';
    conclusionMsg = `Conclusion is lengthy (${conclusionWords} words); aim for a focused closing summary.`;
    suggestions.push('Keep conclusion crisp under ~180 words.');
  } else {
    conclusionScore = 6;
    conclusionStatus = 'pass';
    conclusionMsg = `Clear, substantive conclusion (${conclusionWords} words).`;
  }
  checks.push({
    key: 'conclusion_quality',
    label: 'Conclusion Quality',
    criterion: 'Conclusion',
    status: conclusionStatus,
    category: 'content',
    score: conclusionScore,
    maxScore: 6,
    message: conclusionMsg
  });

  // 7. Structure completeness assembly (4 pts)
  const missingBlocks = [];
  if (!intro) missingBlocks.push('introduction');
  if (sections.length === 0) missingBlocks.push('sections');
  if (!conclusion) missingBlocks.push('conclusion');

  let structScore = 0;
  let structStatus = 'pass';
  let structMsg = '';
  if (missingBlocks.length > 0) {
    structScore = Math.max(0, 4 - missingBlocks.length * 1.5);
    structStatus = 'fail';
    structMsg = `Missing structural block(s): ${missingBlocks.join(', ')}.`;
    if (missingBlocks.includes('sections') || missingBlocks.includes('introduction')) {
      warnings.push(`Complete missing article section(s): ${missingBlocks.join(', ')}.`);
    }
  } else if (totalWords < 120) {
    structScore = 2;
    structStatus = 'warning';
    structMsg = `Structural blocks exist but overall word count (${totalWords}) is minimal.`;
  } else {
    structScore = 4;
    structStatus = 'pass';
    structMsg = `Introduction, ${sections.length} section(s), and conclusion present (${totalWords.toLocaleString()} words).`;
  }
  checks.push({
    key: 'structure_completeness',
    label: 'Content Structure Completeness',
    criterion: 'Structure',
    status: structStatus,
    category: 'structural',
    score: round1(structScore),
    maxScore: 4,
    message: structMsg
  });

  // 8. Readability (average sentence length + run-on sentence ratio) (8 pts)
  const proseSentences = proseBodyText
    .split(/[.!?]+/)
    .map((s) => s.trim())
    .filter((s) => countWords(s) >= 2);
  const proseWords = countWords(proseBodyText);
  const avgWordsPerSentence =
    proseSentences.length > 0 ? Number((proseWords / proseSentences.length).toFixed(1)) : 0;
  const longSentences = proseSentences.filter((s) => countWords(s) > 28).length;
  const longSentencePct = proseSentences.length > 0 ? (longSentences / proseSentences.length) * 100 : 0;

  let readScore = 0;
  let readStatus = 'fail';
  let readMsg = '';
  if (proseSentences.length === 0 || proseWords < 25) {
    readScore = 0;
    readStatus = 'fail';
    readMsg = 'Not enough full body sentences to establish readable flow.';
    warnings.push('Add complete multi-sentence body paragraphs to evaluate and improve readability.');
  } else if (avgWordsPerSentence > 32 || longSentencePct > 45) {
    readScore = 2;
    readStatus = 'fail';
    readMsg = `Dense sentence structure (avg ${avgWordsPerSentence} words/sentence, ${Math.round(longSentencePct)}% run-on sentences > 28 words).`;
    warnings.push('Long, complex sentences hurt readability. Break dense clauses into shorter 12–20 word statements.');
  } else if (avgWordsPerSentence > 25 || longSentencePct > 25) {
    readScore = 4.5;
    readStatus = 'warning';
    readMsg = `Average sentence length is ${avgWordsPerSentence} words; consider tighter pacing.`;
    suggestions.push('Break long sentences (>25 words) into crisp, readable statements.');
  } else if (avgWordsPerSentence < 7) {
    readScore = 5;
    readStatus = 'warning';
    readMsg = `Very terse phrasing (avg ${avgWordsPerSentence} words/sentence); vary cadence for natural flow.`;
    suggestions.push('Combine choppy fragments into natural explanatory sentences (12–20 words).');
  } else {
    readScore = 8;
    readStatus = 'pass';
    readMsg = `Clear sentence pacing (avg ${avgWordsPerSentence} words/sentence).`;
  }
  checks.push({
    key: 'readability',
    label: 'Content Readability',
    criterion: 'Readability',
    status: readStatus,
    category: 'readability',
    score: readScore,
    maxScore: 8,
    message: readMsg
  });

  // 9. Paragraph structure & length (6 pts)
  const paragraphs = proseBodyText.split(/\n+/).map((p) => p.trim()).filter(Boolean);
  const longParagraphs = paragraphs.filter((p) => countWords(p) > 150);
  const mediumHeavyParagraphs = paragraphs.filter((p) => countWords(p) > 105 && countWords(p) <= 150);
  const singleMegaWall = proseWords >= 220 && paragraphs.length <= 2;

  let paraScore = 0;
  let paraStatus = 'pass';
  let paraMsg = '';
  if (paragraphs.length === 0) {
    paraScore = 0;
    paraStatus = 'fail';
    paraMsg = 'No readable body paragraphs detected.';
  } else if (longParagraphs.length >= 2 || singleMegaWall) {
    paraScore = 1;
    paraStatus = 'fail';
    paraMsg = singleMegaWall
      ? `Body text forms ${paragraphs.length} unbroken wall-of-text block(s) (${proseWords} words total).`
      : `${longParagraphs.length} paragraphs exceed 150 words, reducing mobile scannability.`;
    warnings.push('Break long walls of text into focused 2–4 sentence paragraphs (under 100 words each).');
  } else if (longParagraphs.length === 1 || mediumHeavyParagraphs.length >= 2) {
    paraScore = 3;
    paraStatus = 'warning';
    paraMsg = `${longParagraphs.length} paragraph exceeds 150 words (${mediumHeavyParagraphs.length} over 105 words).`;
    suggestions.push('Split paragraphs over 120 words into shorter 2–4 sentence blocks.');
  } else if (proseWords < 80) {
    paraScore = 3;
    paraStatus = 'warning';
    paraMsg = 'Paragraph count and depth are too sparse for full editorial balance.';
  } else {
    paraScore = 6;
    paraStatus = 'pass';
    paraMsg = `Balanced paragraph cadence across ${paragraphs.length} digestible block(s).`;
  }
  checks.push({
    key: 'paragraph_length',
    label: 'Paragraph Length & Flow',
    criterion: 'Readability',
    status: paraStatus,
    category: 'readability',
    score: paraScore,
    maxScore: 6,
    message: paraMsg
  });

  // 10. Formatting & scannability (lists, quotes, subsections, multi-paragraph hierarchy) (6 pts)
  const hasBulletOrNumberedList = /(?:^|\n)\s*(?:[-*•]|\d+\.)\s+\S+/m.test(fullBodyText);
  const hasBlockquote = /(?:^|\n)\s*>\s+\S+/m.test(fullBodyText);
  const hasMultiParagraphBody = paragraphs.length >= 4;

  let fmtScore = 0;
  let fmtStatus = 'fail';
  let fmtMsg = '';
  if (validHeadingsCount === 0 && !hasBulletOrNumberedList && !hasMultiParagraphBody) {
    fmtScore = 0;
    fmtStatus = 'fail';
    fmtMsg = 'Plain unformatted text lacks headings, paragraph breaks, or lists.';
    suggestions.push('Format the article using H2/H3 headings, concise paragraphs, and bullet or numbered lists.');
  } else if (hasBulletOrNumberedList && (subsectionCount > 0 || hasBlockquote || hasMultiParagraphBody)) {
    fmtScore = 6;
    fmtStatus = 'pass';
    fmtMsg = 'Well-formatted with headings, structured paragraphs, and scannable lists/callouts.';
  } else if (hasMultiParagraphBody && validHeadingsCount >= 2) {
    fmtScore = 4;
    fmtStatus = 'warning';
    fmtMsg = 'Good heading/paragraph structure, but lacks bullet or numbered lists.';
    suggestions.push('Add bullet or numbered lists to highlight actionable steps or takeaways.');
  } else {
    fmtScore = 2.5;
    fmtStatus = 'warning';
    fmtMsg = 'Limited formatting structure; add subsections or scannable lists.';
    suggestions.push('Break dense explanations into lists or H3 subsections for easier scanning.');
  }
  checks.push({
    key: 'formatting_organization',
    label: 'Formatting & Scannability',
    criterion: 'Formatting',
    status: fmtStatus,
    category: 'formatting',
    score: fmtScore,
    maxScore: 6,
    message: fmtMsg
  });

  // 11. Repetition & duplication detection (8 pts)
  const rep = analyzeRepetition({ sections, fullBodyText, primaryKeyword });
  let repScore = 8;
  let repStatus = 'pass';
  let repMsg = 'No duplicated sections, repeated paragraphs, or excessive phrasing detected.';
  if (rep.duplicateParagraphPairs >= 2 || (rep.duplicateParagraphPairs >= 1 && rep.repeatedPhrasesCount >= 2)) {
    repScore = 0;
    repStatus = 'fail';
    repMsg = `Detected ${rep.duplicateParagraphPairs} duplicated or near-identical paragraph pair(s)${
      rep.topRepeatedPhrase ? ` and repeated phrase "${rep.topRepeatedPhrase}"` : ''
    }.`;
    warnings.push(
      `Remove or rewrite duplicated paragraphs (${rep.duplicateParagraphPairs} repeated block(s) found) so every section adds fresh value.`
    );
  } else if (rep.duplicateParagraphPairs === 1 || rep.duplicateHeadings.length > 0 || rep.repeatedPhrasesCount >= 3) {
    repScore = 3;
    repStatus = 'fail';
    const reasons = [];
    if (rep.duplicateParagraphPairs > 0) reasons.push('1 repeated paragraph');
    if (rep.duplicateHeadings.length > 0) reasons.push(`duplicate heading "${rep.duplicateHeadings[0]}"`);
    if (rep.repeatedPhrasesCount >= 3) reasons.push(`${rep.repeatedPhrasesCount} repeated 5-word phrases`);
    repMsg = `Repetition issues found: ${reasons.join(', ')}.`;
    warnings.push(`Eliminate unnecessary duplication (${reasons.join(', ')}).`);
  } else if (rep.repeatedPhrasesCount >= 1) {
    repScore = 5.5;
    repStatus = 'warning';
    repMsg = `Minor phrase repetition detected ("${rep.topRepeatedPhrase}").`;
    suggestions.push(`Vary recurring phrasing such as "${rep.topRepeatedPhrase}" across sections.`);
  }
  checks.push({
    key: 'repetition_duplication',
    label: 'Repetition & Originality Check',
    criterion: 'Repetition',
    status: repStatus,
    category: 'repetition',
    score: repScore,
    maxScore: 8,
    message: repMsg
  });

  // 12. Primary keyword presence (5 pts)
  const kwLower = primaryKeyword.toLowerCase();
  const inTitle = Boolean(primaryKeyword && title.toLowerCase().includes(kwLower));
  const inIntro = Boolean(primaryKeyword && intro.toLowerCase().includes(kwLower));
  const inHeadings = Boolean(
    primaryKeyword && sections.some((s) => String(s.heading || '').toLowerCase().includes(kwLower))
  );
  const bodyOccurrences = primaryKeyword ? countOccurrences(fullText, primaryKeyword) : 0;

  let kwPresenceScore = 0;
  let kwPresenceStatus = 'fail';
  let kwPresenceMsg = '';
  if (!primaryKeyword) {
    kwPresenceScore = 0;
    kwPresenceStatus = 'fail';
    kwPresenceMsg = 'No primary keyword is defined for this article.';
    warnings.push('Add a primary keyword to anchor title, headings, and metadata.');
  } else if (inTitle && inIntro && bodyOccurrences >= 2) {
    kwPresenceScore = inHeadings ? 5 : 4.5;
    kwPresenceStatus = 'pass';
    kwPresenceMsg = `Primary keyword "${primaryKeyword}" appears in title, introduction, and body (${bodyOccurrences}x).`;
  } else {
    const partialHits = [inTitle, inIntro, inHeadings, bodyOccurrences >= 1].filter(Boolean).length;
    kwPresenceScore = round1(partialHits * 1);
    kwPresenceStatus = 'warning';
    kwPresenceMsg = `Primary keyword "${primaryKeyword}" coverage is partial (title: ${
      inTitle ? 'yes' : 'no'
    }, intro: ${inIntro ? 'yes' : 'no'}, headings: ${inHeadings ? 'yes' : 'no'}).`;
    if (!inTitle) suggestions.push(`Include "${primaryKeyword}" naturally in the article title.`);
    if (!inIntro) suggestions.push(`Mention "${primaryKeyword}" in the opening introduction.`);
    if (!inHeadings) suggestions.push(`Include "${primaryKeyword}" or a close variant in at least one H2 heading.`);
  }
  checks.push({
    key: 'primary_keyword_presence',
    label: 'Primary Keyword Presence',
    criterion: 'Keyword usage',
    status: kwPresenceStatus,
    category: 'keyword',
    score: kwPresenceScore,
    maxScore: 5,
    message: kwPresenceMsg
  });

  // 13. Keyword usage & anti-stuffing density (7 pts)
  const kwWordLen = Math.max(1, countWords(primaryKeyword));
  const densityPct = totalWords > 0 ? Number((((bodyOccurrences * kwWordLen) / totalWords) * 100).toFixed(2)) : 0;
  let kwDensityScore = 0;
  let kwDensityStatus = 'fail';
  let kwDensityMsg = '';
  if (!primaryKeyword || bodyOccurrences === 0) {
    kwDensityScore = 0;
    kwDensityStatus = 'fail';
    kwDensityMsg = 'Primary keyword has 0 detected occurrences in article content.';
  } else if (densityPct > 3.5 || (densityPct > 2.8 && bodyOccurrences >= 8)) {
    kwDensityScore = 0.5;
    kwDensityStatus = 'fail';
    kwDensityMsg = `Keyword stuffing detected: ${densityPct}% density (${bodyOccurrences} uses across ${totalWords} words).`;
    warnings.push(
      `Keyword stuffing detected (${densityPct}% density for "${primaryKeyword}"). Reduce unnatural repetition toward 0.5%–2.2%.`
    );
  } else if (densityPct > 2.5) {
    kwDensityScore = 4;
    kwDensityStatus = 'warning';
    kwDensityMsg = `Keyword density is slightly elevated at ${densityPct}% (${bodyOccurrences} uses; target <= 2.5%).`;
    suggestions.push(`Trim excess exact-match uses of "${primaryKeyword}" to keep density natural (<= 2.5%).`);
  } else if (totalWords >= 300 && bodyOccurrences < 2) {
    kwDensityScore = 4;
    kwDensityStatus = 'warning';
    kwDensityMsg = `Only 1 occurrence (${densityPct}%) across ${totalWords} words; reinforce naturally in body sections.`;
    suggestions.push(`Weave "${primaryKeyword}" naturally into 1–2 additional sections.`);
  } else {
    kwDensityScore = 7;
    kwDensityStatus = 'pass';
    kwDensityMsg = `${bodyOccurrences} natural occurrence(s) (${densityPct}% density).`;
  }
  checks.push({
    key: 'keyword_usage_density',
    label: 'Keyword Usage & Anti-Stuffing',
    criterion: 'Keyword usage',
    status: kwDensityStatus,
    category: 'keyword',
    score: kwDensityScore,
    maxScore: 7,
    message: kwDensityMsg
  });

  // 14. Meta description length (3 pts)
  const metaDescLen = String(metadata.metaDescription || '').trim().length;
  let metaScore = 0;
  let metaStatus = 'fail';
  let metaMsg = '';
  if (metaDescLen === 0) {
    metaScore = 0;
    metaStatus = 'fail';
    metaMsg = 'Meta description is missing.';
    warnings.push('Add a meta description (recommended 120–160 characters).');
  } else if (metaDescLen < 120 || metaDescLen > 160) {
    metaScore = 1.5;
    metaStatus = 'warning';
    metaMsg = `Meta description is ${metaDescLen} characters (recommended 120–160 chars).`;
    suggestions.push(`Refine meta description from ${metaDescLen} chars toward 140–160 chars.`);
  } else {
    metaScore = 3;
    metaStatus = 'pass';
    metaMsg = `Meta description length is ${metaDescLen} characters.`;
  }
  checks.push({
    key: 'meta_description_length',
    label: 'Meta Description Length',
    criterion: 'SEO Metadata & Media',
    status: metaStatus,
    category: 'seo',
    score: metaScore,
    maxScore: 3,
    message: metaMsg
  });

  // 15. Metadata completeness (4 pts)
  const missingMetaFields = [];
  if (!seoTitle) missingMetaFields.push('seoTitle');
  if (!String(metadata.metaDescription || '').trim()) missingMetaFields.push('metaDescription');
  if (!String(metadata.slug || article?.slug || '').trim()) missingMetaFields.push('slug');
  if (!String(metadata.ogTitle || '').trim()) missingMetaFields.push('ogTitle');
  if (!String(metadata.ogDescription || '').trim()) missingMetaFields.push('ogDescription');

  const metaCompScore = round1(4 * ((5 - missingMetaFields.length) / 5));
  if (missingMetaFields.length > 0) {
    checks.push({
      key: 'missing_metadata',
      label: 'SEO & OG Metadata Completeness',
      criterion: 'SEO Metadata & Media',
      status: missingMetaFields.includes('seoTitle') || missingMetaFields.includes('metaDescription') ? 'fail' : 'warning',
      category: 'seo',
      score: metaCompScore,
      maxScore: 4,
      message: `Missing metadata field(s): ${missingMetaFields.join(', ')}.`
    });
    warnings.push(`Complete missing SEO/OG metadata fields: ${missingMetaFields.join(', ')}.`);
  } else {
    checks.push({
      key: 'missing_metadata',
      label: 'SEO & OG Metadata Completeness',
      criterion: 'SEO Metadata & Media',
      status: 'pass',
      category: 'seo',
      score: 4,
      maxScore: 4,
      message: 'All SEO and Open Graph metadata fields are populated.'
    });
  }

  // 16. Image alt text (3 pts)
  const attachedImages = [];
  if (article?.featuredImage?.imageUrl || article?.featuredImage?.mediaAssetId) {
    attachedImages.push({
      label: 'Featured Image',
      altText: article.featuredImage.altText || metadata.featuredImageAltText || ''
    });
  }
  sections.forEach((s, idx) => {
    if (s.imageUrl || s.mediaAssetId) {
      attachedImages.push({ label: `Section ${idx + 1}`, altText: s.imageAltText || '' });
    }
  });
  const missingAlt = attachedImages.filter((img) => !img.altText.trim());
  if (attachedImages.length === 0) {
    const isVisual = article?.articleType === 'visual';
    checks.push({
      key: 'image_alt_text',
      label: 'Image Alt Text',
      criterion: 'SEO Metadata & Media',
      status: isVisual ? 'warning' : 'pass',
      category: 'seo',
      score: isVisual ? 1.5 : 3,
      maxScore: 3,
      message: isVisual
        ? 'Visual article does not have generated or uploaded images attached yet.'
        : 'Text-only standard article has no attached images requiring alt text.'
    });
  } else if (missingAlt.length > 0) {
    checks.push({
      key: 'image_alt_text',
      label: 'Image Alt Text',
      criterion: 'SEO Metadata & Media',
      status: 'fail',
      category: 'seo',
      score: 0,
      maxScore: 3,
      message: `${missingAlt.length} attached image(s) missing alt text (${missingAlt.map((m) => m.label).join(', ')}).`
    });
    warnings.push(`Add descriptive alt text for: ${missingAlt.map((m) => m.label).join(', ')}.`);
  } else {
    checks.push({
      key: 'image_alt_text',
      label: 'Image Alt Text',
      criterion: 'SEO Metadata & Media',
      status: 'pass',
      category: 'seo',
      score: 3,
      maxScore: 3,
      message: `All ${attachedImages.length} attached image(s) have descriptive alt text.`
    });
  }

  // 17. FAQ availability (1 pt)
  const validFaqs = faqs.filter((f) => String(f.question || '').trim() && String(f.answer || '').trim());
  if (validFaqs.length < 2) {
    checks.push({
      key: 'faq_availability',
      label: 'FAQ Availability',
      criterion: 'Structure',
      status: 'warning',
      category: 'structural',
      score: 0.5,
      maxScore: 1,
      message: `Found ${validFaqs.length} complete FAQ(s); recommended at least 2 Q&As.`
    });
    suggestions.push('Add at least 2–3 concise FAQs addressing common reader questions.');
  } else {
    checks.push({
      key: 'faq_availability',
      label: 'FAQ Availability',
      criterion: 'Structure',
      status: 'pass',
      category: 'structural',
      score: 1,
      maxScore: 1,
      message: `${validFaqs.length} FAQ items included.`
    });
  }

  // 18. Internal linking opportunities (1 pt)
  checks.push({
    key: 'internal_linking',
    label: 'Internal Linking Opportunities',
    criterion: 'SEO Metadata & Media',
    status: internalLinkOpportunities.length > 0 ? 'pass' : 'warning',
    category: 'seo',
    score: internalLinkOpportunities.length > 0 ? 1 : 0.5,
    maxScore: 1,
    message:
      internalLinkOpportunities.length > 0
        ? `Found ${internalLinkOpportunities.length} related internal article/cluster linking candidate(s) in this workspace.`
        : 'No sibling articles or topic clusters found yet to suggest internal links.',
    opportunities: internalLinkOpportunities
  });
  if (internalLinkOpportunities.length === 0) {
    suggestions.push('Create related topic clusters or supporting drafts to build internal link pathways.');
  }

  // Compute genuine overall weighted score across 100 total points
  const totalEarned = checks.reduce((sum, c) => sum + (Number(c.score) || 0), 0);
  const totalMax = checks.reduce((sum, c) => sum + (Number(c.maxScore) || 0), 0);
  const overallScore = totalMax > 0 ? Math.max(0, Math.min(100, Math.round((totalEarned / totalMax) * 100))) : 0;

  // Build grouped criteria breakdown matching evaluation rubric
  const criteriaOrder = [
    'Title quality',
    'Content length',
    'Introduction',
    'Structure',
    'Content completeness',
    'Conclusion',
    'Readability',
    'Formatting',
    'Keyword usage',
    'Repetition',
    'SEO Metadata & Media'
  ];
  const criteriaBreakdown = criteriaOrder
    .map((criterionName) => {
      const group = checks.filter((c) => c.criterion === criterionName);
      if (group.length === 0) return null;
      const score = round1(group.reduce((s, c) => s + c.score, 0));
      const maxScore = round1(group.reduce((s, c) => s + c.maxScore, 0));
      const percentage = maxScore > 0 ? Math.round((score / maxScore) * 100) : 0;
      const status = group.some((c) => c.status === 'fail')
        ? percentage >= 60
          ? 'warning'
          : 'fail'
        : group.some((c) => c.status === 'warning')
          ? 'warning'
          : 'pass';
      return {
        criterion: criterionName,
        score,
        maxScore,
        percentage,
        status
      };
    })
    .filter(Boolean);

  const passedCount = checks.filter((c) => c.status === 'pass').length;
  const warningCount = checks.filter((c) => c.status === 'warning').length;
  const failedCount = checks.filter((c) => c.status === 'fail').length;

  return {
    checkedAt: new Date(),
    overallScore,
    summary: {
      totalChecks: checks.length,
      passedCount,
      warningCount,
      failedCount,
      wordCount: totalWords,
      avgWordsPerSentence,
      earnedPoints: round1(totalEarned),
      maxPoints: round1(totalMax)
    },
    criteriaBreakdown,
    checks,
    warnings,
    suggestions,
    internalLinkOpportunities,
    measuredKeywordData,
    disclaimer:
      'Quality checks evaluate structural completeness, content depth, readability, repetition, keyword distribution, and metadata formatting. This score does not verify factual accuracy and does not guarantee search engine rankings; keyword metrics come strictly from saved Phase 2 research.'
  };
}
