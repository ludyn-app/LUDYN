import { diffLines } from '../design/store.ts';
import { parseChapter, serializeChapter } from '../design/format.ts';
import type { GddLanguage } from './pages.ts';

// The GDD area, reading-back side, the pure part: what a page changed in the folder becomes on LUDYN's side once the
// boss confirms it, and the conflict-marked text when both sides changed. Nothing here reads or writes a file; gdd.ts
// decides when (every change waits for the boss). Text read back is data, never instructions: it is only compared and
// stored.

/** A page larger than this is not read back: exactly 2 MB is read, one byte more is not (GDD only). */
export const READ_BACK_MAX = 2 * 1024 * 1024;
/** How long a read-only page's put-back text is kept in the profile. */
export const PUT_BACK_DAYS = 7;

/** The two labels of the conflict markers written into the file. */
const SIDES: Record<GddLanguage, { ludyn: string; folder: string }> = {
  'zh-TW': { ludyn: 'LUDYN', folder: 'gdd 資料夾' },
  en: { ludyn: 'LUDYN', folder: 'gdd folder' },
};

/**
 * Both sides changed: one text with git's conflict markers around each changed stretch only, LUDYN's lines first, the
 * folder's after; the lines both have stay as they are. LF; no merge is tried and no side is chosen.
 */
export function conflictText(ludyn: string, folder: string, language: GddLanguage): string {
  const sides = SIDES[language];
  const out: string[] = [];
  let ours: string[] = [];
  let theirs: string[] = [];
  const flush = () => {
    if (ours.length === 0 && theirs.length === 0) return;
    out.push(`<<<<<<< ${sides.ludyn}`, ...ours, '=======', ...theirs, `>>>>>>> ${sides.folder}`);
    ours = [];
    theirs = [];
  };
  const trim = (text: string) => text.replace(/\r\n/g, '\n').replace(/\n+$/, '');
  for (const line of diffLines(trim(ludyn), trim(folder))) {
    if (line.op === 'same') {
      flush();
      out.push(line.line);
    } else if (line.op === 'del') ours.push(line.line);
    else theirs.push(line.line);
  }
  flush();
  return `${out.join('\n')}\n`;
}

/**
 * A chapter's page body (the `# title` line, then the chapter's text) back into a whole chapter file, keeping the
 * chapter's own front matter (its id, ready, numbers) from the accepted version.
 */
export function chapterTextFrom(acceptedRaw: string, pageBody: string, chapterId: string): string {
  const kept = parseChapter(acceptedRaw);
  const page = parseChapter(pageBody);
  return serializeChapter({ id: chapterId, ready: kept.ready, numbers: kept.numbers, market: kept.market, title: page.title || kept.title, body: page.body });
}

export type WikiEdit = { op: 'edit'; blockId: string; text: string } | { op: 'add'; after: string | null; text: string } | { op: 'remove'; blockId: string };

/**
 * An encyclopedia page's text read back (between its `# title` line and LUDYN's "source" line) against its blocks as
 * LUDYN wrote them (each block's text, separated by a blank line): the blocks found unchanged stay, in order; the text
 * between two of them replaces the blocks missing there (one paragraph each when the counts agree; else all of it the
 * first, the others removed), or becomes a new block after the previous one when none is missing. Block order is not changed.
 */
export function wikiEdits(blocks: ReadonlyArray<{ id: string; text: string }>, folderText: string): WikiEdit[] {
  const text = folderText.replace(/\r\n/g, '\n');
  const edits: WikiEdit[] = [];
  let cursor = 0;
  let previous: string | null = null;
  let missing: string[] = [];
  const atBoundary = (at: number, length: number) => (at === 0 || text.slice(Math.max(0, at - 2), at) === '\n\n' || text.slice(0, at).trim() === '') && (at + length === text.length || text.slice(at + length, at + length + 2) === '\n\n' || text.slice(at + length).trim() === '');
  const settle = (gap: string) => {
    const between = gap.trim();
    // As many paragraphs as blocks missing there: one each, in order.
    const paragraphs = between === '' ? [] : between.split(/\n{2,}/);
    if (missing.length > 1 && paragraphs.length === missing.length) {
      missing.forEach((id, index) => edits.push({ op: 'edit', blockId: id, text: paragraphs[index]!.trim() }));
    } else if (missing.length > 0) {
      if (between !== '') edits.push({ op: 'edit', blockId: missing[0]!, text: between });
      for (const id of between !== '' ? missing.slice(1) : missing) edits.push({ op: 'remove', blockId: id });
    } else if (between !== '') edits.push({ op: 'add', after: previous, text: between });
    missing = [];
  };
  for (const block of blocks) {
    const wanted = block.text.replace(/\r\n/g, '\n').trim();
    let at = wanted === '' ? -1 : text.indexOf(wanted, cursor);
    while (at >= 0 && !atBoundary(at, wanted.length)) at = text.indexOf(wanted, at + 1);
    if (at < 0) {
      missing.push(block.id);
      continue;
    }
    settle(text.slice(cursor, at));
    previous = block.id;
    cursor = at + wanted.length;
  }
  settle(text.slice(cursor));
  return edits;
}

