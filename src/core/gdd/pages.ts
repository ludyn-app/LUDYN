// The GDD area's pages: what LUDYN writes into the project's `gdd/` folder so that Obsidian, opened on the folder,
// reads one wiki with `[[page name]]` links. Pure: from the project's content (the design doc's chapters, the decision
// wall, the encyclopedia, the style books, the art references) to a list of pages, each a file name and its text.
// Writing them, watching the folder and reading changes back are gdd.ts's.
//
// Avoid list: the header keys carry no product prefix; nothing here is an import / export / conflict engine, only a
// page list.

/** The interface language the folder is written in (chosen when it is created). */
export type GddLanguage = 'zh-TW' | 'en';

/** `kind` in each page's header. */
export type GddKind = 'home' | 'chapter' | 'wiki' | 'style' | 'art' | 'decision';

/** The longest page name (the design doc's file name rule). */
export const GDD_NAME_MAX = 60;

/** The project's content, as LUDYN holds it now. */
export interface GddSources {
  /** The design doc's chapters in reading order: the accepted version (what members read). */
  chapters: Array<{ id: string; title: string; body: string }>;
  /** Encyclopedia pages; `chapterIds`: chapters its blocks quote as their source. */
  wiki: Array<{ id: string; title: string; text: string; chapterIds: string[] }>;
  /** The style book in effect of each art board that has one (its file's text). */
  styles: Array<{ id: string; board: string; text: string }>;
  /** Art boards with their references. */
  /**
   * Art boards with their references; `source`: a picture's full path (gdd.ts makes its thumbnail), `thumb`: the
   * thumbnail's file name once it is in the folder (the page shows it).
   */
  art: Array<{ id: string; board: string; refs: Array<{ take: string; url: string; site: string; author: string; license: string; source?: string; thumb?: string }> }>;
  /** The decision wall; `chapterIds`: the chapters its quest started from. */
  decisions: Array<{ id: string; question: string; decision: string; options: string[]; at: string; chapterIds: string[] }>;
}

/** What LUDYN remembers of a page from before: its name, and the names it had (kept as aliases). */
export interface GddRemembered {
  name: string;
  aliases: string[];
  /**
   * The name the page took in the folder (Obsidian renamed its file) while the boss has not confirmed it: LUDYN's
   * links follow the file as it is, so none breaks meanwhile.
   */
  hold?: string;
}

export interface GddPage {
  /** The LUDYN item it is about; the home page's is "home". */
  id: string;
  kind: GddKind;
  /** The page name: the file name without ".md" (Obsidian finds `[[name]]` by it). */
  name: string;
  /** Relative to the gdd folder, with "/". */
  file: string;
  editable: boolean;
  /** For people: where it comes from (the `from` key). */
  from: string;
  aliases: string[];
  /** The text after the header. */
  body: string;
}

const WORDS = {
  'zh-TW': {
    home: '首頁',
    folders: { chapter: '企劃書', wiki: '百科', art: '美術參考', decision: '決策' },
    style: '風格書',
    kindLabel: { chapter: '企劃書', wiki: '百科', style: '風格書', art: '美術參考', decision: '決策' },
    from: { home: 'LUDYN・總目錄', chapter: '企劃書・{0}', wiki: '百科・{0}', style: '風格書・{0}', art: '美術參考・{0}', decision: '決策牆・{0}' },
    // The quote at the top of a read-only page.
    quote: {
      home: '這一頁是 LUDYN 產生的總目錄，只讀。',
      art: '這一頁由 LUDYN 從美術參考寫出，只讀。圖不會從這裡搬回 LUDYN。',
      decision: '這一頁由 LUDYN 從決策牆寫出，只讀。在這裡改的會被還原；要推翻這個決定，請到 LUDYN 的決策牆。',
    },
    // A decision page's subheadings.
    question: '問題',
    decided: '決定',
    options: '當時的選項',
    related: '相關',
    untied: '沒有連到章節的決定',
    // What marks the user's own
    // pages, and the kept names.
    groups: { chapter: '企劃書', wiki: '百科', style: '風格書', art: '美術參考', decision: '決策' },
    fromLine: '出處',
    styleLink: '風格書',
    noRefs: '（還沒有參考）',
    license: '授權',
    site: '來源',
    author: '作者',
    take: '取它的哪一點',
  },
  en: {
    home: 'Home',
    folders: { chapter: 'Design doc', wiki: 'Encyclopedia', art: 'Art references', decision: 'Decisions' },
    style: 'Style book',
    kindLabel: { chapter: 'design doc', wiki: 'encyclopedia', style: 'style book', art: 'art references', decision: 'decision' },
    from: { home: 'LUDYN · Contents', chapter: 'Design doc · {0}', wiki: 'Encyclopedia · {0}', style: 'Style book · {0}', art: 'Art references · {0}', decision: 'Decision wall · {0}' },
    quote: {
      home: 'LUDYN makes this contents page; it is read-only.',
      art: 'LUDYN writes this page from the art references; it is read-only. Pictures are never brought back from here.',
      decision: 'LUDYN writes this page from the decision wall; it is read-only. Edits here are put back; to overturn the decision, use the decision wall in LUDYN.',
    },
    question: 'Question',
    decided: 'Decision',
    options: 'Options then',
    related: 'Related',
    untied: 'Decisions not tied to a chapter',
    groups: { chapter: 'Design doc', wiki: 'Encyclopedia', style: 'Style book', art: 'Art references', decision: 'Decisions' },
    fromLine: 'Source',
    styleLink: 'Style book',
    noRefs: '(no references yet)',
    license: 'License',
    site: 'Site',
    author: 'Author',
    take: 'What to take from it',
  },
} as const;

