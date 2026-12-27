import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { GddKind, GddPageEntry, GddPageShape, GddViewShape } from '../../shared/gdd-view.ts';
import { unescapeMarkdown } from '../../shared/market-cite.ts';
import { ApiCallError, type ApiClient } from '../api.ts';
import { failureText } from '../failure.tsx';
import type { LiveData } from '../data.ts';
import { DiffBlocks } from '../design/DiffBlocks.tsx';
import { whenOf } from '../design/ChapterHistory.tsx';
import { t } from '../i18n.ts';
import { blocks, linkTargets, resolveLink, type GddInline } from './gdd-blocks.ts';
import './gdd.css';
import { KeepWhere } from '../KeepWhere.tsx';

// 企劃室's GDD tab: the project's gdd/ folder read as LUDYN draws it, three columns (contents, the page, linking here).
// Reading only: a change made in the folder counts once the boss says 是我改的; everything else is changed where it lives
// (到{place}改). No sync words, no sync button.

/** Below these widths the side column goes, then the contents become a drawer. */
export const GDD_SIDE_FROM = 1100;
export const GDD_TREE_FROM = 720;
const OBSIDIAN_SITE = 'https://obsidian.md/';

type Navigate = {
  /** 到企劃書改 / 到企劃書整理 / 也刪掉這一章…: the design doc at this chapter. */
  onOpenChapter(chapterId: string): void;
  /** 到百科改: the Shelf's encyclopedia. */
  onOpenWiki(): void;
  /** 到風格書改 / 到美術參考改: the art tab. */
  onOpenArt(): void;
  /** 到決策牆. */
  onOpenWall(): void;
  /** 看{name}改的: My Desk, where the waiting tray is. */
  onOpenDesk(): void;
};

const SECTIONS: Array<Exclude<GddKind, 'home'> | 'own'> = ['chapter', 'wiki', 'style', 'art', 'decision', 'own'];

function kindName(kind: GddKind | 'own' | 'copy'): string {
  return { home: t('name.gdd.home'), chapter: t('name.design.doc'), wiki: t('name.wiki'), style: t('name.sb.book'), art: t('name.art.refs'), decision: t('name.gdd.decisions'), own: t('name.gdd.own'), copy: t('name.design.doc') }[kind];
}

function placeName(kind: GddKind | 'own' | 'copy'): string {
  return { home: '', chapter: t('name.design.doc'), wiki: t('name.wiki'), style: t('name.sb.book'), art: t('name.art.refs'), decision: t('name.shelf.wall'), own: '', copy: t('name.design.doc') }[kind];
}

/** "2026-12-12 14:31" (a page header's updated) or an ISO time, as the rest of LUDYN says times. */
function stamp(at: string | null | undefined): string {
  if (!at) return '';
  const date = new Date(/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(at) ? at.replace(' ', 'T') : at);
  return Number.isNaN(date.getTime()) ? at : whenOf(date, new Date());
}

/** Git conflict markers at the start of a line (the 我來合併 box: 是我改的 stays off while any is left). */
const MARKERS = /^(<{7}|={7}|>{7})/m;

function failed(error: unknown): string {
  if (error instanceof ApiCallError && error.code === 'conflict_markers') return t('say.gdd.markersLeft');
  return failureText(error);
}

