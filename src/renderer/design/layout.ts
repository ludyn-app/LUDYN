// The design doc page's columns. "Content width" is the page's own width: the crew column is not shown on this page,
// and LUDYN has no side rail.

/** From this content width, three columns side by side. */
export const THREE_COLUMNS = 960;
/** From this content width, the chapter list stays beside the text. */
export const TWO_COLUMNS = 640;
/** From this content width, the waiting items can sit beside the text; narrower, they take the whole area. */
export const TODO_BESIDE = 760;
/** With something waiting, the chapter list folds under this content width (1100). */
export const LIST_FOLDS_WITH_TODO = 1100;
export const LEFT_THREE = 210;
export const LEFT_TWO = 190;
export const RIGHT_WIDTH = 320;
/** The right column folded to a thin edge when nothing is waiting (it cannot be pressed). */
export const EDGE_WIDTH = 14;
/** Chapter rows (name on one line, its marks on the next). */
export const CHAPTER_ROW = 44;
/** The widest a line of text runs in read mode. */
export const LINE_MAX = 720;

export function columnsFor(contentWidth: number): 1 | 2 | 3 {
  return contentWidth >= THREE_COLUMNS ? 3 : contentWidth >= TWO_COLUMNS ? 2 : 1;
}

/** One block of a chapter's text in read mode: a heading (##, ###…) or a paragraph (lines up to a blank line). */
export type Block = { kind: 'heading'; text: string; level: number } | { kind: 'paragraph'; text: string };

/**
 * The text a member reads, as blocks for read mode. The title line (# …) is left out (it is in the head). Code fences
 * and comments are kept as paragraphs as they are, never read as headings.
 */
export function blocksOf(text: string): Block[] {
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  let fence: string | null = null;
  let titleSeen = false;
  const flush = () => {
    if (paragraph.length > 0) blocks.push({ kind: 'paragraph', text: paragraph.join('\n') });
    paragraph = [];
  };
  for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw;
    if (fence !== null) {
      paragraph.push(line);
      if (line.trim().startsWith(fence)) fence = null;
      continue;
    }
    const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (opening) {
      paragraph.push(line);
      fence = opening[1]!;
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      if (heading[1]!.length === 1 && !titleSeen) {
        titleSeen = true;
        continue;
      }
      blocks.push({ kind: 'heading', text: heading[2]!.trim(), level: heading[1]!.length });
      continue;
    }
    if (line.trim() === '') {
      flush();
      continue;
    }
    paragraph.push(line);
  }
  flush();
  return blocks;
}