const fill = (template: string, value: string) => template.replace('{0}', value);

/** The folders pages are put in, by language (reading back tells a copied chapter or encyclopedia page by them). */
export const GDD_FOLDERS = { 'zh-TW': WORDS['zh-TW'].folders, en: WORDS.en.folders } as const;

/** Where the art pages' thumbnails go, inside the art folder (`美術參考/_縮圖/`). */
export const GDD_THUMBS = { 'zh-TW': '_縮圖', en: '_thumbnails' } as const;

/** Windows' reserved file names (as the design doc's file name rule). */
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

/** A page name from a title: characters Windows refuses taken out, spaces trimmed, at most 60 characters. */
export function cleanName(title: string): string {
  let stem = [...title.replace(/[<>:"/\\|?*#^[\]\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim()].slice(0, GDD_NAME_MAX).join('').replace(/[. ]+$/, '');
  if (RESERVED.test(stem)) stem = `${stem}-page`;
  return stem;
}

/** One line of a decision's words: the first line, as a page name may hold it. */
const firstLine = (text: string) => text.split('\n').find((line) => line.trim() !== '')?.trim() ?? '';

/**
 * Every page, named once across the whole folder (Obsidian finds `[[name]]` by file name, so no two pages share one;
 * the later takes its kind: "核心循環（百科）"). Names already used by a page are kept for it while they still come from its
 * title; a page whose title changed takes the new name and keeps the old one in `aliases`.
 */
export function buildPages(sources: GddSources, language: GddLanguage, remembered: ReadonlyMap<string, GddRemembered> = new Map()): GddPage[] {
  const w = WORDS[language];
  const taken = new Set<string>();
  const claim = (wanted: string, kind: Exclude<GddKind, 'home'>, fallback: string): string => {
    const base = wanted === '' ? fallback : wanted;
    const tries = [base, `${base}${language === 'zh-TW' ? `（${w.kindLabel[kind]}）` : ` (${w.kindLabel[kind]})`}`];
    for (const one of tries) {
      if (!taken.has(one.toLowerCase())) {
        taken.add(one.toLowerCase());
        return one;
      }
    }
    for (let n = 2; ; n += 1) {
      const one = `${tries[1]}-${n}`;
      if (!taken.has(one.toLowerCase())) {
        taken.add(one.toLowerCase());
        return one;
      }
    }
  };
  taken.add(w.home.toLowerCase());
  const aliasesOf = (id: string, name: string): string[] => {
    const before = remembered.get(id);
    if (!before) return [];
    const kept = [...before.aliases];
    if (before.name !== name && !kept.includes(before.name)) kept.push(before.name);
    return kept.filter((one) => one !== name);
  };

  // Names first, in a fixed order (chapters, encyclopedia, style books, art, decisions), so the links below can use them.
  const chapterNames = sources.chapters.map((one) => claim(remembered.get(one.id)?.hold ?? cleanName(one.title), 'chapter', one.id));
  const wikiNames = sources.wiki.map((one) => claim(remembered.get(one.id)?.hold ?? cleanName(one.title), 'wiki', one.id));
  const styleNames = sources.styles.map((one) => claim(cleanName(sources.styles.length === 1 ? w.style : `${w.style}${language === 'zh-TW' ? `（${one.board}）` : ` (${one.board})`}`), 'style', one.id));
  const artNames = sources.art.map((one) => claim(cleanName(one.board), 'art', one.id));
  // A decision's file name never changes once written: its date and question.
  const decisionNames = sources.decisions.map((one) => {
    const before = remembered.get(one.id);
    if (before) {
      taken.add(before.name.toLowerCase());
      return before.name;
    }
    return claim(cleanName(`${one.at.slice(0, 10)} ${firstLine(one.question)}`), 'decision', one.id);
  });
  const chapterName = new Map(sources.chapters.map((one, index) => [one.id, chapterNames[index]!]));
  const link = (name: string) => `[[${name}]]`;

  const pages: GddPage[] = [];
  sources.chapters.forEach((one, index) => {
    const name = chapterNames[index]!;
    const body = `# ${one.title}\n${one.body.trim() === '' ? '' : `\n${one.body.replace(/\s+$/, '')}\n`}`;
    pages.push({ id: one.id, kind: 'chapter', name, file: `${w.folders.chapter}/${name}.md`, editable: true, from: fill(w.from.chapter, one.title), aliases: aliasesOf(one.id, name), body });
  });
  sources.wiki.forEach((one, index) => {
    const name = wikiNames[index]!;
    const cited = [...new Set(one.chapterIds)].map((id) => chapterName.get(id)).filter((one): one is string => !!one);
    const body = `# ${one.title}\n\n${one.text.replace(/\s+$/, '')}\n${cited.length > 0 ? `\n${w.fromLine}：${cited.map(link).join('、')}\n` : ''}`;
    pages.push({ id: one.id, kind: 'wiki', name, file: `${w.folders.wiki}/${name}.md`, editable: true, from: fill(w.from.wiki, one.title), aliases: aliasesOf(one.id, name), body });
  });
  sources.styles.forEach((one, index) => {
    const name = styleNames[index]!;
    pages.push({ id: one.id, kind: 'style', name, file: `${name}.md`, editable: true, from: fill(w.from.style, one.board), aliases: aliasesOf(one.id, name), body: `${one.text.replace(/\s+$/, '')}\n` });
  });
  sources.art.forEach((one, index) => {
    const name = artNames[index]!;
    const refs = one.refs.map((ref) => {
      const parts = [ref.take && `${w.take}：${ref.take}`, ref.site && `${w.site}：${ref.site}`, ref.author && `${w.author}：${ref.author}`, `${w.license}：${ref.license}`].filter(Boolean);
      return `- ${ref.url}${parts.length > 0 ? `\n  ${parts.join('\n  ')}` : ''}${ref.thumb ? `\n  ![[${ref.thumb}]]` : ''}`;
    });
    const style = styleNames.length > 0 ? `\n${w.styleLink}：${styleNames.map(link).join('、')}\n` : '';
    const body = `> ${w.quote.art}\n\n# ${one.board}\n\n${refs.length > 0 ? refs.join('\n') : w.noRefs}\n${style}`;
    pages.push({ id: one.id, kind: 'art', name, file: `${w.folders.art}/${name}.md`, editable: false, from: fill(w.from.art, one.board), aliases: aliasesOf(one.id, name), body });
  });
  sources.decisions.forEach((one, index) => {
    const name = decisionNames[index]!;
    const related = [...new Set(one.chapterIds)].map((id) => chapterName.get(id)).filter((one): one is string => !!one);
    const options = one.options.length > 0 ? one.options.map((option) => `- ${option}`).join('\n') : '-';
    const body = [`> ${w.quote.decision}`, '', `## ${w.question}`, '', one.question.trim(), '', `## ${w.decided}`, '', one.decision.trim() || '-', '', `## ${w.options}`, '', options, '', `## ${w.related}`, '', related.length > 0 ? related.map((one) => `- ${link(one)}`).join('\n') : '-', ''].join('\n');
    pages.push({ id: one.id, kind: 'decision', name, file: `${w.folders.decision}/${name}.md`, editable: false, from: fill(w.from.decision, firstLine(one.question).slice(0, 40)), aliases: [], body });
  });

  // The home page: every page by group; the decisions under the chapters they belong to, the rest apart.
  const group = (title: string, names: string[]) => (names.length > 0 ? [`## ${title}`, '', ...names.map((one) => `- ${link(one)}`), ''] : []);
  const untied = sources.decisions.flatMap((one, index) => (one.chapterIds.some((id) => chapterName.has(id)) ? [] : [decisionNames[index]!]));
  const tied = sources.decisions.flatMap((one, index) => (one.chapterIds.some((id) => chapterName.has(id)) ? [decisionNames[index]!] : []));
  const homeBody = [`> ${w.quote.home}`, '', `# ${w.home}`, '', ...group(w.groups.chapter, chapterNames), ...group(w.groups.wiki, wikiNames), ...group(w.groups.style, styleNames), ...group(w.groups.art, artNames), ...group(w.groups.decision, tied), ...group(w.untied, untied)].join('\n');
  pages.unshift({ id: 'home', kind: 'home', name: w.home, file: `${w.home}.md`, editable: false, from: w.from.home, aliases: [], body: homeBody.endsWith('\n') ? homeBody : `${homeBody}\n` });
  return pages;
}

/** The header's own keys, in their order. */
export const HEADER_KEYS = ['id', 'kind', 'from', 'updated', 'editable', 'aliases'] as const;

/** A YAML string kept as it is: quoted when it would otherwise read as something else. */
function yamlString(value: string): string {
  return /^[^\s"'`{}[\],&*#?|<>=!%@:-][^"#:]*$/.test(value) && !/[\s]$/.test(value) ? value : JSON.stringify(value);
}

/**
 * A page as a file: the header, then the body. `others`: header lines the user added in Obsidian (kept, in their order,
 * after LUDYN's own keys).
 */
export function pageText(page: GddPage, updated: string, others: string[] = []): string {
  const lines = ['---', `id: ${page.id}`, `kind: ${page.kind}`, `from: ${yamlString(page.from)}`, `updated: ${updated}`, `editable: ${page.editable ? 'yes' : 'no'}`];
  if (page.aliases.length > 0) lines.push(`aliases: [${page.aliases.map((one) => JSON.stringify(one)).join(', ')}]`);
  return `${[...lines, ...others, '---'].join('\n')}\n${page.body}`;
}

/** A page file's header lines and body (any newline; no header: all body). */
export function splitPage(raw: string): { header: string[]; body: string; had: boolean } {
  const text = raw.replace(/^﻿/, '').replace(/\r\n/g, '\n');
  if (!text.startsWith('---\n')) return { header: [], body: text, had: false };
  const end = text.indexOf('\n---\n', 3);
  if (end < 0) return { header: [], body: text, had: false };
  return { header: text.slice(4, end).split('\n'), body: text.slice(end + 5), had: true };
}

/** A header's value for a key (top-level `key: value` lines only), or null. */
export function headerValue(header: string[], key: string): string | null {
  const line = header.find((one) => one.startsWith(`${key}:`));
  if (line === undefined) return null;
  const value = line.slice(key.length + 1).trim();
  if (value.startsWith('"')) {
    try {
      return JSON.parse(value) as string;
    } catch {
      return value;
    }
  }
  return value;
}

/** The header lines that are not LUDYN's own keys (the user's, kept as they are). */
export function otherHeaderLines(header: string[]): string[] {
  const own = new Set<string>(HEADER_KEYS);
  const out: string[] = [];
  let skipping = false;
  for (const line of header) {
    const key = /^([A-Za-z0-9_-]+):/.exec(line)?.[1];
    if (key !== undefined) skipping = own.has(key);
    if (!skipping) out.push(line);
  }
  return out;
}

/** The page text without its `updated` line: what decides whether a page needs writing again. */
export const contentKey = (text: string) => text.replace(/^updated: .*$/m, '');

/** Every `[[target]]` and `[[target|shown]]` in a text (outside code fences), with the target only. */
export function linksIn(text: string): string[] {
  const out: string[] = [];
  let fenced = false;
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    for (const match of line.matchAll(/\[\[([^\]|#^\n]+)(?:[#^][^\]|\n]*)?(?:\|[^\]\n]*)?\]\]/g)) out.push(match[1]!.trim());
  }
  return out;
}

/** Links that find no page: by file name (without ".md", any folder) or by a page's aliases, compared without case. */
export function brokenLinks(pages: ReadonlyArray<{ name: string; aliases: string[]; text: string; file: string }>): Array<{ file: string; target: string }> {
  const known = new Set(pages.flatMap((one) => [one.name, ...one.aliases].map((name) => name.toLowerCase())));
  return pages.flatMap((one) => linksIn(one.text).filter((target) => !known.has(target.toLowerCase().replace(/\.md$/, '').split('/').at(-1)!)).map((target) => ({ file: one.file, target })));
}
