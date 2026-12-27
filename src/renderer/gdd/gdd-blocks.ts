import type { GddViewShape } from '../../shared/gdd-view.ts';
import { footnotesOf, readFootnote, readMarkdown, tableOf, unescapeMarkdown, type Footnote } from '../../shared/market-cite.ts';

// The GDD tab draws a page from the file itself: headings, lists, quotes, git conflict markers and [[links]]. Only
// what LUDYN writes and what a person commonly types in Obsidian; anything else is a plain paragraph. A market data
// chapter adds tables and footnotes: a footnote's mark is a small number, its line a list item with the same number.

export type GddInline = { kind: 'text'; text: string } | { kind: 'link'; target: string; label: string } | { kind: 'embed'; target: string } | { kind: 'cite'; n: number };
export type GddBlock =
  | { kind: 'heading'; level: number; parts: GddInline[] }
  | { kind: 'para'; parts: GddInline[] }
  | { kind: 'quote'; parts: GddInline[] }
  | { kind: 'list'; ordered: boolean; items: GddInline[][] }
  | { kind: 'marker'; text: string }
  | { kind: 'side'; which: 'a' | 'b'; parts: GddInline[] }
  | { kind: 'code'; text: string }
  | { kind: 'table'; rows: GddInline[][][] }
  | { kind: 'notes'; notes: Array<{ n: number; note: Footnote }> };

/** A footnote's number, or null when the page has no such footnote. */
type NumberOf = (cite: string) => number | null;

/** The marks of a text's footnotes as numbers; a mark without a footnote stays as written. */
function cited(text: string, numberOf: NumberOf): GddInline[] {
  const parts: GddInline[] = [];
  let at = 0;
  for (const found of text.matchAll(/\[\^([^\]\s]+)\]/g)) {
    const n = numberOf(found[1]!);
    if (n === null) continue;
    if (found.index > at) parts.push({ kind: 'text', text: text.slice(at, found.index) });
    parts.push({ kind: 'cite', n });
    at = found.index + found[0].length;
  }
  if (at < text.length) parts.push({ kind: 'text', text: text.slice(at) });
  return parts;
}

/** [[target]], [[target|label]], [[target#part]] and ![[file]] in one line, and its footnote marks. */
export function inline(line: string, numberOf: NumberOf = () => null): GddInline[] {
  return links(line).flatMap((part) => (part.kind === 'text' ? cited(part.text, numberOf) : [part]));
}

