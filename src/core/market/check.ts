import { figuresOf, footnotesOf, judgeFigure, lookedUpFootnote, manualFootnote, readFootnote, valueText, whoeverEntered, type CiteField, type CiteLanguage, type Figure } from '../../shared/market-cite.ts';
import { MARKET_FIELDS, type MarketCite } from '../../shared/market.ts';

// A member's redraft of a market data chapter: every number it adds or changes has a footnote LUDYN gave, saying that
// very number. What was in the chapter before is the user's business.

export interface SourceProblem {
  code: 'needs_source' | 'source_mismatch';
  number: string;
}

/** A read's values as its footnote writes them, in the order of the fields. */
export const citeFields = (known: Extract<MarketCite, { known: true }>, language: CiteLanguage): CiteField[] =>
  known.kind === 'manual'
    ? [{ field: known.field, text: known.value }]
    : [...known.values].sort((a, b) => MARKET_FIELDS.indexOf(a.field) - MARKET_FIELDS.indexOf(b.field)).map((one) => ({ field: one.field, text: valueText(one.field, one.values, language) }));

/** The footnote line of something this computer knows. */
export const footnoteLine = (cite: string, known: Extract<MarketCite, { known: true }>, language: CiteLanguage): string =>
  known.kind === 'manual'
    ? manualFootnote({ cite, memberName: known.memberName, createdAt: known.createdAt, game: known.game, field: known.field, value: known.value, url: known.url, place: known.place }, language)
    : lookedUpFootnote({ cite, source: known.source, readAt: known.readAt, game: known.game, fields: citeFields(known, language), url: known.url }, language);

/** A value the user entered: whoever the line says that was. A member's name has to be the one that is known. */
const sameLine = (given: string, line: string, known: Extract<MarketCite, { known: true }>): boolean => given === line || (known.kind === 'manual' && known.memberName === null && !line.includes('（隊員') && !line.includes('(member ') && whoeverEntered(given) === whoeverEntered(line));

const footnoteLines = (text: string) => text.split('\n').filter((line) => readFootnote(line) !== null).map((line) => line.trim());

export function sourceProblem(before: string, after: string, cite: (id: string, language: CiteLanguage) => MarketCite): SourceProblem | null {
  const was = footnoteLines(before);
  const earlier = footnotesOf(before);
  const there = footnotesOf(after);
  const languages = ['zh-TW', 'en'] as const;
  // What a footnote stands for: this computer's record; else a footnote that already stood there, as it stood.
  const fieldsOf = (id: string): CiteField[] | null => {
    if (!there.has(id)) return null;
    const known = cite(id, 'zh-TW');
    if (known.known) return citeFields(known, 'zh-TW');
    const old = earlier.get(id);
    return old && old.kind !== 'own' ? old.fields : null;
  };

  // A number that stood there with the same footnotes is not the member's, wherever it stands now.
  const left = new Map<string, number>();
  const key = (one: Figure) => `${one.text} ${one.cites.join(' ')}`;
  for (const one of figuresOf(before)) left.set(key(one), (left.get(key(one)) ?? 0) + 1);
  for (const one of figuresOf(after)) {
    const count = left.get(key(one)) ?? 0;
    if (count > 0) {
      left.set(key(one), count - 1);
      continue;
    }
    // A footnote in the user's own words is not a source a member can give for a new number.
    if (one.cites.every((id) => there.get(id)?.kind === 'own')) return { code: 'needs_source', number: one.text };
    if (judgeFigure(one, fieldsOf).state !== 'ok') return { code: 'source_mismatch', number: one.text };
  }
  // The footnotes it adds or changes are the lines LUDYN gave.
  for (const line of footnoteLines(after)) {
    if (was.includes(line)) continue;
    const note = readFootnote(line)!;
    if (!languages.some((language) => ((known) => known.known && sameLine(footnoteLine(note.cite, known, language), line, known))(cite(note.cite, language)))) return { code: 'source_mismatch', number: `[^${note.cite}]` };
  }
  return null;
}
