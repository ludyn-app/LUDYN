import { randomBytes } from 'node:crypto';
import { createHash } from 'node:crypto';
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// The game design doc on disk: one Markdown file per chapter plus a README.md table of contents, all plain text a
// person can read without LUDYN. Pure functions, plus one write-then-rename helper. No sentences for members or the
// window here (those wait for review).

/** The folder's default name, at the project root. */
export const DEFAULT_FOLDER = 'design-doc';
/** File names are made from chapter titles: at most this many characters. */
export const FILE_NAME_MAX = 60;
const ID_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';

/** A new 6-character chapter id. */
export function newChapterId(): string {
  let id = '';
  for (const byte of randomBytes(6)) id += ID_ALPHABET[byte & 31];
  return id;
}

export const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

// ---- how an existing file is written: newline and BOM are kept -------------------

export interface TextStyle {
  newline: '\n' | '\r\n';
  bom: boolean;
}
export const NEW_FILE_STYLE: TextStyle = { newline: '\n', bom: false };

/** The newline (the first one found; LF when none) and whether the text starts with a BOM. */
export function styleOf(raw: string): TextStyle {
  const bom = raw.startsWith('﻿');
  const first = raw.indexOf('\n');
  return { bom, newline: first > 0 && raw[first - 1] === '\r' ? '\r\n' : '\n' };
}

/** Text with LF newlines and no BOM, as the functions below work on it. */
export const normalize = (raw: string) => raw.replace(/^﻿/, '').replace(/\r\n/g, '\n');

/** Back to the file's own style. */
export const styled = (text: string, style: TextStyle) => (style.bom ? '﻿' : '') + (style.newline === '\r\n' ? text.replace(/\n/g, '\r\n') : text);

// ---- front matter ---------------------------------------------------------------------------

/** Splits `---` front matter (simple `key: value` lines) from the rest. No front matter: empty fields, all text. */
export function splitFrontMatter(text: string): { fields: Map<string, string>; rest: string; had: boolean } {
  const fields = new Map<string, string>();
  if (!text.startsWith('---\n')) return { fields, rest: text, had: false };
  const end = text.indexOf('\n---', 4);
  if (end < 0 || (text[end + 4] !== '\n' && end + 4 !== text.length)) return { fields, rest: text, had: false };
  for (const line of text.slice(4, end).split('\n')) {
    const colon = line.indexOf(':');
    if (colon > 0) fields.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
  }
  return { fields, rest: text.slice(end + 5), had: true };
}

// ---- a chapter file -----------------------------------------------------------

export interface Chapter {
  /** null when the file has no front matter yet (an existing doc not confirmed on this computer). */
  id: string | null;
  ready: boolean;
  numbers: boolean;
  /** A chapter for public data on released games: its numbers need a source. Left out otherwise. */
  market?: boolean;
  title: string;
  /** The user's text after the `# title` line, as written (leading blank line kept out). */
  body: string;
}

