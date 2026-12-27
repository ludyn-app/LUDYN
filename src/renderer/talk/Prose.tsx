import type { ReactNode } from 'react';

// A member's words as they were meant: headings, lists, `code` and **bold**. Everything else keeps its own line breaks.

function inline(text: string): ReactNode[] {
  return text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/).map((part, at) => {
    if (part.startsWith('`') && part.length > 2) return <code key={at}>{part.slice(1, -1)}</code>;
    if (part.startsWith('**') && part.length > 4) return <strong key={at}>{part.slice(2, -2)}</strong>;
    return part;
  });
}

const HEADING = /^#{1,6}\s+(.*)$/;
const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBERED = /^\s*(\d+)[.)、]\s+(.*)$/;
const plain = (line: string) => line.trim() !== '' && !HEADING.test(line) && !BULLET.test(line) && !NUMBERED.test(line);

export function Prose({ text }: { text: string }) {
  const out: ReactNode[] = [];
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let at = 0;
  while (at < lines.length) {
    const line = lines[at]!;
    const start = at;
    const heading = HEADING.exec(line);
    if (heading) {
      out.push(<h4 key={start}>{inline(heading[1]!)}</h4>);
      at += 1;
    } else if (BULLET.test(line) || NUMBERED.test(line)) {
      const kind = BULLET.test(line) ? BULLET : NUMBERED;
      const items: ReactNode[] = [];
      while (at < lines.length && kind.test(lines[at]!)) {
        items.push(<li key={at}>{inline(kind.exec(lines[at]!)!.at(-1)!)}</li>);
        at += 1;
      }
      out.push(
        kind === BULLET ? (
          <ul key={start}>{items}</ul>
        ) : (
          <ol key={start} start={Number(NUMBERED.exec(line)![1])}>
            {items}
          </ol>
        ),
      );
    } else if (plain(line)) {
      while (at < lines.length && plain(lines[at]!)) at += 1;
      out.push(<p key={start}>{inline(lines.slice(start, at).join('\n'))}</p>);
    } else at += 1;
  }
  return <div className="prose">{out}</div>;
}
