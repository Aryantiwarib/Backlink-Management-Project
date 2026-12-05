function cleanMarkdown(input) {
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

function summarizeText(raw, maxLen = 240) {
  const clean = cleanMarkdown(raw);
  if (!clean || clean.length <= maxLen) return clean;
  const slice = clean.slice(0, maxLen);
  const breakIdx = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf(' '));
  return (breakIdx > 80 ? slice.slice(0, breakIdx) : slice).trim();
}

const ARCHETYPES = [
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
    cue: 'Use visual spatial contrast between elements cleanly without adding embedded text or unreadable numbers'
  },
  {
    id: 'strategy_planning',
    pattern: /\b(strateg|plan|roadmap|checklist|future|trend|framework|practice|guide|optimiz|link|cluster)\w*\b/i,
    composition: 'warm over-the-shoulder editorial workspace perspective',
    cue: 'Depict an organized editorial desk, architectural sketch, or mapped connection flow tailored to this subject'
  }
];

const FALLBACKS = [
  'wide-angle environmental storytelling shot anchored in real-world setting',
  'three-quarter close-up detail shot highlighting core subject mechanisms',
  'overhead flat-lay editorial vignette arranging physical representations of key concepts',
  'eye-level documentary scene emphasizing practical application'
];

export function buildFeaturedImagePromptClient({ title = '', primaryKeyword = '', introduction = '' }) {
  const cleanTitle = cleanMarkdown(title);
  const cleanKw = cleanMarkdown(primaryKeyword);
  const intro = summarizeText(introduction, 200);
  return [
    'Modern editorial blog hero illustration in a clean, cohesive contemporary palette with crisp lighting and no embedded text or watermarks.',
    cleanTitle ? `Article topic: "${cleanTitle}".` : '',
    cleanKw ? `Primary theme: "${cleanKw}".` : '',
    intro ? `Core premise to visualize conceptually: ${intro}.` : '',
    'Composition: broad editorial wide-shot scene welcoming the reader into the main theme.'
  ]
    .filter(Boolean)
    .join(' ');
}

export function buildSectionImagePromptClient({
  title = '',
  primaryKeyword = '',
  section = {},
  sectionIndex = 0,
  allSections = []
}) {
  const cleanTitle = cleanMarkdown(title);
  const cleanKw = cleanMarkdown(primaryKeyword);
  const heading = cleanMarkdown(section.heading || '');
  const subText = (section.subsections || [])
    .map((s) => [cleanMarkdown(s.title), cleanMarkdown(s.content)].filter(Boolean).join(': '))
    .filter(Boolean)
    .join(' ');
  const excerpt = summarizeText([section.content || '', subText].filter(Boolean).join(' '), 260);
  const combined = `${heading} ${excerpt}`;
  const matched = ARCHETYPES.find((a) => a.pattern.test(combined));
  const composition =
    matched?.composition || FALLBACKS[Math.abs(sectionIndex) % FALLBACKS.length];
  const cue =
    matched?.cue ||
    'Illustrate the specific tangible real-world scene described in this section without generic stock repetition';

  const siblings = allSections
    .filter((s, idx) =>
      section._id && s._id ? String(s._id) !== String(section._id) : idx !== sectionIndex
    )
    .map((s) => cleanMarkdown(s.heading))
    .filter(Boolean)
    .slice(0, 4);

  return [
    'Modern editorial article illustration sharing a cohesive clean visual style across the article, natural lighting, zero overlaid text or watermarks.',
    cleanTitle ? `Article: "${cleanTitle}"${cleanKw ? ` (${cleanKw})` : ''}.` : '',
    heading ? `Specific section concept to illustrate: "${heading}".` : '',
    excerpt ? `Section context & specific details to depict visually: ${excerpt}.` : '',
    `Visual direction & composition: ${cue}; camera angle: ${composition}.`,
    siblings.length > 0
      ? `Make this subject visually distinct from adjacent sections (${siblings.join('; ')}) by focusing strictly on this section's specific objects, actions, and setting.`
      : ''
  ]
    .filter(Boolean)
    .join(' ');
}
