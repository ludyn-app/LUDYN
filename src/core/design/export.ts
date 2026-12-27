import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { cellsOf, readFootnote, type Footnote } from '../../shared/market-cite.ts';
import { escapeHtml } from '../../shared/wiki-format.ts';
import { chapterState, codeLayout, inCodeOrComment, parseChapter, parseToc, readableText, type ChapterState } from './format.ts';
import type { DesignRounds } from './rounds.ts';
import type { DesignStore } from './store.ts';

// Exporting the design doc: one Markdown file or one HTML file, always from the accepted versions, in README.md's
// order. Each chapter's title becomes a second-level heading and its own headings go down one level. What the file
// says in LUDYN's own words (labels) is passed in by the caller in the user's language, so nothing here is a
// sentence of its own. PDF is made by main (printToPDF) from the HTML: only the interface is here. LUDYN never
// reads an export back.

export interface ExportLabels {
  /** "目標遊玩時長" / "Target play time" (form field). */
  targetPlayTime: string;
  /** "還沒填" / "not set" (目標遊玩時長：還沒填). */
  notSet: string;
  /** 還沒寫；草稿；有待答；可以做了. */
  states: Record<ChapterState, string>;
  /** The heading over a chapter's open questions. */
  openQuestions: string;
  /** The heading over a chapter's number goals; without it they are left out. */
  goals?: string;
  /** "資料出處": the heading over the footnotes in the HTML. */
  sources: string;
}

export interface ExportOptions {
  format: 'markdown' | 'html';
  /** "在章名旁標狀態" (off by default). */
  showState?: boolean;
  /** "附上還沒回答的問題" (off by default). */
  includeOpenQuestions?: boolean;
  labels: ExportLabels;
  /** A chapter's number goals, one line each. */
  goalsOf?(chapterId: string): string[];
}

export interface ExportResult {
  text: string;
  /** Chapters with changes not taken (changed outside, or git conflict): the dialog says the accepted version is used. */
  unaccepted: Array<{ chapterId: string; title: string }>;
}

/** Interface for main's PDF (main offers saving a document as PDF). */
export interface PdfMaker {
  printHtmlToPdf(html: string): Promise<Uint8Array>;
}

/**
 * One chapter's text for the export: the title line becomes "## title" and every heading goes down one level (at most
 * six #). Text before the title line is kept, right after the chapter's heading (so it stays with its chapter).
 */