export function GddPage({ client, data, projectId, nav }: { client: ApiClient; data: LiveData; projectId: string; nav: Navigate }) {
  const [view, setView] = useState<GddViewShape | null>(null);
  const [pageId, setPageId] = useState('home');
  const [history, setHistory] = useState<string[]>([]);
  const [page, setPage] = useState<GddPageShape | null>(null);
  const [open, setOpen] = useState<null | 'create' | 'menu' | 'diff' | 'putBack' | 'noObsidian' | 'merge'>(null);
  const [merged, setMerged] = useState('');
  const [putBack, setPutBack] = useState<{ text: string; at: string } | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [headerOpen, setHeaderOpen] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [width, setWidth] = useState(1366);
  const box = useRef<HTMLDivElement>(null);

  const load = useCallback(() => void client.gdd(projectId).then(setView).catch((error) => setFailure(failed(error))), [client, projectId]);
  useEffect(load, [load]);
  useEffect(() => data.onEvent((event) => (event.topic === 'gdd.changed' ? load() : undefined)), [data, load]);
  const known = view?.folder ? [...view.pages.map((one) => one.id), ...view.copies.map((one) => one.id), ...view.own.map((one) => one.id)] : [];
  const here = known.includes(pageId) ? pageId : 'home';
  const viewKey = view ? JSON.stringify([view.status, view.pages.map((one) => [one.id, one.updated, one.change?.state, one.missing, one.name])]) : '';
  useEffect(() => {
    if (!view?.folder) return setPage(null);
    let live = true;
    client
      .gddPage(projectId, here)
      .then((read) => live && setPage(read))
      .catch((error) => live && setFailure(failed(error)));
    return () => {
      live = false;
    };
    // The page is read again whenever the folder's state changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, projectId, here, viewKey]);
  useEffect(() => {
    const node = box.current;
    if (!node) return;
    const watch = new ResizeObserver(() => setWidth(node.clientWidth));
    watch.observe(node);
    return () => watch.disconnect();
  }, [view?.folder]);

  const go = (id: string) => {
    if (id === here) return;
    setHistory((list) => [...list, here]);
    setPageId(id);
    setDrawer(false);
  };
  const back = () => {
    const previous = history.at(-1);
    if (!previous) return;
    setHistory((list) => list.slice(0, -1));
    setPageId(previous);
  };
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.altKey && event.key === 'ArrowLeft' && history.length && open === null) (event.preventDefault(), back());
      else if (event.key === 'Escape' && open !== null && !busy) setOpen(null);
      else if (event.key === 'Escape' && drawer) setDrawer(false);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });

  const act = async (run: () => Promise<GddViewShape>) => {
    setBusy(true);
    setFailure(null);
    try {
      setView(await run());
      setOpen(null);
    } catch (error) {
      setFailure(failed(error));
    } finally {
      setBusy(false);
    }
  };
  const openInObsidian = async (target: string) => {
    if (!(await window.ludynShell.openInObsidian(target))) setOpen('noObsidian');
  };

  const targets = useMemo(() => (view ? linkTargets(view) : new Map<string, string>()), [view]);
  const nameOf = (id: string) => view?.pages.find((one) => one.id === id)?.name ?? view?.own.find((one) => one.id === id)?.name ?? view?.copies.find((one) => one.id === id)?.name ?? id;

  if (!view) return failure ? <p className="dpage__fail" role="alert">{failure}</p> : null;
  if (!view.folder || !view.path) {
    return (
      <div className="gddtab" data-testid="gdd-tab">
        <div className="gddfirst" data-testid="gdd-first">
          <h3>{t('name.gdd.tab')}</h3>
          <p>{t('say.gdd.intro')}</p>
          <div>
            <button type="button" className="button button--primary" data-testid="gdd-create-open" onClick={() => setOpen('create')}>
              {t('do.gdd.create')}
            </button>
          </div>
        </div>
        {open === 'create' && <CreateDialog busy={busy} failure={failure} onClose={() => setOpen(null)} onCreate={(inProject) => void act(() => client.createGdd(projectId, { inProject }))} />}
      </div>
    );
  }

  const root = view.path;
  const narrow = width < GDD_TREE_FROM;
  const withSide = width >= GDD_SIDE_FROM;
  const entry = view.pages.find((one) => one.id === here) ?? null;
  const status = view.status.state === 'waiting' ? t('say.gdd.waiting', { n: view.status.pages }) : view.status.state === 'writing' ? t('say.gdd.writing', { n: view.status.pages }) : t('say.gdd.match');

  const link = (part: GddInline, key: number): ReactNode => {
    if (part.kind === 'text') return part.text;
    if (part.kind === 'embed') return (
      <span key={key} className="gddembed mono">
        {part.target}
      </span>
    );
    if (part.kind === 'cite') return (
      <sup key={key} className="gddcite" data-testid="gdd-cite">
        {part.n}
      </sup>
    );
    const id = resolveLink(targets, part.target);
    return id ? (
      <button key={key} type="button" className="gddlink" data-testid="gdd-link" data-page={id} onClick={() => go(id)}>
        {part.label}
      </button>
    ) : (
      <span key={key} className="gddlink gddlink--gone" title={t('say.gdd.noPage')} data-testid="gdd-link-gone">
        {part.label}
      </span>
    );
  };
  const line = (parts: GddInline[]) => parts.map(link);

  const tree = (
    <nav className="gddtree" aria-label={t('name.gdd.contents')} data-testid="gdd-tree">
      <h4>{t('name.gdd.contents')}</h4>
      <TreeItem id="home" name={t('name.gdd.home')} current={here} readOnly onGo={go} />
      {SECTIONS.map((section) => {
        const items =
          section === 'own'
            ? view.own.map((one) => ({ id: one.id, name: one.name, readOnly: false, mark: null as null | 'wait' | 'conflict' }))
            : [
                ...view.pages.filter((one) => one.kind === section).map((one) => ({ id: one.id, name: one.name, readOnly: !one.editable, mark: markOf(one) })),
                ...view.copies.filter((one) => view.pages.find((p) => p.name === one.copyOf || p.id === one.copyOf)?.kind === section).map((one) => ({ id: one.id, name: one.name, readOnly: false, mark: 'wait' as const })),
              ];
        if (items.length === 0) return null;
        return (
          <div key={section} data-testid={`gdd-tree-${section}`}>
            <h4>
              {kindName(section)}
              <span className="gddsmall">{items.length}</span>
            </h4>
            {items.map((item) => (
              <TreeItem key={item.id} id={item.id} name={item.name.replace(/^(\d{4}-)/, '')} current={here} readOnly={item.readOnly} mark={item.mark} onGo={go} />
            ))}
          </div>
        );
      })}
    </nav>
  );

  const linkingHere = page && page.linkedFrom.length ? (
    page.linkedFrom.map((one) => (
      <button key={one.id} type="button" className="gddlink" data-testid="gdd-backlink" onClick={() => go(one.id)}>
        {one.name}
      </button>
    ))
  ) : (
    <span className="gddsmall">—</span>
  );

  let article: ReactNode = null;
  if (page) {
    const kind = page.kind;
    const readOnly = 'editable' in page ? !page.editable : false;
    const place = placeName(kind);
    const previous = history.at(-1);
    const editButton =
      kind === 'decision' ? (
        <button type="button" className="button button--small" data-testid="gdd-edit" onClick={nav.onOpenWall}>
          {t('do.gdd.toWall')}
        </button>
      ) : kind === 'chapter' || kind === 'wiki' || kind === 'style' ? (
        <button type="button" className="button button--small" data-testid="gdd-edit" onClick={() => (kind === 'chapter' ? nav.onOpenChapter(page.id) : kind === 'wiki' ? nav.onOpenWiki() : nav.onOpenArt())}>
          {t('do.gdd.editIn', { place })}
        </button>
      ) : null;
    article = (
      <article className="gddpage" data-testid="gdd-page" data-page={page.id}>
        {previous && (
          <button type="button" className="gddback" data-testid="gdd-back" onClick={back}>
            ← {t('do.gdd.back', { page: previous === 'home' ? t('name.gdd.home') : nameOf(previous) })}
          </button>
        )}
        <div className="gddhead">
          {narrow && (
            <button type="button" className="button button--small" data-testid="gdd-tree-open" onClick={() => setDrawer(true)}>
              {t('name.gdd.contents')}
            </button>
          )}
          <h3 data-testid="gdd-title">{page.id === 'home' ? t('name.gdd.home') : page.name}</h3>
          <span className="gddkind" data-read-only={readOnly || undefined} data-testid="gdd-kind">
            {kindName(kind)}
            {readOnly && `・${t('name.gdd.readOnly')}`}
          </span>
          <span className="gddgap" />
          {editButton}
          <button type="button" className="button button--small" data-testid="gdd-open-page" onClick={() => void openInObsidian(`${root}\\${page.file.replace(/\//g, '\\')}`)}>
            {t('do.gdd.openPage')}
          </button>
        </div>
        {entry && page.id !== 'home' ? (
          <div className="gddmeta">
            <span>{t('say.gdd.from', { source: entry.from })}</span>
            <span>{entry.change?.state === 'wait' ? t('say.gdd.changed', { time: stamp(entry.change.at) }) : t('say.gdd.written', { time: stamp(entry.updated) })}</span>
          </div>
        ) : (
          <div className="gddmeta">
            <span className="mono">gdd/{page.file}</span>
          </div>
        )}
        <Strip page={page} entry={entry} place={place} busy={busy} nav={nav} onDiff={() => setOpen('diff')} onMerge={() => (setMerged(page.body), setFailure(null), setOpen('merge'))} onPutBack={() => void client.gddPutBack(projectId, page.id).then((read) => (setPutBack(read), setOpen('putBack'))).catch((error) => setFailure(failed(error)))} onAct={(run) => void act(run)} client={client} projectId={projectId} />
        {page.header.length > 0 && (
          <details className="gddfm" open={headerOpen} data-testid="gdd-header" onToggle={(event) => setHeaderOpen((event.target as HTMLDetailsElement).open)}>
            <summary>
              {t('name.gdd.header')}
              <span className="gddsmall mono">{page.file}</span>
            </summary>
            <pre>{['---', ...page.header, '---'].join('\n')}</pre>
          </details>
        )}
        <div className="gddbody" data-testid="gdd-body">
          {blocks(page.body).map((block, index) => {
            if (block.kind === 'heading') return block.level === 1 ? null : <h4 key={index}>{line(block.parts)}</h4>;
            if (block.kind === 'quote') return <blockquote key={index}>{line(block.parts)}</blockquote>;
            if (block.kind === 'list') {
              const List = block.ordered ? 'ol' : 'ul';
              return (
                <List key={index}>
                  {block.items.map((item, at) => (
                    <li key={at}>{line(item)}</li>
                  ))}
                </List>
              );
            }
            if (block.kind === 'marker') return <div key={index} className="gddcf__mark" data-testid="gdd-conflict-marker">{block.text}</div>;
            if (block.kind === 'side') return <div key={index} className={`gddcf__${block.which}`}>{line(block.parts)}</div>;
            if (block.kind === 'code') return <pre key={index}>{block.text}</pre>;
            if (block.kind === 'table') {
              const [head, ...rows] = block.rows;
              return (
                <div key={index} className="gddtable" data-testid="gdd-table">
                  <table>
                    <thead>
                      <tr>
                        {head!.map((one, at) => (
                          <th key={at}>{line(one)}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row, at) => (
                        <tr key={at}>
                          {row.map((one, column) => (
                            <td key={column}>{line(one)}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              );
            }
            if (block.kind === 'notes') {
              return (
                <section key={index} className="gddnotes" data-testid="gdd-notes">
                  <h4>{t('name.market.sources')}</h4>
                  <ol>
                    {block.notes.map(({ n, note }) => (
                      <li key={n}>
                        {note.from === '' ? unescapeMarkdown(note.text) : [note.kind === 'manual' ? `${t('name.market.manual')} ${note.from}` : note.from, note.when, note.game].filter((part) => part !== '').join('・')}
                        {note.kind === 'looked_up' && note.trust === 'mismatch' && <span className="gddnotes__odd">{t('state.market.mismatch')}</span>}
                      </li>
                    ))}
                  </ol>
                </section>
              );
            }
            return <p key={index}>{line(block.parts)}</p>;
          })}
        </div>
        {!withSide && (
          <div className="gddinart">
            <b>{t('name.gdd.linkingHere')}</b>
            <div>{linkingHere}</div>
          </div>
        )}
      </article>
    );
  }

  const counts = SECTIONS.filter((one) => one !== 'own')
    .map((kind) => [kind, view.pages.filter((one) => one.kind === kind).length] as const)
    .filter(([, n]) => n > 0)
    .map(([kind, n]) => `${kindName(kind)} ${n}`)
    .join('・');

  return (
    <div className="gddtab" data-testid="gdd-tab" ref={box}>
      <div className="gddbar">
        <span className="mono" data-testid="gdd-path">
          gdd/
        </span>
        <span className="gddstate" data-state={view.status.state} data-testid="gdd-state">
          <i />
          {status}
        </span>
        <span className="gddgap" />
        <div className="dmore">
          <button type="button" className="button" aria-haspopup="menu" aria-expanded={open === 'menu'} data-testid="gdd-more" onClick={() => setOpen(open === 'menu' ? null : 'menu')}>
            ⋯
          </button>
          {open === 'menu' && (
            <div className="dmenu dmenu--doc gddmenu" role="menu" data-testid="gdd-menu">
              <button type="button" role="menuitem" data-testid="gdd-folder" onClick={() => (setOpen(null), void window.ludynShell.showFolder(root))}>
                {t('do.design.openFolder')}
              </button>
              <button type="button" role="menuitem" data-testid="gdd-rewrite" disabled={busy} onClick={() => void act(() => client.rewriteGdd(projectId))}>
                {t('do.gdd.rewrite')}
                <span className="gddsmall">{t('say.gdd.rewriteNote')}</span>
              </button>
            </div>
          )}
        </div>
        <button type="button" className="button button--primary" data-testid="gdd-obsidian" onClick={() => void openInObsidian(root)}>
          {t('do.gdd.openObsidian')}
        </button>
      </div>
      {failure && (
        <p className="dpage__fail" role="alert">
          {failure}
        </p>
      )}
      <div className="gddgrid" data-narrow={narrow || undefined} data-side={withSide || undefined}>
        {!narrow && tree}
        {article}
        {withSide && (
          <aside className="gddside">
            <div className="gddbox" data-testid="gdd-linking-here">
              <h4>{t('name.gdd.linkingHere')}</h4>
              {linkingHere}
            </div>
            <div className="gddbox">
              <h4>gdd/</h4>
              <span>{counts}</span>
              <span className="gddsmall mono">{root}</span>
            </div>
          </aside>
        )}
      </div>
      {narrow && drawer && (
        <div className="gdddrawer" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setDrawer(false)}>
          {tree}
        </div>
      )}
      {open === 'diff' && page && (
        <div className="dround__veil" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && !busy && setOpen(null)}>
          <div className="dround gdddiff" role="dialog" aria-modal="true" aria-labelledby="gdd-diff-title" data-testid="gdd-diff">
            <h3 className="dround__title" id="gdd-diff-title">
              {t('do.design.seeDifference')}
            </h3>
            <div className="dround__body">
              <p className="gddsmall">
                {placeName(page.kind)}〈{page.name}〉・{stamp(entry?.change?.at)}
              </p>
              <div className="gdddiff__lines">{page.diff ? <DiffBlocks lines={page.diff} testId="gdd-diff-change" /> : null}</div>
            </div>
            <div className="dround__end">
              <button type="button" className="button" disabled={busy} data-testid="gdd-revert" onClick={() => void act(() => client.revertGddPage(projectId, page.id))}>
                {t('do.design.revertOutside')}
              </button>
              <button type="button" className="button button--primary" disabled={busy} data-testid="gdd-mine-diff" onClick={() => void act(() => client.confirmGddPage(projectId, page.id))}>
                {t('do.gdd.mine')}
              </button>
            </div>
          </div>
        </div>
      )}
      {open === 'merge' && page && (
        <div className="dround__veil" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && !busy && setOpen(null)}>
          <div className="dround gddmerge" role="dialog" aria-modal="true" aria-labelledby="gdd-merge-title" data-testid="gdd-merge">
            <h3 className="dround__title" id="gdd-merge-title">
              {t('do.design.mergeMyself')}
            </h3>
            <div className="dround__body">
              <p className="gddsmall">
                {placeName(page.kind)}〈{page.name}〉・{stamp(entry?.change?.at)}
              </p>
              <textarea className="gddmerge__box mono" value={merged} spellCheck={false} aria-labelledby="gdd-merge-title" data-testid="gdd-merge-box" onChange={(event) => setMerged(event.target.value)} />
              {failure && (
                <p className="dpage__fail" role="alert">
                  {failure}
                </p>
              )}
            </div>
            <div className="dround__end">
              {MARKERS.test(merged) && (
                <span className="gddsmall gddmerge__why" id="gdd-merge-why" data-testid="gdd-merge-why">
                  {t('say.gdd.markersLeft')}
                </span>
              )}
              <button type="button" className="button" disabled={busy} onClick={() => setOpen(null)}>
                {t('do.cancel')}
              </button>
              <button type="button" className="button button--primary" disabled={busy || MARKERS.test(merged)} aria-describedby={MARKERS.test(merged) ? 'gdd-merge-why' : undefined} data-testid="gdd-merge-mine" onClick={() => void act(() => client.mergeGddPage(projectId, page.id, merged))}>
                {t('do.gdd.mine')}
              </button>
            </div>
          </div>
        </div>
      )}
      {open === 'putBack' && putBack && (
        <div className="dround__veil" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setOpen(null)}>
          <div className="dround gdddiff" role="dialog" aria-modal="true" aria-labelledby="gdd-putback-title" data-testid="gdd-put-back">
            <h3 className="dround__title" id="gdd-putback-title">
              {t('do.gdd.seePutBack')}
            </h3>
            <div className="dround__body">
              <p className="gddsmall">{stamp(putBack.at)}</p>
              <pre className="gddputback">{putBack.text}</pre>
            </div>
            <div className="dround__end">
              <button type="button" className="button" onClick={() => setOpen(null)}>
                {t('do.close')}
              </button>
            </div>
          </div>
        </div>
      )}
      {open === 'noObsidian' && (
        <div className="dround__veil" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setOpen(null)}>
          <div className="dround" role="dialog" aria-modal="true" aria-labelledby="gdd-noobs-title" data-testid="gdd-no-obsidian" style={{ width: 520 }}>
            <h3 className="dround__title" id="gdd-noobs-title">
              {t('name.gdd.noObsidian')}
            </h3>
            <ol className="dround__body gddsteps">
              <li>
                <button type="button" className="button button--small" data-testid="gdd-get-obsidian" onClick={() => window.open(OBSIDIAN_SITE, '_blank')}>
                  {t('do.gdd.getObsidian')}
                </button>{' '}
                <span className="gddsmall">{t('say.gdd.getObsidianNote')}</span>
              </li>
              <li>
                {t('say.gdd.openAsVault')}
                <div className="gddpathrow">
                  <span className="mono">{root}</span>
                  <button type="button" className="button button--small" data-testid="gdd-copy-path" onClick={() => void navigator.clipboard.writeText(root)}>
                    {t('do.gdd.copyPath')}
                  </button>
                </div>
              </li>
            </ol>
            <div className="dround__end">
              <button type="button" className="button" data-testid="gdd-no-obsidian-close" onClick={() => setOpen(null)}>
                {t('do.close')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function markOf(page: GddPageEntry): null | 'wait' | 'conflict' {
  if (page.change?.state === 'conflict') return 'conflict';
  if (page.change && ['wait', 'member', 'too_big'].includes(page.change.state)) return 'wait';
  return page.missing ? 'wait' : null;
}

function TreeItem({ id, name, current, readOnly, mark, onGo }: { id: string; name: string; current: string; readOnly: boolean; mark?: null | 'wait' | 'conflict'; onGo(id: string): void }) {
  return (
    <button type="button" className="gddti" aria-current={current === id ? 'page' : undefined} data-testid="gdd-tree-item" data-page={id} onClick={() => onGo(id)}>
      <span className="gddti__t">{name}</span>
      {mark && <i className="gddmk" data-mark={mark} data-testid="gdd-tree-mark" />}
      {readOnly && <span className="gddlock">{t('name.gdd.readOnly')}</span>}
    </button>
  );
}

/** The one line under a page's head saying what LUDYN made of a change in the folder. */
function Strip({ page, entry, place, busy, nav, onDiff, onMerge, onPutBack, onAct, client, projectId }: { page: GddPageShape; entry: GddPageEntry | null; place: string; busy: boolean; nav: Navigate; onDiff(): void; onMerge(): void; onPutBack(): void; onAct(run: () => Promise<GddViewShape>): void; client: ApiClient; projectId: string }) {
  const strip = (tone: 'mine' | 'mem' | 'ro' | 'cf' | 'info', text: ReactNode, buttons?: ReactNode) => (
    <div className="gddstrip" data-tone={tone} role="status" data-testid="gdd-strip">
      <span>{text}</span>
      {buttons}
    </div>
  );
  if (page.kind === 'own') return strip('info', t('say.gdd.ownPage'));
  if (page.kind === 'copy') {
    return strip(
      'mem',
      t('say.gdd.copy', { page: page.copyOf }),
      <>
        <button type="button" className="button button--small" disabled={busy} data-testid="gdd-copy-add" onClick={() => onAct(() => client.addGddCopy(projectId, page.id))}>
          {t('do.gdd.added')}
        </button>
        <button type="button" className="button button--small" disabled={busy} data-testid="gdd-copy-drop" onClick={() => onAct(() => client.dropGddCopy(projectId, page.id))}>
          {t('do.gdd.dropCopy')}
        </button>
      </>,
    );
  }
  if (!entry) return null;
  if (entry.missing) {
    return strip(
      'ro',
      t('say.gdd.deleted', { place }),
      <>
        <button type="button" className="button button--small" disabled={busy} data-testid="gdd-put-page-back" onClick={() => onAct(() => client.revertGddPage(projectId, entry.id))}>
          {t('do.gdd.putPageBack')}
        </button>
        {entry.kind === 'chapter' && (
          <button type="button" className="button button--small button--danger" data-testid="gdd-delete-chapter" onClick={() => nav.onOpenChapter(entry.id)}>
            {t('do.gdd.deleteChapter')}
          </button>
        )}
      </>,
    );
  }
  const change = entry.change;
  if (change?.state === 'wait') {
    const running = change.running;
    return strip(
      'mem',
      <>
        {t('say.gdd.waitStrip', { time: stamp(change.at), place })}
        {running.length >= 2 && (
          <>
            <br />
            {t('say.gdd.both', { a: running.slice(0, -1).join('、'), b: running.at(-1)! })}
          </>
        )}
      </>,
      <>
        <button type="button" className="button button--small" data-testid="gdd-see-diff" onClick={onDiff}>
          {t('do.design.seeDifference')}
        </button>
        <button type="button" className="button button--small button--primary" disabled={busy} data-testid="gdd-mine" onClick={() => onAct(() => client.confirmGddPage(projectId, entry.id))}>
          {t('do.gdd.mine')}
        </button>
      </>,
    );
  }
  if (change?.state === 'member') {
    const name = change.memberName ?? '';
    return strip(
      'mem',
      t('say.gdd.member', { name }),
      <button type="button" className="button button--small" data-testid="gdd-see-member" onClick={nav.onOpenDesk}>
        {t('do.gdd.seeMember', { name })}
      </button>,
    );
  }
  if (change?.state === 'conflict') {
    return strip(
      'cf',
      t('say.gdd.conflict', { a: stamp(entry.updated), b: stamp(change.at), place, c: stamp(entry.updated) }),
      // Settled in the folder's page for every kind: 我來合併 here (one edit box, the markers as they are) or the markers
      // taken out in Obsidian, then 是我改的; or LUDYN's version back.
      <>
        <button type="button" className="button button--small button--primary" disabled={busy} data-testid="gdd-merge-open" onClick={onMerge}>
          {t('do.design.mergeMyself')}
        </button>
        <button type="button" className="button button--small" disabled={busy} data-testid="gdd-conflict-revert" onClick={() => onAct(() => client.revertGddPage(projectId, entry.id))}>
          {t('do.design.revertOutside')}
        </button>
      </>,
    );
  }
  if (change?.state === 'too_big') return strip('info', t('say.gdd.tooBig', { place }));
  if (change?.state === 'put_back') {
    return strip(
      'ro',
      t('say.gdd.putBack', { time: stamp(change.at) }),
      <button type="button" className="button button--small" data-testid="gdd-see-put-back" onClick={onPutBack}>
        {t('do.gdd.seePutBack')}
      </button>,
    );
  }
  if (change?.state === 'confirmed') return strip('mine', t('say.gdd.confirmed', { place, time: stamp(change.at) }));
  if (entry.editable && entry.aliases.length > 0) return strip('info', t('say.gdd.renamed', { old: entry.aliases.at(-1)! }));
  return null;
}

function CreateDialog({ busy, failure, onClose, onCreate }: { busy: boolean; failure: string | null; onClose(): void; onCreate(inProject: boolean): void }) {
  const [inProject, setInProject] = useState(false);
  return (
    <div className="dround__veil" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}>
      <div className="dround gddcreate" role="dialog" aria-modal="true" aria-labelledby="gdd-create-title" data-testid="gdd-create">
        <h3 className="dround__title" id="gdd-create-title">
          {t('do.gdd.create')}
        </h3>
        <div className="dround__body">
          <p>{t('say.gdd.intro')}</p>
          <div className="gddtwo" data-testid="gdd-create-two">
            <div>
              <b>{t('name.gdd.bothSides')}</b>
              <ul>
                <li>{t('name.design.doc')}</li>
                <li>{t('name.wiki')}</li>
                <li>{t('name.sb.book')}</li>
              </ul>
              <span className="gddsmall">{t('say.gdd.bothNote')}</span>
            </div>
            <div>
              <b>{t('name.gdd.ludynOnly')}</b>
              <ul>
                <li>{t('name.shelf.wall')}</li>
                <li>{t('name.art.refs')}</li>
              </ul>
              <span className="gddsmall">{t('say.gdd.ludynOnlyNote')}</span>
            </div>
          </div>
          <p>{t('say.gdd.members')}</p>
          <p>{t('say.gdd.local')}</p>
          <KeepWhere inProject={inProject} onChange={setInProject} />
          <p className="gddsmall">{t('say.gdd.thumbs')}</p>
          <p className="gddsmall">{t('say.gdd.yourFiles')}</p>
        </div>
        {failure && (
          <p className="dpage__fail" role="alert">
            {failure}
          </p>
        )}
        <div className="dround__end">
          <button type="button" className="button" disabled={busy} onClick={onClose}>
            {t('do.cancel')}
          </button>
          <button type="button" className="button button--primary" disabled={busy} data-testid="gdd-create-go" onClick={() => onCreate(inProject)}>
            {t('do.gdd.create')}
          </button>
        </div>
      </div>
    </div>
  );
}