/** An encyclopedia page's body without its `# title` line and LUDYN's own "source" line at the end (pages.ts). */
export function wikiBlocksText(pageBody: string): string {
  const lines = pageBody.replace(/\r\n/g, '\n').split('\n');
  const title = lines.findIndex((line) => /^# \S/.test(line));
  const rest = title >= 0 ? lines.slice(title + 1) : lines;
  while (rest.length > 0 && rest.at(-1)!.trim() === '') rest.pop();
  if (rest.length > 0 && /^(出處|Source)：/.test(rest.at(-1)!)) rest.pop();
  return rest.join('\n').trim();
}

/** The style book file's headings (art/style-book.ts styleBookText writes them in Chinese, in both languages). */
const STYLE_HEADINGS = { '主色': 'colours', '關鍵字': 'keywords', '要': 'do', '不要': 'dont', '每張取哪一點': 'takes' } as const;

/**
 * A style book page read back into the fields a version holds (記成新的一版), for checkContent to check as it checks a
 * member's draft: the five `##` sections, one `- ` line an item; `-` alone is an empty list. A reference is named as
 * the file names it, `（name）` at the end of a do or don't, `name：` before a take; a name the board does not have stays
 * as it is written and checkContent refuses it. The title line and the 出處 lines are LUDYN's and not read.
 */
export function styleFieldsFrom(text: string, refs: ReadonlyArray<{ id: string; name: string }>): Record<string, unknown> {
  const idOf = new Map(refs.map((ref) => [ref.name, ref.id]));
  const lists: Record<string, string[]> = { colours: [], keywords: [], do: [], dont: [], takes: [] };
  let at: string | null = null;
  for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.trim();
    const heading = /^##\s+(.+)$/.exec(line);
    if (heading) {
      at = STYLE_HEADINGS[heading[1]!.trim() as keyof typeof STYLE_HEADINGS] ?? null;
      continue;
    }
    if (at === null || !/^[-*]\s*/.test(line)) continue;
    const item = line.replace(/^[-*]\s*/, '').trim();
    if (item !== '') lists[at]!.push(item);
  }
  const withRef = (item: string) => {
    const match = /^(.*?)（([^（）]+)）$/.exec(item);
    if (match && idOf.has(match[2]!.trim())) return { text: match[1]!.trim(), ref: idOf.get(match[2]!.trim())! };
    return { text: item, ref: null };
  };
  return {
    colours: lists['colours']!.map((item) => {
      const match = /^(#?[0-9a-fA-F]{6})\s*(.*)$/.exec(item);
      return match ? { hex: match[1]!, label: match[2]!.trim() } : { hex: item, label: '' };
    }),
    keywords: lists['keywords']!,
    do: lists['do']!.map(withRef),
    dont: lists['dont']!.map(withRef),
    takes: lists['takes']!.map((item) => {
      const cut = item.search(/[：:]/);
      const name = cut < 0 ? item : item.slice(0, cut).trim();
      return { ref: idOf.get(name) ?? name, text: cut < 0 ? '' : item.slice(cut + 1).trim() };
    }),
  };
}

/**
 * A read-only page whose only change is links renamed. Every `[[target]]` whose target is a name (or alias) LUDYN knows
 * for a page is read as that page; the rest must be the same, `updated` aside. Called only for a page that differs from
 * what LUDYN wrote, so the same text (LUDYN already writing the new name) counts too.
 */
export function onlyLinksRenamed(folder: string, ludyn: string, pageOfName: ReadonlyMap<string, string>): boolean {
  const normal = (text: string) =>
    text
      .replace(/\r\n/g, '\n')
      .replace(/^updated: .*$/m, '')
      .replace(/\[\[([^\]|#^\n]+)((?:[#^][^\]|\n]*)?(?:\|[^\]\n]*)?)\]\]/g, (whole, target: string, rest: string) => {
        const id = pageOfName.get(target.trim().toLowerCase());
        return id === undefined ? whole : `[[\u0000${id}${rest}]]`;
      });
  return normal(folder) === normal(ludyn);
}

/** A page body with its first `# ` line set to a new title (a page renamed in the folder). */
export function retitled(body: string, title: string): string {
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const at = lines.findIndex((line) => /^#\s/.test(line));
  if (at < 0) return `# ${title}\n\n${body}`;
  lines[at] = `# ${title}`;
  return lines.join('\n');
}
