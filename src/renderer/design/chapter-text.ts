import { escapesIn, tableOf, type Figure, type Footnote } from '../../shared/market-cite.ts';
import type { Block } from './layout.ts';

// How read mode draws a paragraph's text: its tables, its footnotes, the marks after a number, and the quotes of the
// waiting cards. The blocks themselves keep their text as it is in the file, so finding a passage again works on the
// same text as before. Pure, so it can be tested without a window.

/** The line of the chapter's text each block starts on. */
export function blockStarts(text: string, blocks: readonly Block[]): number[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let at = 0;
  return blocks.map((block) => {
    const own = block.text.split('\n');
    const found = lines.findIndex((line, index) => index >= at && (block.kind === 'heading' ? /^#{1,6}\s/.test(line) && line.replace(/^#+\s+/, '').trim() === block.text : own.every((one, offset) => lines[index + offset] === one)));
    const start = found < 0 ? at : found;
    at = start + own.length;
    return start;
  });
}

export type Segment = { kind: 'prose' | 'table' | 'footnotes'; /** Counted from the paragraph's first line. */ line: number; text: string };

const isTableLine = (line: string) => /^\s*\|/.test(line);
const isFootnoteLine = (line: string) => /^ {0,3}\[\^[^\]\s]+\]:/.test(line);

/** A paragraph as its prose, tables and footnotes. One that starts a code block is left whole. */
export function segmentsOf(text: string): Segment[] {
  if (/^ {0,3}(`{3,}|~{3,}|<!--)/.test(text)) return [{ kind: 'prose', line: 0, text }];
  const out: Segment[] = [];
  text.split('\n').forEach((line, index) => {
    const kind = isTableLine(line) ? 'table' : isFootnoteLine(line) ? 'footnotes' : 'prose';
    const last = out.at(-1);
    if (last?.kind === kind) last.text += `\n${line}`;
    else out.push({ kind, line: index, text: line });
  });
  // Lines with | that are not a whole table are shown as they were written.
  return out.map((one) => (one.kind === 'table' && tableOf(one.text) === null ? { ...one, kind: 'prose' } : one));
}

/**
 * The numbers the marks of looked-up footnotes are shown with: 1, 2, … as they first come in the chapter, the same at the
 * number and in the list of sources. A number the user's own footnotes already have ([^1]) is left to them. They are for
 * the screen only: the file keeps its own marks.
 */
export function citeNumbers(text: string, footnotes: ReadonlyMap<string, Pick<Footnote, 'kind'>>): Map<string, number> {
  const numbers = new Map<string, number>();
  let next = 0;
  const lines = text.split('\n');
  for (const line of [...lines.filter((one) => !isFootnoteLine(one)), ...lines.filter(isFootnoteLine)]) {
    for (const [, cite] of line.matchAll(/\[\^([^\]\s]+)\]/g)) {
      if (numbers.has(cite!) || footnotes.get(cite!)?.kind !== 'looked_up') continue;
      do next += 1;
      while (footnotes.has(String(next)));
      numbers.set(cite!, next);
    }
  }
  return numbers;
}

export interface Quote {
  quote: string;
  n: number;
}

export interface Piece {
  text: string;
  /** Inside a card's quote; `ends`: the card's number is shown after this piece. */
  quote?: string;
  ends?: number;
  /** A footnote's mark stands here instead of text. */
  cite?: string;
  /** Where the mark starts in the line. */
  at?: number;
  /** A number without a source. */
  bare?: Figure;
}

/**
 * One stretch of text cut where its quotes, footnote marks and unsourced numbers begin and end. All of them are found in
 * the text as it is in the file; only what is shown leaves out the backslashes of Markdown's escapes (US\$9.99), never
 * those of code.
 */
export function piecesOf(text: string, marks: { quotes: readonly Quote[]; cites(cite: string): boolean; bare: readonly Figure[]; /** Where `text` starts in the figures' line. */ from?: number; as?: 'prose' | 'cell' | 'code' }): Piece[] {
  const shift = marks.from ?? 0;
  const hidden = new Set(marks.as === 'code' ? [] : escapesIn(text, marks.as === 'cell'));
  const shown = (from: number, to: number) => {
    let out = '';
    for (let at = from; at < to; at += 1) if (!hidden.has(at)) out += text[at];
    return out;
  };
  const quoted: Array<{ from: number; to: number; quote: string; n: number }> = [];
  for (let at = 0; at < text.length; ) {
    const next = marks.quotes.filter((one) => one.quote !== '').map((one) => ({ ...one, from: text.indexOf(one.quote, at) })).filter((one) => one.from >= 0).sort((a, b) => a.from - b.from)[0];
    if (!next) break;
    at = next.from + next.quote.length;
    quoted.push({ from: next.from, to: at, quote: next.quote, n: next.n });
  }
  const refs = [...text.matchAll(/\[\^([^\]\s]+)\]/g)].filter((found) => marks.cites(found[1]!)).map((found) => ({ from: found.index, to: found.index + found[0].length, cite: found[1]! }));
  const bare = marks.bare.map((figure) => ({ from: figure.from - shift, to: figure.to - shift, figure })).filter((one) => one.from >= 0 && one.to <= text.length);
  const cuts = [...new Set([0, text.length, ...[...quoted, ...refs, ...bare].flatMap((one) => [one.from, one.to])])].sort((a, b) => a - b);
  const pieces: Piece[] = [];
  for (let index = 0; index + 1 < cuts.length; index += 1) {
    const [from, to] = [cuts[index]!, cuts[index + 1]!];
    const inside = <T extends { from: number; to: number }>(list: readonly T[]) => list.find((one) => one.from <= from && to <= one.to);
    const [quote, ref, figure] = [inside(quoted), inside(refs), inside(bare)];
    if (ref && from !== ref.from) {
      // A quote that ends inside a mark still shows its number after it.
      if (quote?.to === to) pieces.at(-1)!.ends = quote.n;
      continue;
    }
    pieces.push({ text: ref ? '' : shown(from, to), ...(quote ? { quote: quote.quote, ...(quote.to === to ? { ends: quote.n } : {}) } : {}), ...(ref ? { cite: ref.cite, at: shift + ref.from } : {}), ...(figure ? { bare: figure.figure } : {}) });
  }
  return pieces;
}