export function chapterForExport(raw: string, title: string, state: string | null): string {
  const text = readableText(raw);
  const lines = text.split('\n');
  // Lines in a code block or an HTML comment are never headings and are never changed.
  const code = inCodeOrComment(lines);
  const at = lines.findIndex((line, index) => !code[index] && /^# \S/.test(line));
  const before = at >= 0 ? lines.slice(0, at) : [];
  const after = at >= 0 ? lines.slice(at + 1) : lines;
  const afterCode = at >= 0 ? code.slice(at + 1) : code;
  const down = (line: string, index: number) => (!afterCode[index] && /^#{1,5} /.test(line) ? `#${line}` : line);
  const heading = `## ${title}${state ? ` (${state})` : ''}`;
  const parts = [heading, '', ...trimBlank(before), ...(before.some((l) => l.trim() !== '') ? [''] : []), ...trimBlank(after.map((line, index) => down(line, index)))];
  return trimBlank(parts).join('\n');
}

/**
 * The user's own footnotes ([^1]) with their chapter in front: [^ch2-1]. In one file every [^1] would mean the first
 * one, so a number could get another chapter's source. LUDYN's own ids are one of a kind and stay; so do a mark
 * without a footnote in its chapter, an escaped one and one in code.
 */
export function ownFootnotesOf(text: string, chapter: number): string {
  const lines = text.split('\n');
  const code = inCodeOrComment(lines);
  const own = new Set(lines.flatMap((line, index) => ((note) => (note?.kind === 'own' ? [note.cite] : []))(code[index] ? null : readFootnote(line))));
  return lines.map((line, index) => (code[index] ? line : line.replace(/`[^`]+`|\\.|\[\^([^\]\s]+)\]/g, (whole, cite?: string) => (cite !== undefined && own.has(cite) ? `[^ch${chapter}-${cite}]` : whole)))).join('\n');
}

function trimBlank(lines: string[]): string[] {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start]!.trim() === '') start += 1;
  while (end > start && lines[end - 1]!.trim() === '') end -= 1;
  return lines.slice(start, end);
}

/** The whole doc as Markdown (also the source of the HTML). */
export function exportMarkdown(store: DesignStore, rounds: DesignRounds, projectId: string, options: Omit<ExportOptions, 'format'>): ExportResult {
  const readme = path.join(store.folderPath(projectId), 'README.md');
  const toc = existsSync(readme) ? parseToc(readFileSync(readme, 'utf8')) : { title: '', targetPlayTime: null, files: [] };
  const chapters = store.chapters(projectId);
  const order = (file: string) => {
    const at = toc.files.indexOf(file);
    return at < 0 ? toc.files.length : at;
  };
  chapters.sort((a, b) => order(a.file) - order(b.file));
  const labels = options.labels;
  const out: string[] = [`# ${toc.title}`, '', `${labels.targetPlayTime}：${toc.targetPlayTime ?? labels.notSet}`, ''];
  const unaccepted: ExportResult['unaccepted'] = [];
  const views = chapters.map((c) => {
    const accepted = store.accepted(projectId, c.chapterId)!;
    const chapter = parseChapter(accepted.text);
    const title = chapter.title || c.file.replace(/\.md$/i, '');
    if (store.diskState(projectId, c.chapterId).state !== 'same') unaccepted.push({ chapterId: c.chapterId, title });
    return { c, accepted, chapter, title };
  });
  // The table of contents, in README.md's order.
  views.forEach((v, index) => out.push(`${index + 1}. ${v.title}`));
  for (const [index, v] of views.entries()) {
    const open = rounds.openItems(projectId, v.c.chapterId);
    const state = options.showState ? labels.states[chapterState(v.chapter, open)] : null;
    out.push('', ownFootnotesOf(chapterForExport(v.accepted.text, v.title, state), index + 1));
    const goals = labels.goals ? (options.goalsOf?.(v.c.chapterId) ?? []) : [];
    if (goals.length > 0) out.push('', `### ${labels.goals}`, '', ...goals.map((goal) => `- ${goal}`));
    if (options.includeOpenQuestions) {
      const questions = rounds.openQuestions(projectId, v.c.chapterId);
      if (questions.length > 0) out.push('', `### ${labels.openQuestions}`, '', ...questions.map((q) => `- ${q.question}`));
    }
  }
  return { text: `${out.join('\n')}\n`, unaccepted };
}

/** A footnote's mark as HTML; null: there is no such footnote, so the mark stays as written. */
type Mark = (cite: string) => string | null;
const INLINE = /`([^`]+)`|\\([!-/:-@[-`{-~])|\*\*((?:\\.|[^*\\])+)\*\*|\[\^([^\]\s]+)\]/g;

/** Bold, code, footnote marks and Markdown's own escapes (\| is |); every piece of text is escaped for HTML. */
function inline(text: string, mark: Mark): string {
  let out = '';
  let at = 0;
  for (const found of text.matchAll(INLINE)) {
    out += escapeHtml(text.slice(at, found.index));
    at = found.index + found[0].length;
    const [whole, code, escaped, bold, cite] = found;
    if (code !== undefined) out += `<code>${escapeHtml(code)}</code>`;
    else if (escaped !== undefined) out += escapeHtml(escaped);
    else if (bold !== undefined) out += `<strong>${inline(bold, mark)}</strong>`;
    else out += mark(cite!) ?? escapeHtml(whole);
  }
  return out + escapeHtml(text.slice(at));
}

