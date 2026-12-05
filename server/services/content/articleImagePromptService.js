function cleanMarkdownText(input) {
  return String(input || '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^[-*•>]\s+/gm, '')
    .replace(/^\d+\.\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function summarizeContentExcerpt(rawText, maxChars = 280) {
  const clean = cleanMarkdownText(rawText);
  if (!clean) return '';
  if (clean.length <= maxChars) return clean;
  const sliced = clean.slice(0, maxChars);
  const lastPeriod = Math.max(sliced.lastIndexOf('. '), sliced.lastIndexOf(' '));
  return (lastPeriod > 100 ? sliced.slice(0, lastPeriod) : sliced).trim();
}

const SCENE_ARCHETYPES = [
  {
    id: 'workflow_installation',
    pattern: /\b(install|installation|setup|mount|deploy|implement|technician|configur|step|workflow|build|migrati|integrat|wiring|rooftop)\w*\b/i,
    composition: 'dynamic mid-range action perspective showing hands-on implementation in progress',
    cue: 'Depict active practitioners or tools carrying out the exact process in a real working environment'
  },
  {
    id: 'benefits_impact',
    pattern: /\b(benefit|advantage|impact|value|clean|green|saving|sustain|efficien|outcome|grow|reward|roi)\w*\b/i,
    composition: 'elevated wide environmental perspective showcasing positive real-world impact',
    cue: 'Depict the thriving real-world outcome and everyday setting transformed by the topic'
  },
  {
    id: 'storage_infrastructure',
    pattern: /\b(storage|battery|backup|hardware|architecture|system|server|grid|inverter|infrastructure|security|vault|modular|crawl)\w*\b/i,
    composition: 'focused isometric technical close-up highlighting interconnected system components',
    cue: 'Depict neatly arranged physical or structural system components illustrating how parts store or connect cleanly'
  },
  {
    id: 'comparison_analytics',
    pattern: /\b(compar|cost|pric|audit|metric|analy|benchmark|score|speed|vitals|latency|report|data|budget)\w*\b/i,
    composition: 'balanced overhead studio tabletop or split-composition perspective',
    cue: 'Use visual spatial contrast between elements cleanly without adding embedded text, numbers, or unreadable charts'
  },
  {
    id: 'strategy_planning',
    pattern: /\b(strateg|plan|roadmap|checklist|future|trend|framework|practice|guide|optimiz|link|cluster)\w*\b/i,
    composition: 'warm over-the-shoulder editorial workspace perspective',
    cue: 'Depict an organized editorial desk, architectural sketch, or mapped connection flow tailored to this subject'
  }
];

const FALLBACK_PERSPECTIVES = [
  'wide-angle environmental storytelling shot anchored in real-world setting',
  'three-quarter close-up detail shot highlighting core subject mechanisms',
  'overhead flat-lay editorial vignette arranging physical representations of key concepts',
  'eye-level documentary scene emphasizing practical application'
];

export function classifySectionVisualScene({ heading = '', contentText = '', sectionIndex = 0, usedArchetypes = new Set() }) {
  const combined = `${heading} ${contentText}`;
  for (const arch of SCENE_ARCHETYPES) {
    if (arch.pattern.test(combined) && !usedArchetypes.has(arch.id)) {
      return {
        archetypeId: arch.id,
        composition: arch.composition,
        cue: arch.cue
      };
    }
  }
  // If best matching archetype was already used on an earlier section, pick next distinct perspective
  const matched = SCENE_ARCHETYPES.find((a) => a.pattern.test(combined));
  const perspective = FALLBACK_PERSPECTIVES[Math.abs(sectionIndex) % FALLBACK_PERSPECTIVES.length];
  return {
    archetypeId: matched ? `${matched.id}_alt_${sectionIndex}` : `editorial_${sectionIndex}`,
    composition: perspective,
    cue: matched
      ? `${matched.cue}, framed from a distinctly different scene and focal subject`
      : 'Illustrate the specific tangible real-world scene described in this section without repeating generic clichés'
  };
}

/**
 * Build a cohesive yet uniquely contextualized prompt for the Featured Image using article title,
 * keyword focus, and introduction summary.
 */
export function buildFeaturedImagePrompt({ article = {} }) {
  const title = cleanMarkdownText(article.title || '');
  const keyword = cleanMarkdownText(article.primaryKeyword || '');
  const introExcerpt = summarizeContentExcerpt(article.introduction || '', 220);

  const parts = [
    'Modern editorial blog hero illustration in a clean, cohesive contemporary palette with crisp lighting and no embedded text or watermarks.',
    title ? `Article topic: "${title}".` : '',
    keyword ? `Primary theme: "${keyword}".` : '',
    introExcerpt ? `Core premise to visualize conceptually: ${introExcerpt}.` : '',
    'Composition: broad editorial wide-shot scene welcoming the reader into the main theme.'
  ];

  return parts.filter(Boolean).join(' ').slice(0, 1200);
}

/**
 * Build a distinct, section-specific image prompt using article topic, exact section heading,
 * section body + subsection content, visual scene classification, and sibling topic differentiation.
 */
export function buildSectionImagePrompt({
  article = {},
  section = {},
  sectionIndex = 0,
  usedArchetypes = new Set()
}) {
  const articleTitle = cleanMarkdownText(article.title || '');
  const keyword = cleanMarkdownText(article.primaryKeyword || '');
  const secHeading = cleanMarkdownText(section.heading || '');

  const subsectionNotes = Array.isArray(section.subsections)
    ? section.subsections
        .map((sub) => [cleanMarkdownText(sub.title), cleanMarkdownText(sub.content)].filter(Boolean).join(': '))
        .filter(Boolean)
        .join(' ')
    : '';

  const contentExcerpt = summarizeContentExcerpt(
    [section.content || '', subsectionNotes].filter(Boolean).join(' '),
    300
  );

  const scene = classifySectionVisualScene({
    heading: secHeading,
    contentText: contentExcerpt,
    sectionIndex,
    usedArchetypes
  });
  if (usedArchetypes && typeof usedArchetypes.add === 'function') {
    usedArchetypes.add(scene.archetypeId);
  }

  const allSections = [...(article.sections || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const siblingHeadings = allSections
    .filter((s) =>
      section._id && s._id
        ? String(s._id) !== String(section._id)
        : cleanMarkdownText(s.heading) !== secHeading
    )
    .map((s) => cleanMarkdownText(s.heading))
    .filter(Boolean)
    .slice(0, 4);

  const parts = [
    'Modern editorial article illustration sharing a cohesive clean visual style across the article, natural studio/daylight lighting, zero overlaid text, zero watermarks.',
    articleTitle ? `Article: "${articleTitle}"${keyword ? ` (${keyword})` : ''}.` : '',
    secHeading ? `Specific section concept to illustrate: "${secHeading}".` : '',
    contentExcerpt ? `Section context & specific details to depict visually: ${contentExcerpt}.` : '',
    `Visual direction & composition: ${scene.cue}; camera angle: ${scene.composition}.`,
    siblingHeadings.length > 0
      ? `Make this subject visually distinct from adjacent sections (${siblingHeadings.join('; ')}) by focusing strictly on this section's specific objects, actions, and setting.`
      : ''
  ];

  return parts.filter(Boolean).join(' ').slice(0, 1500);
}
