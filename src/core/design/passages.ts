import { codeKinds, endsInsideOpenBlock, normalize, readableText, sha256, splitFrontMatter, styleOf } from './format.ts';

// How a passage of a chapter is found again: no marks in the text. A start link or a question keeps the chapter id,
// the heading path (a list: ["核心循環", "失敗時"]), and the passage's text and hash at that time. Finding it later is text
// matching, so it never guesses:
// 1. the same text in the chapter's accepted version now, ignoring white space and line breaks: unchanged (also when
//    it moved under another heading); a short passage only counts under its own heading (see SHORT_PASSAGE);
// 2. not there, but the same heading path is: changed (with what is under that heading now);
// 3. neither: not found (the text at the time is still shown);
// 4. the chapter deleted: chapter deleted (a restored chapter has the same id, so its links come back by themselves).

/** Where a passage stands now. */
export type PassageState = 'unchanged' | 'changed' | 'not_found' | 'chapter_deleted';

/** Between the headings of a path, as the screen shows it. Only for showing: paths are kept as lists. */
export const PATH_MARK = ' › ';

/**
 * A passage shorter than this many characters (white space not counted) is too common to be found "anywhere in the
 * chapter": "是。" or "3 次" can be in many places. It counts as unchanged only when it is found under its own heading
 * (the same heading path); moved elsewhere, it is judged by its heading (d). 20 is about one short sentence in
 * Chinese, the length below which examples went wrong.
 */
export const SHORT_PASSAGE = 20;

/**
 * The text compared: every white space taken out (spaces, full-width spaces, tabs, line breaks), so that a passage
 * re-wrapped or re-spaced is the same passage. Taking white space out rather than folding it, because Chinese text has
 * no spaces between words and a line break inside a sentence is not a space.
 */
export const comparable = (text: string) => text.replace(/\s+/gu, '');

/** The hash kept with a link: of the comparable text, so it does not change with white space either. */
export const passageHash = (passage: string) => sha256(comparable(passage));

interface Heading {
  line: number;
  level: number;
  path: string[];
  /** The level of the first heading of its path: 1 when the path starts at the chapter's title. */
  rootLevel: number;
}

/** An ATX heading line ("## 失敗時", up to three spaces before it, closing #s allowed), or null. */
function headingOf(line: string): { level: number; text: string } | null {
  const match = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
  if (!match || match[2]!.trim() === '') return null;
  return { level: match[1]!.length, text: match[2]!.trim() };
}

/** Every heading of the readable text (not in code blocks or comments), each with its path from the top. */
function headings(lines: string[]): Heading[] {
  const kinds = codeKinds(lines);
  const out: Heading[] = [];
  const stack: Array<{ level: number; text: string }> = [];
  lines.forEach((line, index) => {
    if (kinds[index] !== null) return;
    const found = headingOf(line);
    if (!found) return;
    while (stack.length > 0 && stack[stack.length - 1]!.level >= found.level) stack.pop();
    stack.push(found);
    out.push({ line: index, level: found.level, path: stack.map((one) => one.text), rootLevel: stack[0]!.level });
  });
  return out;
}

/** The line index after the heading where its section ends (the next heading of the same or a higher level). */
function sectionEnd(lines: string[], all: Heading[], heading: Heading): number {
  const next = all.find((one) => one.line > heading.line && one.level <= heading.level);
  return next ? next.line : lines.length;
}

/** The lines under a heading, up to the next heading of the same or a higher level. */
function sectionOf(lines: string[], all: Heading[], heading: Heading): string {
  return lines.slice(heading.line + 1, sectionEnd(lines, all, heading)).join('\n').trim();
}

const samePath = (a: string[], b: string[]) => a.length === b.length && a.every((part, index) => comparable(part) === comparable(b[index]!));

/**
 * The line each character of the comparable text comes from: lines[i] covers comparable positions
 * [starts[i], starts[i + 1]). Used to find the line where a passage begins, also in the middle of a line.
 */
function lineStarts(lines: string[]): number[] {
  const starts: number[] = [];
  let at = 0;
  for (const line of lines) {
    starts.push(at);
    at += comparable(line).length;
  }
  starts.push(at);
  return starts;
}

/** The line where the comparable position `at` is (the last line starting at or before it that has text there). */
function lineAt(starts: number[], at: number): number {
  let line = 0;
  for (let index = 0; index < starts.length - 1; index += 1) if (starts[index]! <= at && starts[index + 1]! > at) line = index;
  return line;
}

/**
 * The heading path of the first place `passage` is found in `chapterText` ([] when it is not under any heading): the
 * nearest heading above the line where the passage begins, whether it begins at the start of a line or in the middle
 * of one.
 */
