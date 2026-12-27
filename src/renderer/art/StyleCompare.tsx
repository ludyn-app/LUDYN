import { useEffect, useState } from 'react';
import { nearestMain, USED_COLOURS } from '../../shared/colour.ts';
import type { ApiClient } from '../api.ts';
import { picturesOfLatestTurnIn } from '../handover-pictures.ts';
import { t } from '../i18n.ts';
import { paletteOf } from './StyleBook.tsx';
import type { StyleContent } from './types.ts';
import './art.css';

// "和風格書的對照" on an art turn-in (art references, third version). The delivered picture beside the references the member
// compared with; the picture's five largest colours each with its nearest main colour, in the palette or far from it
// (CIEDE2000 within 10, worked out here, on this computer); do / don't as the member ticked them, said to be its own
// word. LUDYN gives no verdict: 收下 and 退回再做 are the desk's own, as for any turn-in.

interface Book {
  boardId: string;
  boardName: string;
  version: number;
  colours: StyleContent['colours'];
  refs: Array<{ id: string; name: string }>;
  ticks: Array<{ text: string; dont: boolean; has: boolean }>;
  by: string | null;
}

export function StyleCompare({ client, questId }: { client: ApiClient; questId: string }) {
  const [books, setBooks] = useState<Book[]>([]);
  const [delivered, setDelivered] = useState<string | null>(null);
  const [used, setUsed] = useState<string[] | null>(null);
  const [refPictures, setRefPictures] = useState<Record<string, string>>({});
  useEffect(() => {
    let alive = true;
    const made: string[] = [];
    void client
      .styleComparison(questId)
      .then(async (read) => {
        if (!alive || read.books.length === 0) return;
        setBooks(read.books);
        const quest = await client.getQuest(questId);
        const first = picturesOfLatestTurnIn(quest.pictures)[0];
        if (first) {
          const url = await client.pictureUrl(first.id);
          made.push(url);
          if (alive) {
            setDelivered(url);
            setUsed(await paletteOf([url], USED_COLOURS));
          }
        }
        const pairs = await Promise.all(read.books.flatMap((book) => book.refs).map(async (ref) => [ref.id, await client.artFileUrl(ref.id, 'file').catch(() => null)] as const));
        for (const [, url] of pairs) if (url) made.push(url);
        if (alive) setRefPictures(Object.fromEntries(pairs.filter((pair): pair is readonly [string, string] => pair[1] !== null)));
      })
      .catch(() => {});
    return () => {
      alive = false;
      for (const url of made) URL.revokeObjectURL(url);
    };
  }, [client, questId]);
  if (books.length === 0) return null;
  return (
    <>
      {books.map((book) => (
        <section key={book.boardId} className="sbcompare" data-testid="style-compare" data-board={book.boardId}>
          <h4>
            {t('name.sb.against')}
            <small>
              {t('name.sb.book')}：{book.boardName}・{t('name.sb.version', { v: book.version })}
            </small>
          </h4>
          <div className="sbcompare__pics">
            <figure>
              <figcaption>{t('name.sb.delivered')}</figcaption>
              {delivered ? <img src={delivered} alt={t('name.sb.delivered')} data-testid="style-compare-delivered" /> : <span className="sbcompare__none" />}
            </figure>
            <figure>
              <figcaption>{t('name.sb.inBook')}</figcaption>
              <div className="sbcompare__refs">
                {book.refs.map((ref) => (refPictures[ref.id] ? <img key={ref.id} src={refPictures[ref.id]} alt={ref.name} data-testid="style-compare-ref" /> : <span key={ref.id} className="sbcompare__none" title={ref.name} />))}
              </div>
            </figure>
          </div>
          <h5>
            {t('name.sb.used')}
            <small>{t('say.sb.usedHow')}</small>
          </h5>
          <ul className="sbcompare__used" data-testid="style-compare-used">
            {(used ? nearestMain(used, book.colours) : []).map((one) => (
              <li key={one.hex} data-in={one.inPalette} data-testid="style-compare-colour">
                <i style={{ background: one.hex }} />
                <code>{one.hex}</code>
                {one.nearest && (
                  <>
                    <span aria-hidden="true">→</span>
                    <i style={{ background: one.nearest.hex }} />
                    <code>{one.nearest.hex}</code>
                    <span>{one.nearest.label}</span>
                  </>
                )}
                <span className={one.inPalette ? 'sbcompare__in' : 'sbcompare__far'}>{one.inPalette ? t('name.sb.inPalette') : t('name.sb.farFromPalette')}</span>
              </li>
            ))}
          </ul>
          {book.ticks.length > 0 && (
            <>
              <h5>
                {t('name.sb.do')}／{t('name.sb.dont')}
                <small>{t('say.sb.tickedBy', { name: book.by ?? '' })}</small>
              </h5>
              <ul className="sbcompare__ticks" data-testid="style-compare-ticks">
                {book.ticks.map((one) => (
                  <li key={one.text}>
                    <b>{one.has ? t('name.sb.yes') : t('name.sb.no')}</b>
                    {one.text}
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      ))}
    </>
  );
}