/** Reads a chapter file's text (any newline, with or without BOM). The title is the first `# ` line. */
export function parseChapter(raw: string): Chapter {
  const { fields, rest } = splitFrontMatter(normalize(raw));
  const lines = rest.split('\n');
  // A "# " line in a code block or an HTML comment is not the title.
  const code = inCodeOrComment(lines);
  const at = lines.findIndex((line, index) => !code[index] && /^# \S/.test(line));
  const title = at >= 0 ? lines[at]!.slice(2).trim() : '';
  const after = at >= 0 ? lines.slice(at + 1) : lines;
  while (after.length > 0 && after[0]!.trim() === '') after.shift();
  const id = fields.get('chapter');
  return {
    id: id && /^[0-9a-z]{6}$/.test(id) ? id : null,
    ready: fields.get('ready') === 'yes',
    numbers: fields.get('numbers') === 'yes',
    ...(fields.get('market') === 'yes' ? { market: true } : {}),
    title,
    body: after.join('\n'),
  };
}

/** Writes a chapter back as text (LF, no BOM; apply the file's style with `styled`). */
export function serializeChapter(chapter: Chapter & { id: string }): string {
  const body = chapter.body.replace(/\s+$/, '');
  return `---\nchapter: ${chapter.id}\nready: ${chapter.ready ? 'yes' : 'no'}\nnumbers: ${chapter.numbers ? 'yes' : 'no'}\n${chapter.market ? 'market: yes\n' : ''}---\n# ${chapter.title}\n${body ? `\n${body}\n` : ''}`;
}

/** Not written: nothing but white space after the title. */
export const isEmptyChapter = (chapter: Pick<Chapter, 'body'>) => chapter.body.trim() === '';

/** git conflict markers in the text: a line starting with <<<<<<<, a ======= line and a >>>>>>> line. */
export function hasConflictMarkers(text: string): boolean {
  // Markers shown inside a code block or an HTML comment (an example in the text) do not count.
  const all = normalize(text).split('\n');
  const kinds = codeKinds(all);
  const lines = all.filter((_, index) => kinds[index] === null);
  return lines.some((l) => l.startsWith('<<<<<<<')) && lines.some((l) => l === '=======' || l.startsWith('======= ')) && lines.some((l) => l.startsWith('>>>>>>>'));
}

export type ChapterState = 'not_written' | 'draft' | 'questions_open' | 'ready';

/** The state shown: open items come before "ready"; an empty chapter is never ready. */
export function chapterState(chapter: Pick<Chapter, 'body' | 'ready'>, openItems: number): ChapterState {
  if (isEmptyChapter(chapter)) return 'not_written';
  if (openItems > 0) return 'questions_open';
  return chapter.ready ? 'ready' : 'draft';
}

/** Whether the user may mark it "ready to build" now: not empty and nothing open. */
export const mayMarkReady = (chapter: Pick<Chapter, 'body'>, openItems: number) => !isEmptyChapter(chapter) && openItems === 0;

// ---- the table of contents, README.md -----------------------------------------

export interface TableOfContents {
  title: string;
  /** Free text; null when not filled in. */
  targetPlayTime: string | null;
  /** File names in reading order, as listed. */
  files: string[];
}

/**
 * Reads README.md loosely: front matter for the title and target play time, then only list items that link to a .md
 * file in the same folder count as chapters, in their order. Anything else the user wrote is ignored.
 */
export function parseToc(raw: string): TableOfContents {
  const { fields, rest } = splitFrontMatter(normalize(raw));
  const files: string[] = [];
  for (const line of rest.split('\n')) {
    const item = /^\s*(?:[-*+]|\d+[.)])\s+\[[^\]]*\]\(([^)]+)\)/.exec(line);
    if (!item) continue;
    let target = item[1]!.trim().replace(/^<|>$/g, '');
    try {
      target = decodeURIComponent(target);
    } catch {
      continue;
    }
    if (target.startsWith('./')) target = target.slice(2);
    if (!target.toLowerCase().endsWith('.md') || /[\\/]/.test(target) || target.toLowerCase() === 'readme.md') continue;
    if (!files.includes(target)) files.push(target);
  }
  const target = fields.get('target_play_time');
  return { title: fields.get('title') ?? '', targetPlayTime: target ? target : null, files };
}

/** Link targets with spaces or brackets are written in angle brackets, which Markdown allows. */
const linkTarget = (file: string) => (/[\s()<>]/.test(file) ? `<${file}>` : file);

/** Writes README.md (LF, no BOM): front matter, the title as a heading, one sentence, the numbered list. */
export function serializeToc(toc: TableOfContents, titles: Map<string, string>, readingLine: string): string {
  const head = `---\ntitle: ${toc.title}\ntarget_play_time: ${toc.targetPlayTime ?? ''}\n---\n# ${toc.title}\n\n${readingLine}\n\n`;
  return head + toc.files.map((file, index) => `${index + 1}. [${titles.get(file) ?? file.replace(/\.md$/i, '')}](${linkTarget(file)})`).join('\n') + '\n';
}

/** The chapter files in the folder that the list does not name (shown as "not in the table of contents"). */
export const notListed = (toc: TableOfContents, filesInFolder: string[]) => filesInFolder.filter((file) => file.toLowerCase().endsWith('.md') && file.toLowerCase() !== 'readme.md' && !toc.files.includes(file));

