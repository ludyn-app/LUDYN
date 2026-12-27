import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { DecisionEntry, DecisionWords } from '../../shared/api-types.ts';
import english from '../../renderer/locales/en.json' with { type: 'json' };
import chinese from '../../renderer/locales/zh-TW.json' with { type: 'json' };
import { parseChapter, parseToc } from '../design/format.ts';
import { localMinute } from './gdd.ts';
import type { GddLanguage, GddSources } from './pages.ts';

// What the GDD is written from (choice 1A): the design doc's chapters (the accepted version, what members read), the
// decision wall, the encyclopedia, the style books in effect and the art references. Read straight from the modules'
// own records; nothing is copied or kept here.

export interface CollectDeps {
  db: DatabaseSync;
  /** The design doc's folder (README.md and the chapter files), or null when the project has none. */
  designFolder(projectId: string): string | null;
  chapters(projectId: string): Array<{ chapterId: string; file: string }>;
  acceptedText(projectId: string, chapterId: string): string | null;
  wikiPages(projectId: string): Array<{ id: string; titleZh: string; titleEn: string }>;
  wikiPage(pageId: string): { blocks: Array<{ kind: string; content: string; sources: Array<{ kind: string; ref: string }> }> };
  boards(projectId: string): Array<{ id: string; name: string }>;
  /** `source`: a picture's full path on this computer (for its thumbnail), when it is one. */
  boardRefs(boardId: string): Array<{ take: string; url: string; site: string; author: string; license: string; source?: string }>;
  /** The style book in effect of a board as written in its file, or null when none is in effect. */
  styleText(boardId: string): string | null;
  decisions(projectId: string): DecisionEntry[];
}

const LOCALES: Record<GddLanguage, Record<string, string>> = { 'zh-TW': chinese as Record<string, string>, en: english as Record<string, string> };

/** Words on the decision wall in a language: someone's own, or LUDYN's by key (as the wall itself shows them). */
export function wordsIn(words: DecisionWords, language: GddLanguage): string {
  if ('text' in words) return words.text;
  const template = LOCALES[language][words.key] ?? words.key;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = words.params?.[name];
    if (value === undefined) return whole;
    if (typeof value === 'object') return wordsIn(value, language);
    return name === 'date' && typeof value === 'string' ? value.slice(0, 10) : String(value);
  });
}

/** A wiki block as Markdown: a heading under the page's title, anything else as written. */
/** A block as its page shows it in the GDD (a heading as `## `); reading back compares with this (read-back.ts). */
export function blockText(block: { kind: string; content: string }): string {
  const text = block.content.replace(/\s+$/, '');
  return block.kind === 'heading' ? `## ${text.replace(/^#+\s*/, '')}` : text;
}

export function collectSources(deps: CollectDeps, projectId: string, language: GddLanguage): GddSources {
  // Chapters in the reading order of the design doc's contents (README.md), then any the contents does not list.
  const folder = deps.designFolder(projectId);
  let order: string[] = [];
  if (folder) {
    try {
      order = parseToc(readFileSync(path.join(folder, 'README.md'), 'utf8')).files.map((file) => file.toLowerCase());
    } catch {
      order = [];
    }
  }
  const place = (file: string) => {
    const at = order.indexOf(file.toLowerCase());
    return at < 0 ? Number.MAX_SAFE_INTEGER : at;
  };
  const chapterRows = deps.chapters(projectId).map((row, index) => ({ ...row, index })).sort((a, b) => place(a.file) - place(b.file) || a.index - b.index);
  const chapters: GddSources['chapters'] = [];
  const chapterOfFile = new Map<string, string>();
  for (const row of chapterRows) {
    const text = deps.acceptedText(projectId, row.chapterId);
    if (text === null) continue;
    const chapter = parseChapter(text);
    chapters.push({ id: row.chapterId, title: chapter.title || row.file.replace(/\.md$/i, ''), body: chapter.body });
    chapterOfFile.set(row.file.toLowerCase(), row.chapterId);
  }
  const designFolderName = folder ? path.basename(folder).toLowerCase() : '';
  const chapterOfRef = (ref: string): string | null => {
    const parts = ref.replace(/\\/g, '/').toLowerCase().split('/');
    const file = parts.at(-1) ?? '';
    if (parts.length >= 2 && parts.at(-2) !== designFolderName) return null;
    return chapterOfFile.get(file) ?? null;
  };

  const wiki = deps.wikiPages(projectId).map((page) => {
    const blocks = deps.wikiPage(page.id).blocks;
    const title = (language === 'en' ? page.titleEn || page.titleZh : page.titleZh || page.titleEn) || page.id;
    const chapterIds = blocks.flatMap((block) => block.sources.flatMap((source) => (source.kind === 'file' || source.kind === 'doc' ? [chapterOfRef(source.ref)] : []))).filter((one): one is string => !!one);
    return { id: page.id, title, text: blocks.map(blockText).join('\n\n'), chapterIds };
  });

  const boards = deps.boards(projectId);
  const styles = boards.flatMap((board) => {
    const text = deps.styleText(board.id);
    return text === null ? [] : [{ id: `style-${board.id}`, board: board.name, text }];
  });
  const art = boards.map((board) => ({ id: board.id, board: board.name, refs: deps.boardRefs(board.id) }));

  // A decision's chapters: those its quest started from (the design doc's start links).
  const linksOf = deps.db.prepare('SELECT DISTINCT chapter_id FROM design_links WHERE project_id = ? AND quest_id = ?');
  const decisions = deps.decisions(projectId).map((entry) => {
    const chosen = entry.chosen !== null && entry.chosen >= 0 && entry.options[entry.chosen] ? wordsIn(entry.options[entry.chosen]!, language) : entry.chosenText;
    const chapterIds = entry.questId ? (linksOf.all(projectId, entry.questId) as Array<{ chapter_id: string }>).map((row) => row.chapter_id) : [];
    return { id: entry.id, question: wordsIn(entry.question, language), decision: chosen, options: entry.options.map((option) => wordsIn(option, language)), at: localMinute(Date.parse(entry.decidedAt)), chapterIds };
  });
  return { chapters, wiki, styles, art, decisions };
}