function links(line: string): GddInline[] {
  const parts: GddInline[] = [];
  const pattern = /(!?)\[\[([^\]|]+?)(?:\|([^\]]+))?\]\]/g;
  let at = 0;
  for (const found of line.matchAll(pattern)) {
    if (found.index > at) parts.push({ kind: 'text', text: line.slice(at, found.index) });
    const target = found[2]!.trim();
    if (found[1] === '!') parts.push({ kind: 'embed', target });
    else parts.push({ kind: 'link', target, label: (found[3] ?? target.replace(/#.*$/, '')).trim() });
    at = found.index + found[0].length;
  }
  if (at < line.length) parts.push({ kind: 'text', text: line.slice(at) });
  return parts.map((part) => (part.kind === 'text' ? { ...part, text: part.text.replace(/\*\*(.+?)\*\*/g, '$1') } : part));
}

export function blocks(body: string): GddBlock[] {
  const out: GddBlock[] = [];
  let side: 'a' | 'b' | null = null;
  let fence: string[] | null = null;
  let paragraph: string[] = [];
  // Numbered in the order the page points to them.
  const there = footnotesOf(body.replace(/\r\n/g, '\n'));
  const isNote = (line: string) => there.has(readFootnote(line)?.cite ?? '');
  const order: string[] = [];
  const numberOf: NumberOf = (cite) => {
    if (!there.has(cite)) return null;
    if (!order.includes(cite)) order.push(cite);
    return order.indexOf(cite) + 1;
  };
  const cut = (text: string) => inline(text, numberOf).map((part) => (part.kind === 'text' ? { ...part, text: readMarkdown(part.text) } : part));
  const cell = (raw: string) => inline(raw.replace(/\\\|/g, '|'), numberOf).map((part) => (part.kind === 'text' ? { ...part, text: unescapeMarkdown(part.text) } : part));
  const flush = () => {
    // A table stands between the lines around it; lines with | that are not a whole table stay a paragraph.
    let rest: string[] = [];
    const para = () => {
      if (rest.length) out.push({ kind: 'para', parts: cut(rest.join(' ')) });
      rest = [];
    };
    for (let at = 0; at < paragraph.length; ) {
      let end = at;
      while (end < paragraph.length && /^\s*\|/.test(paragraph[end]!)) end += 1;
      const rows = end > at ? tableOf(paragraph.slice(at, end).join('\n')) : null;
      if (rows) (para(), out.push({ kind: 'table', rows: rows.map((row) => row.map(cell)) }), (at = end));
      else rest.push(paragraph[at++]!);
    }
    para();
    paragraph = [];
  };
  for (const raw of body.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.replace(/\s+$/, '');
    if (fence) {
      if (/^```/.test(line)) (out.push({ kind: 'code', text: fence.join('\n') }), (fence = null));
      else fence.push(raw);
      continue;
    }
    if (/^```/.test(line)) {
      flush();
      fence = [];
      continue;
    }
    if (/^<{7}( |$)/.test(line)) (flush(), out.push({ kind: 'marker', text: line }), (side = 'a'));
    else if (/^={7}$/.test(line) && side) (flush(), out.push({ kind: 'marker', text: line }), (side = 'b'));
    else if (/^>{7}( |$)/.test(line) && side) (flush(), out.push({ kind: 'marker', text: line }), (side = null));
    else if (side) {
      if (line !== '') out.push({ kind: 'side', which: side, parts: inline(line, numberOf) });
    } else if (line === '' || isNote(line)) flush();
    else if (/^#{1,6} /.test(line)) (flush(), out.push({ kind: 'heading', level: line.indexOf(' '), parts: cut(line.replace(/^#+ /, '')) }));
    else if (/^> ?/.test(line)) (flush(), out.push({ kind: 'quote', parts: cut(line.replace(/^> ?/, '')) }));
    else if (/^\s*([-*]|\d+\.) /.test(line)) {
      flush();
      const ordered = /^\s*\d+\. /.test(line);
      const item = cut(line.replace(/^\s*([-*]|\d+\.) /, ''));
      const last = out.at(-1);
      if (last?.kind === 'list' && last.ordered === ordered) last.items.push(item);
      else out.push({ kind: 'list', ordered, items: [item] });
    } else if (/^\s+/.test(line) && out.at(-1)?.kind === 'list' && paragraph.length === 0) {
      // A line under a list item (the art page's ![[thumbnail]]) belongs to that item.
      const last = out.at(-1) as Extract<GddBlock, { kind: 'list' }>;
      last.items.at(-1)!.push({ kind: 'text', text: ' ' }, ...cut(line.trim()));
    } else paragraph.push(line);
  }
  if (fence) out.push({ kind: 'code', text: fence.join('\n') });
  flush();
  // The footnotes stand at the end, those nobody points to last.
  for (const cite of there.keys()) numberOf(cite);
  if (order.length > 0) out.push({ kind: 'notes', notes: order.map((cite, index) => ({ n: index + 1, note: there.get(cite)! })) });
  return out;
}

/** Which page a link names: by its name or one of its aliases, the folder part and #part left off, case ignored. */
export function linkTargets(view: Pick<GddViewShape, 'pages' | 'copies' | 'own'>): Map<string, string> {
  const map = new Map<string, string>();
  const key = (name: string) => name.toLowerCase();
  for (const page of view.pages) for (const alias of page.aliases) if (!map.has(key(alias))) map.set(key(alias), page.id);
  for (const page of [...view.own, ...view.copies]) map.set(key(page.name), page.id);
  for (const page of view.pages) map.set(key(page.name), page.id);
  return map;
}

export function resolveLink(targets: Map<string, string>, target: string): string | null {
  const name = target.replace(/#.*$/, '').replace(/\.md$/i, '').split('/').at(-1)!.trim().toLowerCase();
  return targets.get(name) ?? null;
}