// ---- file names ---------------------------------------------------------------

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * A file name from a chapter title: Windows' forbidden characters and control characters removed, trailing dots and
 * spaces trimmed, at most 60 characters, "-2", "-3"… when taken (compared without case, as Windows does).
 */
export function fileNameFor(title: string, taken: Iterable<string>): string {
  let stem = [...title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').trim()].slice(0, FILE_NAME_MAX).join('').replace(/[. ]+$/, '');
  if (stem === '' || RESERVED.test(stem)) stem = stem === '' ? 'chapter' : `${stem}-chapter`;
  const used = new Set([...taken].map((name) => name.toLowerCase()));
  let name = `${stem}.md`;
  for (let n = 2; used.has(name.toLowerCase()); n += 1) name = `${stem}-${n}.md`;
  return name;
}

// ---- writing (never a half-written chapter) ------------------------------------

/** Writes `text` to a temporary file in the same folder, then renames it over `file`. */
export function writeAtomically(file: string, text: string): void {
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${randomBytes(4).toString('hex')}.tmp`);
  try {
    writeFileSync(temp, text, { encoding: 'utf8', flag: 'wx' });
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

// ---- editing a user's file in place -------------------------------------------------------------------------------
// LUDYN changes only the lines it means to change: a front-matter value, the title line, the list of chapters in
// README.md. Every other character, including text before the title, blank lines at the end, other front-matter keys
// and each line's own newline, stays as it was. Added lines use the file's first newline.

const LINE = /[^\r\n]*(?:\r\n|\n|$)/g;
/** The file's lines, each with its own newline ('' for the last line when the file does not end with one). */
function linesOf(text: string): string[] {
  const lines = text.match(LINE) ?? [];
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}
const bare = (line: string) => line.replace(/\r?\n$/, '');
const ending = (line: string) => line.slice(bare(line).length);

/** Where the front matter is: the index of the closing `---` line, or -1 when the file has none. */
function frontMatterEnd(lines: string[]): number {
  if (lines.length === 0 || bare(lines[0]!) !== '---') return -1;
  for (let i = 1; i < lines.length; i += 1) if (bare(lines[i]!) === '---') return i;
  return -1;
}

/**
 * Sets front-matter values in place: an existing `key:` line gets the new value (its own newline kept), a missing key is
 * a new line before the closing `---`, and a file with no front matter gets one inserted at the very top (after a BOM).
 */
export function editFrontMatter(raw: string, values: Array<[string, string]>): string {
  if (values.length === 0) return raw;
  const bom = raw.startsWith('﻿') ? '﻿' : '';
  const nl = styleOf(raw).newline;
  const lines = linesOf(raw.slice(bom.length));
  const end = frontMatterEnd(lines);
  if (end < 0) return bom + ['---', ...values.map(([key, value]) => `${key}: ${value}`), '---'].map((line) => line + nl).join('') + lines.join('');
  const added: string[] = [];
  for (const [key, value] of values) {
    // Split at the first colon, as splitFrontMatter reads it: "key : value" and "key:value" are the same key.
    const field = (line: string) => {
      const colon = bare(line).indexOf(':');
      return colon > 0 ? { key: bare(line).slice(0, colon).trim(), value: bare(line).slice(colon + 1).trim() } : null;
    };
    const at = lines.findIndex((line, index) => index > 0 && index < end && field(line)?.key === key);
    if (at >= 0) {
      if (field(lines[at]!)!.value !== value) lines[at] = `${key}: ${value}${ending(lines[at]!)}`;
    } else added.push(`${key}: ${value}${nl}`);
  }
  lines.splice(end, 0, ...added);
  return bom + lines.join('');
}

/** Replaces only the title line (the first `# ` line after the front matter); with none, inserts one after it. */
export function editTitleLine(raw: string, title: string): string {
  const bom = raw.startsWith('﻿') ? '﻿' : '';
  const nl = styleOf(raw).newline;
  const lines = linesOf(raw.slice(bom.length));
  const start = frontMatterEnd(lines) + 1;
  const code = inCodeOrComment(lines.map(bare));
  const at = lines.findIndex((line, index) => index >= start && !code[index] && /^# \S/.test(bare(line)));
  if (at >= 0) lines[at] = `# ${title}${ending(lines[at]!) || ''}`;
  else lines.splice(start, 0, `# ${title}${nl}`);
  return bom + lines.join('');
}

const TOC_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+\[[^\]]*\]\(([^)]+)\)/;

/**
 * Rewrites README.md in place: front-matter title and target play time only where they changed; the heading only when
 * it is exactly the old title; the chapter list items (lines linking to a .md file in the folder) replaced as one block
 * where the first of them was, or added at the end when there were none. Everything else stays.
 */
export function editToc(raw: string, next: TableOfContents, titles: Map<string, string>): string {
  const before = parseToc(raw);
  let text = editFrontMatter(raw, [
    ...(next.title !== before.title ? ([['title', next.title]] as Array<[string, string]>) : []),
    ...(next.targetPlayTime !== before.targetPlayTime ? ([['target_play_time', next.targetPlayTime ?? '']] as Array<[string, string]>) : []),
  ]);
  if (next.title !== before.title) {
    const lines = linesOf(text.replace(/^﻿/, ''));
    const start = frontMatterEnd(lines) + 1;
    const at = lines.findIndex((line, index) => index >= start && /^# /.test(bare(line)));
    if (at >= 0 && bare(lines[at]!).slice(2).trim() === before.title) text = editTitleLine(text, next.title);
  }
  const bom = text.startsWith('﻿') ? '﻿' : '';
  const nl = styleOf(text).newline;
  const lines = linesOf(text.slice(bom.length));
  const listed = new Set(before.files);
  const items: number[] = [];
  lines.forEach((line, index) => {
    const match = TOC_ITEM.exec(bare(line));
    if (!match) return;
    let target = match[1]!.trim().replace(/^<|>$/g, '');
    try {
      target = decodeURIComponent(target);
    } catch {
      return;
    }
    if (target.startsWith('./')) target = target.slice(2);
    if (listed.has(target)) items.push(index);
  });
  // The user's own list style is kept: the first item's indent and marker, '-', '*', '+', or numbers with '.' or
  // ')'. With no items yet, numbers.
  const style = items.length > 0 ? /^(\s*)(?:([-*+])|\d+([.)]))\s+/.exec(bare(lines[items[0]!]!)) : null;
  const marker = (index: number) => (style ? `${style[1]}${style[2] ?? `${index + 1}${style[3]}`}` : `${index + 1}.`);
  const block = next.files.map((file, index) => `${marker(index)} [${titles.get(file) ?? file.replace(/\.md$/i, '')}](${/[\s()<>]/.test(file) ? `<${file}>` : file})${nl}`);
  if (items.length > 0) {
    const first = items[0]!;
    const lastEnding = ending(lines[items[items.length - 1]!]!);
    for (const index of [...items].reverse()) lines.splice(index, 1);
    if (block.length > 0 && lastEnding === '') block[block.length - 1] = block[block.length - 1]!.replace(/\r?\n$/, '');
    lines.splice(first, 0, ...block);
  } else if (block.length > 0) {
    if (lines.length > 0 && ending(lines[lines.length - 1]!) === '') lines[lines.length - 1] += nl;
    lines.push(nl, ...block);
  }
  return bom + lines.join('');
}

/**
 * What a member reads of a chapter: the whole file apart from the front matter, text before the title line
 * included, LF and no BOM. Quotes in questions are checked against this same text.
 */
export function readableText(raw: string): string {
  return splitFrontMatter(normalize(raw)).rest;
}

/** What kind of code or comment a line belongs to, or null for an ordinary line. */
export type CodeKind = 'fence' | 'comment' | 'indented' | null;

/** A fence opening: up to three spaces, then three or more ` or ~ (no pattern built from a template string). */
function fenceOpening(line: string): string | null {
  const lead = line.length - line.trimStart().length;
  if (lead > 3) return null;
  const rest = line.slice(lead);
  const mark = rest[0];
  if (mark !== '`' && mark !== '~') return null;
  let length = 0;
  while (rest[length] === mark) length += 1;
  return length >= 3 ? mark.repeat(length) : null;
}

/** A fence closing: up to three spaces, the same mark at least as long, then only white space (spaces or tabs). */
function closesFence(line: string, fence: string): boolean {
  const lead = line.length - line.trimStart().length;
  if (lead > 3) return false;
  const body = line.trim();
  return body.length >= fence.length && body === fence[0]!.repeat(body.length);
}

const isBlank = (line: string) => line.trim() === '';
const LIST_ITEM = /^ {0,3}([-*+]|[0-9]+[.)])( |\t|$)/;
const isIndentedCode = (line: string) => /^( {4}|\t)/.test(line) && !isBlank(line);

