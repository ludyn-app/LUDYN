import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { TextLine, TextStatus } from '../../shared/game-text.ts';
import type { ApiClient } from '../api.ts';
import { t, type MessageKey } from '../i18n.ts';
import { pagesOf, PAGE_ROWS, ROW_HEIGHT, rowsInSight, scrollTo } from './rows.ts';

/** What the list shows. */
export interface Ask {
  language: string;
  filter: 'all' | Exclude<TextStatus, 'blank'> | 'broken';
  group: string;
  search: string;
}

export interface Lines {
  total: number | null;
  at(index: number): TextLine | undefined;
  indexOf(key: string): number;
  need(from: number, to: number): void;
}

/**
 * The lines of an ask, read a page at a time. `version` goes up when the files changed: what is in sight is read again,
 * and the old rows stay until the new ones are here.
 */
export function useLines(client: ApiClient, projectId: string, ask: Ask, version: number, onFailure: (error: unknown) => void): Lines {
  const kept = useRef({ token: 0, shown: -1, total: null as number | null, pages: new Map<number, TextLine[]>(), loading: new Set<string>(), range: { from: 0, to: 1 } });
  const [, draw] = useState(0);
  const askKey = JSON.stringify(ask);

  const read = useCallback(
    (page: number) => {
      const now = kept.current;
      const { token } = now;
      const id = `${token}:${page}`;
      if (now.loading.has(id) || (now.shown === token && now.pages.has(page))) return;
      now.loading.add(id);
      client
        .gameTextLines(projectId, ask, page * PAGE_ROWS)
        .then((answer) => {
          if (token !== now.token) return;
          if (now.shown !== token) {
            now.pages = new Map();
            now.shown = token;
          }
          now.pages.set(page, answer.lines);
          now.total = answer.total;
          draw((n) => n + 1);
        })
        .catch((error) => token === now.token && onFailure(error))
        .finally(() => now.loading.delete(id));
    },
    // askKey stands for ask.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, projectId, askKey],
  );
  const lastAsk = useRef('');
  useEffect(() => {
    const now = kept.current;
    now.token += 1;
    if (lastAsk.current !== askKey) now.range = { from: 0, to: 1 };
    lastAsk.current = askKey;
    for (const page of pagesOf(now.range)) read(page);
  }, [askKey, version, read]);

  return {
    total: kept.current.total,
    at: (index) => kept.current.pages.get(Math.floor(index / PAGE_ROWS))?.[index % PAGE_ROWS],
    indexOf: (key) => {
      for (const [page, lines] of kept.current.pages) {
        const at = lines.findIndex((line) => line.key === key);
        if (at >= 0) return page * PAGE_ROWS + at;
      }
      return -1;
    },
    need: (from, to) => {
      kept.current.range = { from, to: Math.max(to, from + 1) };
      for (const page of pagesOf({ from, to })) read(page);
    },
  };
}

const MARKS: Record<TextStatus, string> = { done: '●', outdated: '◐', unconfirmed: '?', missing: '○', blank: '–' };

/** A status as a sign and a word, never by colour alone. */
export function StatusMark({ status }: { status: TextStatus }) {
  return (
    <span className="gtstatus" data-status={status}>
      <span aria-hidden="true">{MARKS[status]}</span> {t(`state.text.${status}` as MessageKey)}
    </span>
  );
}

const oneLine = (text: string) => text.replace(/\r?\n/g, ' ⏎ ');

export function LineList({ lines, askKey, isSource, current, onPick, onEdit }: { lines: Lines; askKey: string; isSource: boolean; current: string | null; onPick(key: string): void; onEdit(): void }) {
  const box = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState({ top: 0, height: 600 });
  const total = lines.total ?? 0;
  const { from, to } = rowsInSight(place.top, place.height, total);

  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const measure = () => setPlace((was) => (was.height === element.clientHeight ? was : { ...was, height: element.clientHeight }));
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);
  // Another ask starts at the top.
  useLayoutEffect(() => {
    if (box.current) box.current.scrollTop = 0;
    setPlace((was) => ({ ...was, top: 0 }));
  }, [askKey]);
  useEffect(() => lines.need(from, to));

  const at = current === null ? -1 : lines.indexOf(current);
  const go = (index: number) => {
    const next = Math.min(Math.max(0, index), total - 1);
    const line = lines.at(next);
    if (box.current) box.current.scrollTop = scrollTo(next, box.current.scrollTop, box.current.clientHeight);
    if (line) onPick(line.key);
  };
  const perPage = Math.max(1, Math.floor(place.height / ROW_HEIGHT) - 1);
  const moves: Record<string, number> = { ArrowDown: at + 1, ArrowUp: at - 1, PageDown: at + perPage, PageUp: at - perPage, Home: 0, End: total - 1 };

  return (
    <div
      ref={box}
      className="gtlist"
      role="grid"
      tabIndex={0}
      aria-label={t('name.text.lines')}
      aria-rowcount={total}
      aria-activedescendant={at >= from && at < to ? `gtrow-${at}` : undefined}
      data-testid="text-list"
      data-total={total}
      onScroll={(event) => {
        const top = event.currentTarget.scrollTop;
        setPlace((was) => ({ ...was, top }));
      }}
      onKeyDown={(event) => {
        const next = moves[event.key];
        if (event.key === 'Enter' && at >= 0) (event.preventDefault(), onEdit());
        else if (next !== undefined && total > 0) (event.preventDefault(), go(next));
      }}
    >
      <div className="gtlist__all" role="presentation" style={{ height: total * ROW_HEIGHT }}>
        {Array.from({ length: to - from }, (_, n) => from + n).map((index) => {
          const line = lines.at(index);
          return (
            <div
              key={index}
              id={`gtrow-${index}`}
              className="gtrow"
              role="row"
              aria-rowindex={index + 1}
              aria-selected={index === at}
              style={{ top: index * ROW_HEIGHT, height: ROW_HEIGHT }}
              data-testid="text-row"
              data-key={line?.key}
              data-status={line?.status}
              onClick={() => line && onPick(line.key)}
            >
              {line && (
                <>
                  <span role="gridcell" className="gtrow__head">
                    {(!isSource || line.status === 'blank') && <StatusMark status={line.status} />}
                    <span className="gtrow__key">{line.key}</span>
                    {line.breaks[0] && !line.meant && <span className="gtrow__bad">! {t(`state.textcheck.${line.breaks[0].code}` as MessageKey, { detail: line.breaks[0].detail ?? '' })}</span>}
                    {line.reminders[0] && (line.breaks.length === 0 || line.meant) && <span className="gtrow__hint">{t(`state.textcheck.${line.reminders[0].code}` as MessageKey, { detail: line.reminders[0].detail ?? '' })}</span>}
                  </span>
                  <span role="gridcell" className="gtrow__texts">
                    <span className="gtrow__text">{oneLine(line.source)}</span>
                    {!isSource && <span className="gtrow__text gtrow__text--made">{line.text === '' ? '—' : oneLine(line.text)}</span>}
                  </span>
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