/** A footnote's own line. Its address is a link only when it may be opened; otherwise it is shown as text. */
function noteHtml(note: Footnote): string {
  const asText: Mark = () => null;
  const at = note.url === null ? -1 : note.text.indexOf(`<${note.url}>`);
  if (at < 0) return inline(note.text, asText);
  const shown = escapeHtml(note.url!);
  const address = note.trust === 'ok' ? `<a href="${shown}" rel="noreferrer">${shown}</a>` : `&lt;${shown}&gt;`;
  return `${inline(note.text.slice(0, at), asText)}${address}${inline(note.text.slice(at + note.url!.length + 2), asText)}`;
}

/**
 * The footnotes of the whole file, numbered as they are first pointed to. Two chapters may each have their own [^1]:
 * a mark means the one of its own chapter (a chapter starts at ##), and only then one of another chapter.
 */
function footnotes(lines: readonly string[], kinds: readonly unknown[]) {
  const chapterOf: number[] = [];
  const notes: Array<{ chapter: number; note: Footnote }> = [];
  const own = new Set<number>();
  let chapter = 0;
  lines.forEach((line, index) => {
    const plain = !['comment', 'fence', 'indented'].includes(kinds[index] as string);
    if (plain && /^## /.test(line)) chapter += 1;
    chapterOf.push(chapter);
    const note = plain ? readFootnote(line) : null;
    if (!note) return;
    own.add(index);
    if (!notes.some((one) => one.chapter === chapter && one.note.cite === note.cite)) notes.push({ chapter, note });
  });
  const order: Footnote[] = [];
  const numberOf = (note: Footnote) => {
    const at = order.findIndex((one) => one.cite === note.cite && one.text === note.text);
    return at >= 0 ? at + 1 : order.push(note);
  };
  return {
    isNote: (index: number) => own.has(index),
    markAt:
      (index: number): Mark =>
      (cite) => {
        const same = notes.filter((one) => one.note.cite === cite);
        const found = same.find((one) => one.chapter === chapterOf[index]) ?? same[0];
        if (!found) return null;
        const n = numberOf(found.note);
        return `<sup><a href="#source-${n}">${n}</a></sup>`;
      },
    /** Every footnote, those nobody points to last, so nothing in the doc is lost. */
    all: () => {
      for (const { note } of notes) numberOf(note);
      return order;
    },
  };
}

/**
 * The Markdown above as one HTML file: everything escaped first (nothing in a chapter becomes HTML of its own),
 * headings #-######, tables, lists, code blocks, paragraphs (a line break inside a paragraph is kept). Styles are in
 * the file; no external font or address is loaded, so it opens offline and prints to PDF from a browser. Images stay as
 * text. Footnotes become numbers that lead to a list at the end, under `sources`.
 */
export function markdownToHtml(markdown: string, title: string, sources = ''): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  // The same judgement as the Markdown export (codeKinds): fenced and indented code blocks, HTML comments.
  const { kinds, offsets } = codeLayout(lines);
  const notes = footnotes(lines, kinds);
  const out: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const kind = kinds[i];
    const mark = notes.markAt(i);
    if (kind === 'comment') continue; // comments are not exported
    if (notes.isNote(i)) continue; // at the end, under its heading
    if (kind === 'fence' || kind === 'indented') {
      // A code block of a list item drops the item's indent first. It is shown after the list, not inside the item:
      // this simple converter does not nest blocks in list items (a known limit, in the record).
      const group: string[] = [];
      for (; i < lines.length && kinds[i] === kind; i += 1) {
        const one = lines[i]!;
        const indent = Math.min(offsets[i]!, one.length - one.replace(/^ +/, '').length);
        group.push(one.slice(indent));
      }
      i -= 1;
      // A fenced block drops its two fence lines; an indented one drops its four spaces (or tab). Shown escaped.
      // A fence indented by some spaces takes up to that many off each of its lines (as CommonMark does).
      const fenceIndent = group[0]!.length - group[0]!.replace(/^ +/, '').length;
      const unfenced = (one: string) => one.slice(Math.min(fenceIndent, one.length - one.replace(/^ +/, '').length));
      const code = kind === 'fence' ? group.slice(1, /^ {0,3}(`{3,}|~{3,})\s*$/.test(group[group.length - 1] ?? '') && group.length > 1 ? -1 : undefined).map(unfenced) : group.map((one) => one.replace(/^( {4}|\t)/, ''));
      out.push(`<pre>${escapeHtml(code.join('\n'))}</pre>`);
      continue;
    }
    const heading = /^(#{1,6}) (.*)$/.exec(line);
    if (heading) {
      out.push(`<h${heading[1]!.length}>${inline(heading[2]!, mark)}</h${heading[1]!.length}>`);
      continue;
    }
    if (/^\s*\|/.test(line)) {
      const rows: string[][] = [];
      for (; i < lines.length && /^\s*\|/.test(lines[i]!); i += 1) {
        const cells = cellsOf(lines[i]!.trim()).map((cell) => cell.raw.trim());
        if (!cells.every((cell) => /^:?-{3,}:?$/.test(cell))) rows.push(cells);
      }
      i -= 1;
      out.push(`<table>${rows.map((cells, row) => `<tr>${cells.map((cell) => (row === 0 ? `<th>${inline(cell, mark)}</th>` : `<td>${inline(cell, mark)}</td>`)).join('')}</tr>`).join('')}</table>`);
      continue;
    }
    if (/^\s*([-*+]|\d+[.)]) /.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const items: string[] = [];
      for (; i < lines.length && /^\s*([-*+]|\d+[.)]) /.test(lines[i]!); i += 1) items.push(lines[i]!.replace(/^\s*([-*+]|\d+[.)]) /, ''));
      i -= 1;
      out.push(`<${ordered ? 'ol' : 'ul'}>${items.map((item) => `<li>${inline(item, mark)}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`);
      continue;
    }
    if (line.trim() === '') continue;
    const paragraph: string[] = [line];
    for (; i + 1 < lines.length && lines[i + 1]!.trim() !== '' && !notes.isNote(i + 1) &&!/^(#{1,6} |```|\s*\||\s*([-*+]|\d+[.)]) )/.test(lines[i + 1]!); i += 1) paragraph.push(lines[i + 1]!);
    out.push(`<p>${paragraph.map((one) => inline(one, mark)).join('<br>')}</p>`);
  }
  const all = notes.all();
  if (all.length > 0) {
    if (sources !== '') out.push(`<h2>${escapeHtml(sources)}</h2>`);
    out.push(`<ol>${all.map((note, index) => `<li id="source-${index + 1}">${noteHtml(note)}</li>`).join('')}</ol>`);
  }
  const style = 'body{font-family:system-ui,sans-serif;max-width:46em;margin:2em auto;padding:0 1em;line-height:1.6;color:#222}table{border-collapse:collapse}th,td{border:1px solid #999;padding:.3em .6em}pre{background:#f4f4f4;padding:.6em;overflow-x:auto}h2{border-bottom:1px solid #ccc;margin-top:2em}@media print{body{margin:0}}';
  return `<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n<title>${escapeHtml(title)}</title>\n<style>${style}</style>\n</head>\n<body>\n${out.join('\n')}\n</body>\n</html>\n`;
}

/** Export in one of the two formats. */
export function exportDoc(store: DesignStore, rounds: DesignRounds, projectId: string, options: ExportOptions): ExportResult {
  const markdown = exportMarkdown(store, rounds, projectId, options);
  if (options.format === 'markdown') return markdown;
  const readme = path.join(store.folderPath(projectId), 'README.md');
  const title = existsSync(readme) ? parseToc(readFileSync(readme, 'utf8')).title : '';
  return { text: markdownToHtml(markdown.text, title, options.labels.sources), unaccepted: markdown.unaccepted };
}
