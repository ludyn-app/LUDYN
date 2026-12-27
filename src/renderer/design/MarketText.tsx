import { Fragment } from 'react';
import { cellsOf, fieldsIn, judgeFigure, lineKinds, readFootnote, type Figure, type Footnote } from '../../shared/market-cite.ts';
import { t } from '../i18n.ts';
import { piecesOf, segmentsOf, type Quote } from './chapter-text.ts';
import './market.css';

// A paragraph in read mode: tables as tables, a small mark after a number that opens its source, a dashed line under a
// number without one. Other chapters' tables and footnotes are drawn the same.

/** A footnote's mark that was pressed: which one, and where it stands. */
export interface CitePlace {
  cite: string;
  line: number;
  at: number;
}

export interface ChapterMarks {
  /** A chapter for market data: only there a number without a source is pointed out. */
  market: boolean;
  footnotes: ReadonlyMap<string, Footnote>;
  /** Which number each looked-up footnote is shown with (citeNumbers). */
  numbers: ReadonlyMap<string, number>;
  /** The numbers without a source, or with a footnote that is not there. */
  bare: readonly Figure[];
  onCite(place: CitePlace): void;
  onBare(figure: Figure): void;
  onRenewTable(cites: string[]): void;
}

/** The numbers of a market chapter that have no source (only pointed out, never in the way). */
export const bareFigures = (figures: readonly Figure[], footnotes: ReadonlyMap<string, Footnote>): Figure[] =>
  figures.filter((figure) => ['bare', 'unknown'].includes(judgeFigure(figure, fieldsIn(footnotes)).state));

export function ChapterText({ text, line, marks, quotes, flash }: { text: string; line: number; marks: ChapterMarks; quotes: readonly Quote[]; flash: string | null }) {
  const kinds = lineKinds(text.split('\n'));
  const inline = (raw: string, at: number, from: number, as: 'prose' | 'cell' | 'code') =>
    piecesOf(raw, { as, quotes, cites: (cite) => marks.market || marks.footnotes.has(cite), bare: marks.bare.filter((one) => one.line === at), from }).map((piece, key) => {
      const body = piece.cite !== undefined ? <CiteMark cite={piece.cite} number={marks.numbers.get(piece.cite)} footnote={marks.footnotes.get(piece.cite)} onOpen={() => marks.onCite({ cite: piece.cite!, line: at, at: piece.at! })} /> : piece.bare ? <BareNumber figure={piece.bare} onOpen={marks.onBare} /> : piece.text;
      return (
        <Fragment key={key}>
          {piece.quote === undefined ? body : <mark data-flash={flash === piece.quote}>{body}</mark>}
          {piece.ends !== undefined && <span className="dqn">{piece.ends}</span>}
        </Fragment>
      );
    });
  return (
    <>
      {segmentsOf(text).map((segment) => {
        const first = line + segment.line;
        const lines = segment.text.split('\n');
        if (segment.kind === 'footnotes') return <FootnoteLines key={segment.line} lines={lines} first={first} marks={marks} />;
        if (segment.kind === 'table') {
          const cells = (index: number) => cellsOf(lines[index]!).map((cell) => inline(cell.raw.trim(), first + index, cell.at + cell.raw.length - cell.raw.trimStart().length, 'cell'));
          const cites = [...new Set([...segment.text.matchAll(/\[\^([^\]\s]+)\]/g)].map((found) => found[1]!))].filter((cite) => marks.footnotes.get(cite)?.kind === 'looked_up');
          return (
            <div key={segment.line} className="mtable" data-testid="design-table">
              {marks.market && cites.length > 0 && (
                <button type="button" className="dbtn dbtn--sm" data-testid="market-renew-table" onClick={() => marks.onRenewTable(cites)}>
                  {t('do.market.renewTable')}
                </button>
              )}
              <div className="mtable__scroll">
                <table>
                  <thead>
                    <tr>
                      {cells(0).map((cell, index) => (
                        <th key={index}>{cell}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {lines.slice(2).map((_, row) => (
                      <tr key={row}>
                        {cells(row + 2).map((cell, index) => (
                          <td key={index}>{cell}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          );
        }
        return (
          <p key={segment.line} className="ddoc__para">
            {lines.map((one, index) => (
              <Fragment key={index}>
                {index > 0 && '\n'}
                {inline(one, first + index, 0, kinds[segment.line + index] === 'code' ? 'code' : 'prose')}
              </Fragment>
            ))}
          </p>
        );
      })}
    </>
  );
}

function CiteMark({ cite, number, footnote, onOpen }: { cite: string; number: number | undefined; footnote: Footnote | undefined; onOpen(): void }) {
  const kind = footnote?.kind ?? 'gone';
  const said = number === undefined ? t('do.market.openSource') : t('do.market.openSourceOf', { n: number });
  return (
    <button type="button" className="mcite" data-kind={kind} data-cite={cite} data-testid="market-cite" aria-label={said} title={said} onClick={onOpen}>
      <span aria-hidden="true">{kind === 'manual' ? '✎' : kind === 'own' ? cite : kind === 'gone' ? '?' : number}</span>
    </button>
  );
}

function BareNumber({ figure, onOpen }: { figure: Figure; onOpen(figure: Figure): void }) {
  return (
    <button type="button" className="mbare" data-testid="market-bare" title={t('do.market.giveSource')} onClick={() => onOpen(figure)}>
      {figure.text}
    </button>
  );
}

/** The footnotes' own lines: which source, when, which game; pressing one opens the same card. */
function FootnoteLines({ lines, first, marks }: { lines: string[]; first: number; marks: ChapterMarks }) {
  return (
    <ul className="mnotes" data-testid="design-footnotes">
      {lines.map((one, index) => {
        const note = readFootnote(one);
        if (!note) return <li key={index}>{one}</li>;
        return (
          <li key={index}>
            <CiteMark cite={note.cite} number={marks.numbers.get(note.cite)} footnote={note} onOpen={() => marks.onCite({ cite: note.cite, line: first + index, at: 0 })} />
            <span>{note.from === '' ? note.text : [note.kind === 'manual' ? `${t('name.market.manual')} ${note.from}` : note.from, note.when, note.game].filter((part) => part !== '').join('・')}</span>
          </li>
        );
      })}
    </ul>
  );
}