/**
 * For each line: inside a fenced code block (``` or ~~~, fences included, closed by the same mark at least as long,
 * trailing white space allowed), an HTML comment (<!-- … -->, possibly over several lines), an indented code block
 * (four spaces or a tab, starting after a blank line or at the top), or none. Such lines are never a heading or the
 * title, LUDYN never changes them, and the Markdown and HTML exports use this one judgement.
 */
export function codeKinds(lines: string[]): CodeKind[] {
  return codeLayout(lines).kinds;
}

const leadingSpaces = (line: string) => line.length - line.replace(/^ +/, '').length;

/** Where a list item's content starts: its indent, the marker, then one to four spaces (five or more count as one). */
function itemContentOffset(line: string): number | null {
  const match = /^( {0,3})([-*+]|[0-9]+[.)])( *)/.exec(line);
  if (!match || !LIST_ITEM.test(line)) return null;
  const spaces = match[3]!.length;
  return match[1]!.length + match[2]!.length + (spaces >= 1 && spaces <= 4 ? spaces : 1);
}

/**
 * codeKinds, with each line's indent that belongs to a list item (offsets; 0 outside lists). Inside a list item, a
 * line indented at least as far as the item's content is read without that indent: a fence there, or (after a blank
 * line) four more spaces, is a code block of the item, as in "- item" followed by "    ```" or "1. item", a blank
 * line and an eight-space line (the HTML export showed them as paragraphs). Tabs are not read as list indent.
 */
