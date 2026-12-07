'use client';

function renderInline(text) {
  const parts = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\n]+\*)/g;
  let last = 0;
  let match;
  let key = 0;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) parts.push(text.slice(last, match.index));
    const token = match[0];
    if (token.startsWith('**')) {
      parts.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('`')) {
      parts.push(<code key={key++} style={{ padding: '1px 5px', borderRadius: 4, background: 'rgba(36,75,58,0.08)', fontSize: '0.92em' }}>{token.slice(1, -1)}</code>);
    } else {
      parts.push(<em key={key++}>{token.slice(1, -1)}</em>);
    }
    last = match.index + token.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

export function MarkdownText({ text }) {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (/^-{3,}$|^\*{3,}$/.test(line.trim())) {
      blocks.push(<hr key={blocks.length} style={{ border: 0, borderTop: '1px solid var(--line)', margin: '8px 0' }} />);
      i++;
      continue;
    }
    const heading = /^(#{1,4})\s+(.+)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const sizes = { 1: 16, 2: 15, 3: 14.5, 4: 14 };
      blocks.push(
        <div key={blocks.length} style={{ fontWeight: 700, fontSize: sizes[level], margin: blocks.length ? '10px 0 4px' : '0 0 4px' }}>
          {renderInline(heading[2])}
        </div>,
      );
      i++;
      continue;
    }
    if (/^\s*[-*•]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*•]\s+/, ''));
        i++;
      }
      blocks.push(
        <ul key={blocks.length} style={{ margin: '4px 0 6px', paddingLeft: 18 }}>
          {items.map((item, idx) => <li key={idx} style={{ margin: '2px 0' }}>{renderInline(item)}</li>)}
        </ul>,
      );
      continue;
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
        i++;
      }
      blocks.push(
        <ol key={blocks.length} style={{ margin: '4px 0 6px', paddingLeft: 20 }}>
          {items.map((item, idx) => <li key={idx} style={{ margin: '2px 0' }}>{renderInline(item)}</li>)}
        </ol>,
      );
      continue;
    }
    const para = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,4})\s+/.test(lines[i]) &&
      !/^\s*[-*•]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !/^-{3,}$|^\*{3,}$/.test(lines[i].trim())
    ) {
      para.push(lines[i]);
      i++;
    }
    blocks.push(
      <p key={blocks.length} style={{ margin: blocks.length ? '6px 0 0' : 0 }}>
        {para.map((pLine, idx) => (
          <span key={idx}>
            {idx > 0 && <br />}
            {renderInline(pLine)}
          </span>
        ))}
      </p>,
    );
  }
  return <>{blocks}</>;
}
