import React from 'react';
import { sanitizeSafeHttpUrl } from '../../utils/urlSanitizer';

function renderInlineTokens(text, keyPrefix) {
  const parts = String(text || '').split(/(\[[^\]]+\]\([^)]+\)|\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    const key = `${keyPrefix}-${idx}`;
    if (part.startsWith('[') && part.endsWith(')')) {
      const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part);
      if (linkMatch) {
        const [, label, rawHref] = linkMatch;
        const safeHref = sanitizeSafeHttpUrl(rawHref);
        if (!safeHref) {
          return <React.Fragment key={key}>{label}</React.Fragment>;
        }
        return (
          <a
            key={key}
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            className="text-slate-900 underline decoration-slate-400 hover:text-slate-700"
          >
            {label}
          </a>
        );
      }
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={key} className="font-semibold text-slate-900">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      return (
        <em key={key} className="italic">
          {part.slice(1, -1)}
        </em>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={key}
          className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-900 font-mono text-[0.9em]"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={key}>{part}</React.Fragment>;
  });
}

/**
 * Parses lightweight Markdown-formatted article prose into structured paragraphs,
 * subheadings, bullet/numbered lists, and blockquotes with clean white-paper contrast.
 */
export function parseArticleProseBlocks(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    // Markdown heading
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      blocks.push({
        type: 'heading',
        level: headingMatch[1].length,
        text: headingMatch[2].trim()
      });
      i += 1;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({
        type: 'quote',
        text: quoteLines.join(' ').trim()
      });
      continue;
    }

    // Unordered list
    if (/^[-*•]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*•]\s+/, '').trim());
        i += 1;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, '').trim());
        i += 1;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    // Regular paragraph (consume consecutive non-special lines until blank line or block start)
    const paraLines = [];
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (
        !cur ||
        /^(#{1,4})\s+/.test(cur) ||
        cur.startsWith('>') ||
        /^[-*•]\s+/.test(cur) ||
        /^\d+\.\s+/.test(cur)
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({
        type: 'paragraph',
        text: paraLines.join(' ')
      });
    }
  }

  return blocks;
}

export const FormattedProse = ({ text, className = '' }) => {
  const blocks = parseArticleProseBlocks(text);
  if (blocks.length === 0) return null;

  return (
    <div className={`space-y-4 ${className}`}>
      {blocks.map((block, idx) => {
        if (block.type === 'heading') {
          const headingSize =
            block.level <= 2
              ? 'text-xl font-bold text-slate-900 pt-2'
              : 'text-lg font-semibold text-slate-900 pt-1';
          return (
            <h4 key={idx} className={headingSize}>
              {renderInlineTokens(block.text, `h-${idx}`)}
            </h4>
          );
        }

        if (block.type === 'quote') {
          return (
            <blockquote
              key={idx}
              className="border-l-4 border-slate-400 bg-slate-50 px-5 py-3.5 rounded-r-lg text-slate-700 italic leading-relaxed"
            >
              {renderInlineTokens(block.text, `q-${idx}`)}
            </blockquote>
          );
        }

        if (block.type === 'ul') {
          return (
            <ul key={idx} className="list-disc pl-6 space-y-2 text-slate-800 leading-[1.75]">
              {block.items.map((item, itemIdx) => (
                <li key={itemIdx}>{renderInlineTokens(item, `ul-${idx}-${itemIdx}`)}</li>
              ))}
            </ul>
          );
        }

        if (block.type === 'ol') {
          return (
            <ol key={idx} className="list-decimal pl-6 space-y-2 text-slate-800 leading-[1.75]">
              {block.items.map((item, itemIdx) => (
                <li key={itemIdx}>{renderInlineTokens(item, `ol-${idx}-${itemIdx}`)}</li>
              ))}
            </ol>
          );
        }

        return (
          <p key={idx} className="text-[16.5px] sm:text-[17px] text-slate-800 leading-[1.78]">
            {renderInlineTokens(block.text, `p-${idx}`)}
          </p>
        );
      })}
    </div>
  );
};
