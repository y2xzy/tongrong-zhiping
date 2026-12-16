import React from 'react';

interface RichMessageBodyProps {
  text: string;
  className?: string;
}

function renderInlineSegments(line: string): React.ReactNode[] {
  // Handle **bold** and `code` cleanly without exposing raw markdown stars
  const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-[#1C2B25]">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={idx}
          className="rounded-md bg-[#F5F1E7] px-1.5 py-0.5 text-[13.5px] font-medium text-[#2B6E57]"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

/**
 * Renders Chinese teacher-friendly prose from plain text or LLM markdown cleanly without raw `###` / `**` / `-` clutter.
 */
export const RichMessageBody: React.FC<RichMessageBodyProps> = ({ text, className = '' }) => {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];

  let bulletBuffer: string[] = [];
  let orderedBuffer: Array<{ num: string; text: string }> = [];

  const flushBullets = (keyPrefix: string) => {
    if (bulletBuffer.length === 0) return;
    blocks.push(
      <ul key={`${keyPrefix}-ul`} className="space-y-1.5 pl-1 text-[15px] leading-relaxed text-[#1C2B25]">
        {bulletBuffer.map((item, i) => (
          <li key={i} className="flex items-start gap-2">
            <span className="mt-[9px] h-1.5 w-1.5 shrink-0 rounded-full bg-[#2B6E57]" aria-hidden="true" />
            <span className="min-w-0 flex-1">{renderInlineSegments(item)}</span>
          </li>
        ))}
      </ul>
    );
    bulletBuffer = [];
  };

  const flushOrdered = (keyPrefix: string) => {
    if (orderedBuffer.length === 0) return;
    blocks.push(
      <ol key={`${keyPrefix}-ol`} className="space-y-1.5 pl-0.5 text-[15px] leading-relaxed text-[#1C2B25]">
        {orderedBuffer.map((item, i) => (
          <li key={i} className="flex items-start gap-2">
            <span className="tabular-nums mt-0.5 inline-flex h-5 min-w-5 px-1 shrink-0 items-center justify-center rounded-md bg-[#E5F2EC] text-[12px] font-bold text-[#2B6E57]">
              {item.num}
            </span>
            <span className="min-w-0 flex-1">{renderInlineSegments(item.text)}</span>
          </li>
        ))}
      </ol>
    );
    orderedBuffer = [];
  };

  lines.forEach((rawLine, idx) => {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushBullets(`b-${idx}`);
      flushOrdered(`o-${idx}`);
      return;
    }

    if (/^---+$/.test(trimmed)) {
      flushBullets(`b-${idx}`);
      flushOrdered(`o-${idx}`);
      blocks.push(<hr key={`hr-${idx}`} className="border-[rgba(28,43,37,0.08)]" />);
      return;
    }

    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      flushBullets(`b-${idx}`);
      flushOrdered(`o-${idx}`);
      blocks.push(
        <div key={`h-${idx}`} className="pt-1 text-[15px] font-bold text-[#2B6E57]">
          {renderInlineSegments(headingMatch[2])}
        </div>
      );
      return;
    }

    const chineseSectionMatch = trimmed.match(/^([一二三四五六]、.+)$/);
    if (chineseSectionMatch && chineseSectionMatch[1].length <= 28) {
      flushBullets(`b-${idx}`);
      flushOrdered(`o-${idx}`);
      blocks.push(
        <div key={`ch-${idx}`} className="pt-1 text-[15px] font-bold text-[#2B6E57]">
          {renderInlineSegments(chineseSectionMatch[1])}
        </div>
      );
      return;
    }

    const quoteMatch = trimmed.match(/^>\s+(.+)$/);
    if (quoteMatch) {
      flushBullets(`b-${idx}`);
      flushOrdered(`o-${idx}`);
      blocks.push(
        <blockquote
          key={`q-${idx}`}
          className="border-l-2 border-[#C96432] bg-[#FCF0E8]/60 px-3 py-1.5 text-[14.5px] text-[#53635C] rounded-r-lg"
        >
          {renderInlineSegments(quoteMatch[1])}
        </blockquote>
      );
      return;
    }

    const bulletMatch = trimmed.match(/^[-*•]\s+(.+)$/);
    if (bulletMatch) {
      flushOrdered(`o-${idx}`);
      bulletBuffer.push(bulletMatch[1]);
      return;
    }

    const orderedMatch = trimmed.match(/^(\d+)(?:[.)]\s+|[)、]\s*)(.+)$/);
    if (orderedMatch) {
      flushBullets(`b-${idx}`);
      orderedBuffer.push({ num: orderedMatch[1], text: orderedMatch[2] });
      return;
    }

    flushBullets(`b-${idx}`);
    flushOrdered(`o-${idx}`);
    blocks.push(
      <p key={`p-${idx}`} className="text-[15.5px] leading-relaxed text-[#1C2B25]">
        {renderInlineSegments(trimmed)}
      </p>
    );
  });

  flushBullets('end');
  flushOrdered('end');

  return <div className={`space-y-2.5 ${className}`}>{blocks}</div>;
};
