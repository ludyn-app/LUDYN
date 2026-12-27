import { useEffect, useState, type ReactNode } from 'react';
import { whenIn } from '../../shared/when.ts';
import type { ApiClient } from '../api.ts';
import { getLocale, t, type MessageKey } from '../i18n.ts';
import { failureText } from '../ui.tsx';
import { DiffBlocks } from './DiffBlocks.tsx';
import type { DiffLine } from './redraft-view.ts';
import { useSidePanel } from '../PanelColumn.tsx';

// Page 10, this chapter's history. It takes the place of the chapter list and the waiting column: every version on the
// left (300 px) with where it came from, the newest on top marked 現在用的; the chapter on the right shows the picked
// version against the one in use, drawn as the redraft is (struck through: in use now; underlined: this version), and
// 拿回來 makes it the chapter's version without asking first (the one in use stays in the history). Under a 900 px content
// width the list and the version take turns.

/** The history column's width and the content width under which the list and the version take turns. */
export const HISTORY_WIDTH = 300;
export const HISTORY_BESIDE = 900;

export interface HistoryRow {
  revision: number;
  source: 'user' | 'member_redraft' | 'outside' | 'git' | 'gdd';
  keptOnly: boolean;
  authorKind: 'user' | 'member';
  authorId: string;
  at: string;
}

const SOURCE: Record<HistoryRow['source'], MessageKey> = {
  user: 'name.design.historySource.user',
  member_redraft: 'name.design.historySource.member_redraft',
  outside: 'name.design.historySource.outside',
  git: 'name.design.historySource.git',
  gdd: 'name.design.historySource.gdd',
};

/** 今天 15:12, 昨天 18:02, else the date and time; the day words come from the browser (Intl), not new text. */
export const whenOf = (at: Date, now: Date): string => whenIn(at, now, getLocale());

export function ChapterHistory({ client, projectId, chapterId, history, inUse, current, width, head, nameOf, onChanged }: { client: ApiClient; projectId: string; chapterId: string; history: HistoryRow[]; inUse: number; current: string; width: number; head: ReactNode; nameOf: (memberId: string) => string; onChanged(): void }) {
  // Resizable (resizable panels, batch 2).
  const histSide = useSidePanel('planning', 'doc.history', t('name.panel.docHistory'), 'left');
  const rows = [...history].reverse();
  // The version opened (null: none yet; the one in use is shown beside the list).
  const [picked, setPicked] = useState<number | null>(null);
  const [version, setVersion] = useState<{ revision: number; diff: DiffLine[] } | null>(null);
  const [brought, setBrought] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const showing = picked ?? inUse;
  useEffect(() => {
    setVersion(null);
    if (showing === inUse) return;
    let live = true;
    void client
      .designChapterVersion(projectId, chapterId, showing)
      .then((read) => live && setVersion({ revision: read.revision, diff: read.diff }))
      .catch((error) => live && setFailure(failureText(error)));
    return () => void (live = false);
  }, [client, projectId, chapterId, showing, inUse]);
  const label = (row: HistoryRow) => (row.keptOnly ? t('name.design.historySource.kept') : t(SOURCE[row.source], { name: row.authorKind === 'member' ? nameOf(row.authorId) : '' }));
  const when = (at: string) => whenOf(new Date(at), new Date());
  const bringBack = async (revision: number) => {
    setFailure(null);
    try {
      const done = await client.bringBackDesignVersion(projectId, chapterId, revision);
      if (!done.written) return setFailure(t('say.design.changedOutsideTitle'));
      setBrought(true);
      setPicked(done.revision ?? null);
      onChanged();
    } catch (error) {
      setFailure(failureText(error));
    }
  };
  const beside = width >= HISTORY_BESIDE;
  const row = rows.find((one) => one.revision === showing) ?? null;
  const showList = beside || picked === null;
  const showVersion = beside || picked !== null;
  const lines: DiffLine[] = showing === inUse ? current.replace(/\r\n/g, '\n').split('\n').map((line) => ({ op: 'same', line })) : (version?.diff ?? []);
  return (
    <>
      {showList && (
        <>
        <aside className={`dcol dhist ${beside ? '' : 'dcol--full'}`} style={beside ? { width: histSide.width } : undefined} aria-label={t('do.design.history')} data-testid="design-history">
          <div className="ddoc__head">
            <span className="ddoc__name">{t('do.design.history')}</span>
          </div>
          <div className="dhist__rows">
            {rows.map((one, index) => (
              <button key={one.revision} type="button" className="dhist__row" data-testid="design-history-row" data-revision={one.revision} aria-current={beside && one.revision === showing} onClick={() => (setBrought(false), setFailure(null), setPicked(one.revision))}>
                <b>{when(one.at)}</b>
                <span className="dsay">{label(one)}</span>
                {index === 0 && (
                  <span className="dsay" data-testid="design-history-in-use">
                    {t('name.design.inUse')}
                  </span>
                )}
              </button>
            ))}
          </div>
        </aside>
        {beside && histSide.edge}
        </>
      )}
      {showVersion && (
        <section className="dcol dcol--full ddoc" data-testid="design-history-version" data-revision={showing}>
          {beside ? (
            head
          ) : (
            <div className="dhist__back">
              <button type="button" className="dico" aria-label={t('do.cast.back')} data-testid="design-history-back" onClick={() => (setBrought(false), setPicked(null))}>
                ←
              </button>
              <b>{t('do.design.history')}</b>
            </div>
          )}
          {!beside && head}
          {brought && showing === inUse && (
            <div className="drd__note" role="status" data-testid="design-history-brought">
              <b>{t('say.design.broughtBack')}</b>
            </div>
          )}
          {row && showing !== inUse && (
            <div className="drd__note" data-testid="design-history-picked">
              <div className="drd__row">
                <b>{`${when(row.at)}・${label(row)}`}</b>
                <span className="dsp" />
                <button type="button" className="dbtn" data-testid="design-history-bring-back" disabled={version === null} onClick={() => void bringBack(row.revision)}>
                  {t('do.design.bringBack')}
                </button>
              </div>
              <div className="dsay drd__ink">{t('say.design.bringBackNote')}</div>
            </div>
          )}
          {failure && (
            <p className="dpage__fail" role="alert">
              {failure}
            </p>
          )}
          <div className="drd__body" data-testid="design-history-diff">
            {showing !== inUse && version && <div className="dsay">{t('say.design.historyDiffNote')}</div>}
            <DiffBlocks lines={lines} testId="design-history-change" />
          </div>
        </section>
      )}
    </>
  );
}
