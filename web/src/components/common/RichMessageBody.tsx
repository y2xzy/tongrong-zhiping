import React from 'react';

interface RichMessageBodyProps {
  text: string;
  className?: string;
}

type ContentBlock =
  | { type: 'paragraph'; text: string }
  | { type: 'bullets'; items: string[] }
  | { type: 'ordered'; items: Array<{ num: string; text: string }> }
  | { type: 'code'; code: string }
  | { type: 'rule' };

function renderInlineSegments(line: string): React.ReactNode[] {
  const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-ink">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={idx}
          className="rounded-lg bg-brand-soft px-1.5 py-0.5 text-[13px] font-medium text-brand"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function parseContentBlocks(text: string): ContentBlock[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: ContentBlock[] = [];
  let paragraphLines: string[] = [];
  let bullets: string[] = [];
  let ordered: Array<{ num: string; text: string }> = [];

  const flushParagraph = () => {
    if (paragraphLines.length === 0) return;
    blocks.push({ type: 'paragraph', text: paragraphLines.join(' ') });
    paragraphLines = [];
  };
  const flushBullets = () => {
    if (bullets.length === 0) return;
    blocks.push({ type: 'bullets', items: bullets });
    bullets = [];
  };
  const flushOrdered = () => {
    if (ordered.length === 0) return;
    blocks.push({ type: 'ordered', items: ordered });
    ordered = [];
  };
  const flushAll = () => {
    flushParagraph();
    flushBullets();
    flushOrdered();
  };

  for (let idx = 0; idx < lines.length; idx += 1) {
    const fenceMatch = lines[idx].trim().match(/^```([\w-]*)\s*$/);
    if (fenceMatch) {
      flushAll();
      const codeLines: string[] = [];
      while (idx + 1 < lines.length && !/^\s*```\s*$/.test(lines[idx + 1])) {
        idx += 1;
        codeLines.push(lines[idx]);
      }
      if (idx + 1 < lines.length) idx += 1;
      blocks.push({ type: 'code', code: codeLines.join('\n') });
      continue;
    }

    const trimmed = lines[idx].trim();
    if (!trimmed) {
      flushAll();
      continue;
    }

    if (/^---+$/.test(trimmed)) {
      flushAll();
      blocks.push({ type: 'rule' });
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      flushAll();
      paragraphLines.push(headingMatch[2]);
      flushParagraph();
      continue;
    }

    const chineseSectionMatch = trimmed.match(/^([一二三四五六]、.+)$/);
    if (chineseSectionMatch && chineseSectionMatch[1].length <= 28) {
      flushAll();
      paragraphLines.push(chineseSectionMatch[1]);
      flushParagraph();
      continue;
    }

    const quoteMatch = trimmed.match(/^>\s*(.*)$/);
    if (quoteMatch) {
      flushAll();
      paragraphLines.push(quoteMatch[1]);
      flushParagraph();
      continue;
    }

    const bulletMatch = trimmed.match(/^[-*•]\s+(.+)$/);
    if (bulletMatch) {
      flushParagraph();
      flushOrdered();
      bullets.push(bulletMatch[1]);
      continue;
    }

    const orderedMatch = trimmed.match(/^(\d+)(?:[.)]\s+|[)、]\s*)(.+)$/);
    if (orderedMatch) {
      flushParagraph();
      flushBullets();
      ordered.push({ num: orderedMatch[1], text: orderedMatch[2] });
      continue;
    }

    flushBullets();
    flushOrdered();
    paragraphLines.push(trimmed);
  }

  flushAll();
  return blocks;
}

export const RichMessageBody: React.FC<RichMessageBodyProps> = ({ text, className = '' }) => {
  const blocks = parseContentBlocks(text);

  return (
    <div className={`space-y-2 text-[16px] leading-[1.75] text-ink ${className}`}>
      {blocks.map((block, idx) => {
        if (block.type === 'paragraph') {
          return <p key={idx}>{renderInlineSegments(block.text)}</p>;
        }
        if (block.type === 'bullets') {
          return (
            <ul key={idx} className="space-y-1 pl-5">
              {block.items.map((item, itemIdx) => (
                <li key={itemIdx} className="list-disc">
                  {renderInlineSegments(item)}
                </li>
              ))}
            </ul>
          );
        }
        if (block.type === 'ordered') {
          return (
            <ol key={idx} className="space-y-1 pl-5">
              {block.items.map((item, itemIdx) => (
                <li key={itemIdx} className="list-decimal">
                  {renderInlineSegments(item.text)}
                </li>
              ))}
            </ol>
          );
        }
        if (block.type === 'code') {
          return (
            <pre
              key={idx}
              className="overflow-x-auto rounded-xl border border-line bg-paper p-4 text-[13px] font-normal leading-[1.75] text-ink"
            >
              <code>{block.code}</code>
            </pre>
          );
        }
        return <hr key={idx} className="border-line" />;
      })}
    </div>
  );
};