export function headingPathOf(chapterText: string, passage: string): string[] {
  const lines = readableText(chapterText).split('\n');
  const wanted = comparable(passage);
  if (wanted === '') return [];
  const at = comparable(lines.join('\n')).indexOf(wanted);
  if (at < 0) return [];
  const line = lineAt(lineStarts(lines), at);
  const owner = [...headings(lines)].reverse().find((one) => one.line <= line);
  return owner ? owner.path : [];
}

/** A heading path kept by an older build as one string joined with " › ", or a list. */
export function pathList(kept: string | string[]): string[] {
  if (Array.isArray(kept)) return kept;
  return kept.split('›').map((part) => part.trim()).filter((part) => part !== '');
}

/**
 * Where a kept passage stands in the chapter's accepted text now. `chapterText` is null when the chapter is deleted.
 * `now` is what is under the same heading now, for "changed". Heading paths are compared part by part, ignoring white
 * space (a heading whose own text has "›" in it is one part, d); the chapter's title (a level-1 heading at the top of
 * the path) is not compared when the exact path is not there, so renaming a chapter keeps its links.
 */
export function locatePassage(chapterText: string | null, link: { headingPath: string[]; passage: string }): { state: PassageState; now?: string } {
  if (chapterText === null) return { state: 'chapter_deleted' };
  const readable = readableText(chapterText);
  const lines = readable.split('\n');
  const all = headings(lines);
  const path = link.headingPath;
  const found =
    path.length === 0
      ? undefined
      : (all.find((heading) => samePath(heading.path, path)) ??
        all.find((heading) => heading.rootLevel === 1 && heading.path.length === path.length && samePath(heading.path.slice(1), path.slice(1))));
  const wanted = comparable(link.passage);
  if (wanted !== '') {
    // A short passage counts as unchanged only under its own heading; a longer one anywhere in the chapter.
    const where = wanted.length < SHORT_PASSAGE ? (found ? lines.slice(found.line + 1, sectionEnd(lines, all, found)).join('\n') : path.length === 0 ? readable : '') : readable;
    if (comparable(where).includes(wanted)) return { state: 'unchanged' };
  }
  return found ? { state: 'changed', now: sectionOf(lines, all, found) } : { state: 'not_found' };
}

/**
 * A chapter's text with `insertion` put in (a scrap sent into a chapter): at the end of the chapter (`under` null), or
 * at the end of the section under that heading path (its sub-headings included). A blank line before and after;
 * everything else as it was, in the file's own newlines and BOM. Null when the heading is not there; 'open_block' when
 * that place is inside a code block or comment left open.
 */
export function insertIntoChapter(chapterText: string, under: string[] | null, insertion: string): string | null | 'open_block' {
  const style = styleOf(chapterText);
  const text = normalize(chapterText);
  const rest = splitFrontMatter(text).rest;
  const head = text.slice(0, text.length - rest.length);
  const lines = rest.split('\n');
  const block = normalize(insertion).replace(/^\n+|\n+$/g, '').split('\n');
  let at: number;
  if (under === null) {
    at = lines.length;
  } else {
    const all = headings(lines);
    const found = all.find((heading) => samePath(heading.path, under));
    if (!found) return null;
    at = sectionEnd(lines, all, found);
  }
  // Not into a code block or comment left open at that place: refused, not put inside it.
  if (endsInsideOpenBlock(`${head}${lines.slice(0, at).join('\n')}\n`)) return 'open_block';
  // Blank lines around: the ones already before the place are kept as one; the section that follows starts after one.
  let before = at;
  while (before > 0 && lines[before - 1]!.trim() === '') before -= 1;
  let resume = at;
  while (resume < lines.length && lines[resume]!.trim() === '') resume += 1;
  // Built from the original lines, each keeping its own line ending (a file with mixed endings stays mixed); only
  // the new lines (and the blank lines around them) take the file's own, its first line's.
  const nl = style.newline;
  const raw = chapterText.startsWith(String.fromCharCode(0xfeff)) ? chapterText.slice(1) : chapterText;
  const rawLines = raw.split(/(?<=\n)/);
  const headCount = head === '' ? 0 : head.split('\n').length - 1;
  const original = (index: number) => rawLines[headCount + index];
  const ended = (line: string) => (/\n$/.test(line) ? line : line + nl);
  let out = rawLines.slice(0, headCount).join('');
  for (let index = 0; index < before; index += 1) out += ended(original(index) ?? '');
  out += nl + block.map((line) => line + nl).join('');
  const rest2 = [];
  for (let index = resume; index < lines.length; index += 1) {
    const line = original(index);
    if (line !== undefined) rest2.push(line);
  }
  if (rest2.length > 0) out += nl + rest2.join('');
  return (style.bom ? String.fromCharCode(0xfeff) : '') + out;
}
