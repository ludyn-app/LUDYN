import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Project } from '../../shared/api-types.ts';
import type { ApiClient } from '../api.ts';
import { failureText } from '../failure.tsx';
import { t } from '../i18n.ts';
import { blocksOf } from './layout.ts';

// The first time a design doc already in the project is opened on this computer (the whole doc at once). A state of the
// design doc page itself, not part of the start form: a block at the top with the sentences and 看過了，開始用 (the one
// vermilion), every chapter listed with how many characters it has, each opened read only. Before the user confirms
// there is no asking a member and no starting work from it.

/** Under this content width the chapter list folds away. */
const LIST_FROM = 640;

interface FirstLook {
  folder: string;
  title: string;
  chapters: Array<{ file: string; title: string; characters: number; text: string; hasHead: boolean }>;
}

export function FirstOpenPage({ client, project, folder, onBack, onConfirmed }: { client: ApiClient; project: Project; folder: string | null; onBack(): void; onConfirmed(): void }) {
  const [look, setLook] = useState<FirstLook | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [openList, setOpenList] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [width, setWidth] = useState(0);
  const pageRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const node = pageRef.current;
    if (!node) return;
    const measure = () => setWidth(node.clientWidth - 32);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    void client
      .designFirstLook(project.id, folder)
      .then((read) => {
        setLook(read);
        setCurrent(read.chapters[0]?.file ?? null);
      })
      .catch((error) => setFailure(failureText(error)));
  }, [client, project.id, folder]);
  const confirm = async () => {
    setBusy(true);
    setFailure(null);
    try {
      await client.confirmDesignDoc(project.id, look?.folder ?? folder ?? undefined);
      onConfirmed();
    } catch (error) {
      setFailure(failureText(error));
    } finally {
      setBusy(false);
    }
  };
  const chapter = look?.chapters.find((one) => one.file === current) ?? null;
  const listShown = width >= LIST_FROM || openList;
  const onlyList = width < LIST_FROM && openList;
  const blocks = chapter ? blocksOf(chapter.text) : [];
  return (
    <main className="page dpage" data-testid="design-first-open" ref={pageRef}>
      <header className="dpage__head">
        <button type="button" className="dpage__back" aria-label={t('do.cast.back')} data-testid="design-back" onClick={onBack}>
          ←
        </button>
        <h2 className="dpage__title" data-testid="design-page-title">
          {t('name.design.doc')}・{look?.title || project.name}
        </h2>
      </header>
      {look && (
        <div className="dfirst" role="status" data-testid="design-first-strip">
          <b>{t('say.design.firstOpen', { n: look.chapters.length })}</b>
          {look.chapters.some((one) => !one.hasHead) && <span data-testid="design-first-heads">{t('say.design.firstOpenHeader')}</span>}
          <span>{t('say.design.firstOpenRead')}</span>
          <div className="dfirst__row">
            {width < LIST_FROM && (
              <button type="button" className="dbtn" aria-expanded={openList} data-testid="design-first-chapters" onClick={() => setOpenList(!openList)}>
                {t('name.design.chapterList')} ▾
              </button>
            )}
            <span className="dsp" />
            <button type="button" className="button button--primary" data-testid="design-first-confirm" disabled={busy} onClick={() => void confirm()}>
              {t('do.design.confirm')}
            </button>
          </div>
          {failure && <p className="dpage__fail" role="alert">{failure}</p>}
        </div>
      )}
      <div className="dpage__cols">
        {look && listShown && (
          <aside className={`dcol dchap ${onlyList ? 'dcol--full' : ''}`} aria-label={t('name.design.chapterList')} data-testid="design-first-list">
            <div className="dchap__list">
              {look.chapters.map((one) => (
                <button key={one.file} type="button" className="dchap__row" data-testid="design-first-chapter" data-on={one.file === current} aria-current={one.file === current} onClick={() => (setCurrent(one.file), setOpenList(false))}>
                  <b>{one.title}</b>
                  <span className="dsay">{t('name.design.characters', { n: one.characters })}</span>
                </button>
              ))}
            </div>
          </aside>
        )}
        {chapter && !onlyList && (
          <section className="dcol ddoc" data-testid="design-first-chapter-view">
            <div className="ddoc__head">
              <span className="ddoc__name">{chapter.title}</span>
              <span className="dsay">{t('name.design.characters', { n: chapter.characters })}</span>
            </div>
            <div className="ddoc__body" data-testid="design-first-read">
              {blocks.map((block, index) =>
                block.kind === 'heading' ? (
                  <h3 key={index} data-level={block.level}>
                    {block.text}
                  </h3>
                ) : (
                  <p key={index} className="ddoc__para">
                    {block.text}
                  </p>
                ),
              )}
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
