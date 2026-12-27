// How the redraft page lays out a member's redraft: the chapter in order, the lines no change touched as they are, and
// every change as one numbered block. Pure functions, so the window and the unit tests read the same thing.

/** Content widths. */
export const WHY_BESIDE = 760;
export const PAIR_FROM = 700;
export const THREE_FROM = 900;
export const WHY_WIDTH = 300;
/** A quoted answer is cut to this many characters (回答前 40 字). */
export const ANSWER_SHOWN = 40;

export type DiffLine = { op: 'same' | 'add' | 'del'; line: string };
export type RedraftBlock =
  | { kind: 'heading'; text: string; level: number }
  | { kind: 'text'; text: string }
  | { kind: 'change'; n: number; gone: string[]; added: string[]; under: string | null };

const headingOf = (line: string) => /^(#{1,6})\s+(.*)$/.exec(line.trim());

/**
 * The chapter as blocks: headings, paragraphs of unchanged lines, and each run of changed lines as one change. A change
 * that only adds lines right under a heading the member named in an addition says so ("在「…」底下加一段"); LUDYN only
 * knows that from the heading, not which of the member's changes it was.
 */
export function redraftBlocks(diff: DiffLine[], additions: string[]): RedraftBlock[] {
  const blocks: RedraftBlock[] = [];
  const named = new Set(additions.map((heading) => heading.replace(/^#+\s*/, '').trim()));
  let paragraph: string[] = [];
  let lastHeading: string | null = null;
  let change: { gone: string[]; added: string[] } | null = null;
  let count = 0;
  const endParagraph = () => {
    if (paragraph.length > 0) blocks.push({ kind: 'text', text: paragraph.join('\n') });
    paragraph = [];
  };
  const endChange = () => {
    if (!change) return;
    count += 1;
    const under = change.gone.length === 0 && lastHeading !== null && named.has(lastHeading) ? lastHeading : null;
    blocks.push({ kind: 'change', n: count, gone: trimBlank(change.gone), added: trimBlank(change.added), under });
    change = null;
  };
  for (const line of diff) {
    if (line.op === 'same') {
      endChange();
      const heading = headingOf(line.line);
      if (heading) {
        endParagraph();
        lastHeading = heading[2]!.trim();
        blocks.push({ kind: 'heading', text: lastHeading, level: heading[1]!.length });
      } else if (line.line.trim() === '') endParagraph();
      else paragraph.push(line.line);
      continue;
    }
    endParagraph();
    change ??= { gone: [], added: [] };
    (line.op === 'del' ? change.gone : change.added).push(line.line);
  }
  endChange();
  endParagraph();
  return blocks;
}

/** Blank lines at the start and end of a change are not shown (a "＋" on an empty line says nothing); blank lines
 *  between its paragraphs stay. A change of blank lines only is shown as it is. */
function trimBlank(lines: string[]): string[] {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start]!.trim() === '') start += 1;
  while (end > start && lines[end - 1]!.trim() === '') end -= 1;
  return start === end ? lines : lines.slice(start, end);
}

/** An answer as the basis line shows it: at most 40 characters, with an ellipsis when cut. */
export function shortAnswer(answer: string): string {
  const characters = [...answer.replace(/\s+/g, ' ').trim()];
  return characters.length > ANSWER_SHOWN ? `${characters.slice(0, ANSWER_SHOWN).join('')}…` : characters.join('');
}
