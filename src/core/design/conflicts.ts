import { chapterIdProblem, codeKinds, hasConflictMarkers, normalize } from './format.ts';

// git conflict markers in a chapter: the two sides, so the user can take "mine", "the merged-in one", or merge by
// hand (both sides one after the other, the markers taken out). Markers shown inside a code block or a comment do not
// count, as everywhere else (hasConflictMarkers). LUDYN never runs git add, git merge --continue or anything like it.

export interface ConflictSides {
  /** The text with every conflict replaced by its first side (`<<<<<<<` to `=======`): "你這邊". */
  ours: string;
  /** The text with every conflict replaced by its second side (`=======` to `>>>>>>>`): "合併進來的". */
  theirs: string;
  /** For "我來合併": each conflict replaced by both sides, mine first, the markers taken out. */
  both: string;
  /** How many conflicts the text has. */
  count: number;
}

const startMark = (line: string) => line.startsWith('<<<<<<<');
const baseMark = (line: string) => line.startsWith('|||||||');
const middleMark = (line: string) => line === '=======' || line.startsWith('======= ');
const endMark = (line: string) => line.startsWith('>>>>>>>');

/**
 * The two sides of every conflict, each line kept with its own line ending (CRLF stays CRLF). A diff3 base section
 * (`|||||||` to `=======`) is in neither side. Null when the text has no conflict, or when the markers do not make
 * whole conflicts (a start without its middle or end, a middle or an end on its own): then LUDYN does not guess.
 */
export function splitConflict(text: string): ConflictSides | null {
  const lines = text.split(/(?<=\n)/);
  const bare = lines.map((line) => line.replace(/\r?\n$/, ''));
  const kinds = codeKinds(normalize(text).split('\n'));
  const ours: string[] = [];
  const theirs: string[] = [];
  const both: string[] = [];
  let part: 'out' | 'ours' | 'base' | 'theirs' = 'out';
  let mine: string[] = [];
  let other: string[] = [];
  let count = 0;
  for (const [index, line] of lines.entries()) {
    const plain = bare[index]!;
    const marker = kinds[index] === null;
    if (part === 'out') {
      if (marker && startMark(plain)) {
        part = 'ours';
        mine = [];
        other = [];
        continue;
      }
      if (marker && (middleMark(plain) || endMark(plain) || baseMark(plain))) return null;
      ours.push(line);
      theirs.push(line);
      both.push(line);
      continue;
    }
    if (startMark(plain)) return null; // a conflict inside a conflict: not guessed
    if (part === 'ours' && baseMark(plain)) {
      part = 'base';
      continue;
    }
    if ((part === 'ours' || part === 'base') && middleMark(plain)) {
      part = 'theirs';
      continue;
    }
    if (part === 'theirs' && endMark(plain)) {
      ours.push(...mine);
      theirs.push(...other);
      both.push(...mine, ...withEnding(mine, other));
      count += 1;
      part = 'out';
      continue;
    }
    if (part === 'ours') mine.push(line);
    else if (part === 'theirs') other.push(line);
  }
  if (part !== 'out' || count === 0) return null;
  const sides = { ours: ours.join(''), theirs: theirs.join(''), both: both.join(''), count };
  // Not skewed by an unclosed fence in a side: if any side still has a start or end marker that is not inside a closed
  // code block or comment, the markers were misread somewhere; it is not guessed.
  if (markersLeft(sides.ours) || markersLeft(sides.theirs) || markersLeft(sides.both)) return null;
  return sides;
}

/**
 * The strict check: a line starting with `<<<<<<<` or `>>>>>>>` that is not inside a code block or comment that is
 * both opened and closed. An unclosed fence or comment does not excuse it. (`=======` alone is not looked at here:
 * under a line of text it is a Markdown heading.)
 */
export function markersLeft(text: string): boolean {
  const lines = normalize(text).split('\n');
  const excused = closedCodeOrComment(lines);
  return lines.some((line, index) => !excused[index] && (line.startsWith('<<<<<<<') || line.startsWith('>>>>>>>')));
}

/** Which lines are inside a code block or comment that is opened and closed (an unclosed one excuses nothing). */
function closedCodeOrComment(lines: string[]): boolean[] {
  const kinds = codeKinds(lines);
  const excused = kinds.map(() => false);
  let start = 0;
  while (start < lines.length) {
    const kind = kinds[start];
    if (kind !== 'fence' && kind !== 'comment') {
      start += 1;
      continue;
    }
    let end = start;
    while (end + 1 < lines.length && kinds[end + 1] === kind) end += 1;
    const last = lines[end]!;
    const closed = kind === 'fence' ? end > start && /^ {0,3}(`{3,}|~{3,})\s*$/.test(last) : last.includes('-->');
    if (closed) for (let index = start; index <= end; index += 1) excused[index] = true;
    start = end + 1;
  }
  return excused;
}

/**
 * Whether a text can be written back as this chapter, and if not, the existing code why: no conflict marker left
 * (the lenient check and the strict one), and exactly one chapter key, outside closed code and comments, naming this
 * chapter (two front matters, from "keep both" on a conflict in the front matter, is refused). The conflict route
 * marks each side with this, and settling uses it: one judgement, not two.
 */
export function settleProblem(text: string, chapterId: string): 'conflict_markers' | 'invalid_text' | null {
  if (hasConflictMarkers(text) || markersLeft(text)) return 'conflict_markers';
  // The same id check as saving: only the front matter counts; a second front matter is refused.
  return chapterIdProblem(text, chapterId) ? 'invalid_text' : null;
}

/**
 * The text to write, in the file's own line endings: a line that is also in the file keeps the ending it has there; a
 * new line gets the file's own (the first line's). So a side, which already keeps its endings, is written byte for
 * byte, and a hand merge typed with other endings does not change the file's.
 */
export function inFileEndings(text: string, diskText: string): string {
  const diskLines = diskText.split(/(?<=\n)/);
  const endingOf = new Map<string, string>();
  for (const line of diskLines) {
    const bare = line.replace(/\r?\n$/, '');
    if (!endingOf.has(bare)) endingOf.set(bare, line.slice(bare.length));
  }
  const own = /\r\n/.test(diskLines[0] ?? '') ? '\r\n' : '\n';
  return text
    .split(/(?<=\n)/)
    .map((line) => {
      const bare = line.replace(/\r?\n$/, '');
      const ending = line.slice(bare.length);
      if (ending === '') return line; // the last line without an ending stays so
      const kept = endingOf.get(bare);
      return bare + (kept !== undefined && kept !== '' ? kept : own);
    })
    .join('');
}

/** Joining mine and the other side: if mine's last line has no line ending, the other side starts on a new line. */
function withEnding(mine: string[], other: string[]): string[] {
  const last = mine[mine.length - 1];
  if (last === undefined || /\n$/.test(last) || other.length === 0) return other;
  const ending = other.find((line) => /\r\n$/.test(line)) ? '\r\n' : '\n';
  return [ending, ...other];
}