export function codeLayout(lines: string[]): { kinds: CodeKind[]; offsets: number[] } {
  const kinds: CodeKind[] = [];
  const offsets: number[] = [];
  const push = (kind: CodeKind, offset: number) => {
    kinds.push(kind);
    offsets.push(offset);
  };
  let fence: string | null = null;
  let fenceOffset = 0;
  let comment = false;
  let inList = false;
  let item: number | null = null;
  /** The line as the current list item's content, or null when it is not indented that far (or is an item itself). */
  const innerOf = (line: string) => (inList && item !== null && !LIST_ITEM.test(line) && !isBlank(line) && leadingSpaces(line) >= item ? line.slice(item) : null);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!.replace(/\r$/, '');
    // A fence opened inside a list item ends with the item: a line that is not blank and not indented as far as the
    // item's content closes it, and is read as an ordinary line (an unclosed fence in an item used to run to the end
    // of the file, so later headings and real conflict markers counted as code). A fence opened at the top level and
    // never closed runs to the end of the file, as Markdown has it (a known limit, in the record). A closing fence
    // written less indented still closes it (rather than opening a new one that would run to the end).
    if (fence !== null && fenceOffset > 0 && !isBlank(line) && leadingSpaces(line) < fenceOffset && !closesFence(line, fence)) {
      fence = null;
      inList = false;
      item = null;
    }
    if (fence !== null) {
      push('fence', fenceOffset);
      const inside = fenceOffset > 0 && leadingSpaces(line) >= fenceOffset ? line.slice(fenceOffset) : line;
      if (closesFence(inside, fence)) fence = null;
      continue;
    }
    if (comment) {
      push('comment', 0);
      if (line.includes('-->')) comment = false;
      continue;
    }
    const inner = innerOf(line);
    const opening = fenceOpening(inner ?? line);
    if (opening) {
      fence = opening;
      fenceOffset = inner !== null ? item! : 0;
      push('fence', fenceOffset);
      continue;
    }
    if (line.trimStart().startsWith('<!--')) {
      push('comment', 0);
      comment = !line.includes('-->', line.indexOf('<!--') + 4);
      continue;
    }
    const previous = index === 0 ? null : kinds[index - 1];
    // A list item's indented lines (after it, blank lines between allowed) go on that item; they are not code. The
    // list ends at the next line that is neither indented, blank, nor another item.
    if (LIST_ITEM.test(line)) {
      inList = true;
      item = itemContentOffset(line);
    } else if (!isBlank(line) && !/^( {2,}|\t)/.test(line)) {
      inList = false;
      item = null;
    }
    const startsBlock = index === 0 || isBlank(lines[index - 1]!.replace(/\r$/, '')) || previous === 'indented';
    if (inner !== null && inList && isIndentedCode(inner) && startsBlock) {
      push('indented', item!);
      continue;
    }
    if (isIndentedCode(line) && startsBlock && !inList) {
      push('indented', 0);
      continue;
    }
    // A blank line inside an indented block stays in it when the block goes on after it.
    if (isBlank(line) && previous === 'indented') {
      let next = index + 1;
      while (next < lines.length && isBlank(lines[next]!.replace(/\r$/, ''))) next += 1;
      const following = next < lines.length ? lines[next]!.replace(/\r$/, '') : '';
      const offset = offsets[index - 1]!;
      const goesOn = next < lines.length && (offset > 0 ? leadingSpaces(following) >= offset && isIndentedCode(following.slice(offset)) : isIndentedCode(following));
      if (goesOn) {
        push('indented', offset);
        continue;
      }
    }
    push(null, 0);
  }
  return { kinds, offsets };
}

/** Whether each line is in a code block or an HTML comment (see codeKinds). */
export function inCodeOrComment(lines: string[]): boolean[] {
  return codeKinds(lines).map((kind) => kind !== null);
}

/**
 * Whether the text before an insertion point ends inside a fenced code block or an HTML comment that is still open
 * there: text put in at that point would become part of the code or the comment, so adding there is refused, not done
 * quietly. Shared by a scrap sent into a chapter and a redraft's addition under a heading. The one judgement is
 * codeKinds itself: an ordinary line put at that point is read, and if it would be code or comment, the point is
 * inside a block. So a fence of four backticks is not closed by three, nor ``` by ~~~, exactly as everywhere else.
 */
export function endsInsideOpenBlock(textBefore: string): boolean {
  const lines = normalize(textBefore).split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  if (lines.length === 0) return false;
  lines.push('LUDYN');
  return codeKinds(lines)[lines.length - 1] !== null;
}

/**
 * Whether a text cannot be taken as this chapter for its id (one check for saving, adopting, redrafts and settling a
 * conflict): the chapter key only counts in the front matter, so a body line starting with "chapter:" is the user's
 * text and fine; refused are the key twice in the front matter, an id that is not this chapter's, and a second front
 * matter with a chapter key right after the first (what "keep both" makes of a conflict in the front matter).
 */
export function chapterIdProblem(raw: string, chapterId: string): boolean {
  if (frontMatterKeyCount(raw, 'chapter') !== 1) return true;
  if (parseChapter(raw).id !== chapterId) return true;
  const rest = splitFrontMatter(normalize(raw)).rest;
  return frontMatterKeyCount(rest, 'chapter') > 0;
}

/** How many times a key appears in the front matter (split at the first colon, as splitFrontMatter reads it). */
export function frontMatterKeyCount(raw: string, key: string): number {
  const text = normalize(raw);
  if (!text.startsWith('---\n')) return 0;
  const end = text.indexOf('\n---', 4);
  if (end < 0) return 0;
  return text
    .slice(4, end)
    .split('\n')
    .filter((line) => line.indexOf(':') > 0 && line.slice(0, line.indexOf(':')).trim() === key).length;
}
