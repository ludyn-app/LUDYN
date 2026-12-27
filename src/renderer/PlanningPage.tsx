import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { Project } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import { failureText } from './failure.tsx';
import type { LiveData } from './data.ts';
import { getLocale, t } from './i18n.ts';
import { Sticker } from './stickers.tsx';
import { useDesignOverview } from './design/overview.ts';
import { docViewOf, openQuestions, planningWide, type DocView, type PlanningTab } from './design/entry.ts';
import { DesignStart } from './design/DesignStart.tsx';
import { DesignDocPage } from './design/DesignDocPage.tsx';
import { FirstOpenPage } from './design/FirstOpen.tsx';
import './design/design-doc.css';
import './planning.css';
import { ArtBoardChips, ArtBoardPage } from './art/ArtBoard.tsx';
import { SuggestionColumn, useSuggestions } from './art/Suggestions.tsx';
import { StorePage, openStoreItemNext } from './StorePage.tsx';
import { GddPage } from './gdd/GddPage.tsx';
import { NumbersPage, openNumbersNext } from './numbers/NumbersPage.tsx';
import { GameTextPage } from './game-text/GameTextPage.tsx';
import { AskButton, AskSide, StyleBookPage, StyleFaces, useStyleBook, type Face } from './art/StyleBook.tsx';
import type { ArtBoard } from './art/types.ts';
import { KeepWhere } from './KeepWhere.tsx';

// 企劃室: a project page on the rail under the bench, with two tabs, 企劃書 (the game design doc) and 美術參考. Both moved here
// from the bench, which keeps only its scraps. Without a doc or a board, each tab is a card: two lines, one vermilion.
//
// What is remembered per project: the tab last looked at (企劃書 the first time), the board last looked at, and the
// chapter the doc was left on (from the doc's 紙片 source to the bench and back). Kept on this computer across
// restarts, each project its own: in the window's local storage, read and written with care (it can be empty or
// refuse; then it is only remembered while LUDYN runs).
type Remembered = { tab?: PlanningTab; board?: string; chapter?: string };
const inMemory = new Map<string, Remembered>();
const storeKey = (projectId: string) => `ludyn.planning:${projectId}`;
function recall(projectId: string): Remembered {
  const known = inMemory.get(projectId);
  if (known) return known;
  let read: Remembered = {};
  try {
    const raw = window.localStorage.getItem(storeKey(projectId));
    const value = raw ? (JSON.parse(raw) as Remembered) : {};
    read = { ...(value.tab === 'doc' || value.tab === 'numbers' || value.tab === 'art' || value.tab === 'text' || value.tab === 'store' || value.tab === 'gdd' ? { tab: value.tab } : {}), ...(typeof value.board === 'string' ? { board: value.board } : {}), ...(typeof value.chapter === 'string' ? { chapter: value.chapter } : {}) };
  } catch {
    read = {};
  }
  inMemory.set(projectId, read);
  return read;
}
function remember(projectId: string, change: Remembered): void {
  const next = { ...recall(projectId), ...change };
  inMemory.set(projectId, next);
  try {
    window.localStorage.setItem(storeKey(projectId), JSON.stringify(next));
  } catch {
    // Remembered while LUDYN runs only.
  }
}
const lastTab = { get: (id: string) => recall(id).tab, set: (id: string, tab: PlanningTab) => remember(id, { tab }) };
const lastBoard = { get: (id: string) => recall(id).board, set: (id: string, board: string) => remember(id, { board }) };
const lastChapter = { get: (id: string) => recall(id).chapter, set: (id: string, chapter: string) => remember(id, { chapter }) };

/** Opens 企劃室 at this board next time (the play window's 打開這張美術參考). */
/** The face to open a board on the next time 企劃室 opens (the desk's 到美術參考看差異: its style book); not kept. */
const faceNext = new Map<string, Face>();
/** Whether that style book opens comparing with the version before (a quest's 看和上一版的差異); not kept. */
const compareNext = new Set<string>();

/** Opens 企劃室 at store prep's item next time (the desk's 到上架準備看改稿, store prep batch 3). */
export function planToStore(projectId: string, itemId: string): void {
  lastTab.set(projectId, 'store');
  openStoreItemNext(projectId, itemId);
}

/** Opens 企劃室 at this tab next time, on whatever it last showed there (the progress page). */
export const planToTab = (projectId: string, tab: PlanningTab): void => lastTab.set(projectId, tab);

/** Opens 企劃室 at 數值, this goal's numbers and this run, next time (a turn-in's 看細節). */
export function planToNumbers(projectId: string, at: { goalId: string | null; runId: string | null }): void {
  lastTab.set(projectId, 'numbers');
  openNumbersNext(projectId, at);
}

export function planToArtBoard(projectId: string, boardId: string, face: Face = 'refs', compare = false): void {
  lastTab.set(projectId, 'art');
  lastBoard.set(projectId, boardId);
  faceNext.set(projectId, face);
  if (compare) compareNext.add(projectId);
  else compareNext.delete(projectId);
}

interface Props {
  client: ApiClient;
  data: LiveData;
  project: Project;
  /** The doc's page and forms take the whole width (no crew column). */
  onWide?(wide: boolean): void;
  onOpenGit?(): void;
  onOpenQuest?(questId: string): void;
  /** The doc's 紙片 source: the bench, with that scrap open. */
  onOpenScrap?(scrapId: string): void;
  /** Open the doc at this chapter and passage (a quest's 出處). */
  designFocus?: { chapterId: string; passage: string; at: number } | null;
  onDesignFocused?(): void;
  /** The style book's lesson on the Shelf. */
  onOpenLesson?(lessonId: string): void;
  /** The GDD tab's 到百科改 / 到決策牆 / 看{name}改的. */
  onOpenWiki?(): void;
  onOpenWall?(): void;
  onOpenDesk?(): void;
  /** Settings, at the contact for game lookups. */
  onFillContact?(): void;
}

export function PlanningPage({ client, data, project, onWide, onOpenGit, onOpenQuest, onOpenScrap, designFocus, onDesignFocused, onOpenLesson, onOpenWiki, onOpenWall, onOpenDesk, onFillContact }: Props) {
  const [tab, setTabHere] = useState<PlanningTab>(() => (designFocus ? 'doc' : (lastTab.get(project.id) ?? 'doc')));
  const setTab = (next: PlanningTab) => (lastTab.set(project.id, next), setTabHere(next));
  useEffect(() => {
    if (designFocus) setTab('doc');
  }, [designFocus]);

  // ---- 企劃書 ----
  const design = useDesignOverview(client, data, project.id);
  // The start form and the first-open page open inside the tab; 返回 comes back here, not to the bench.
  const [form, setForm] = useState<{ kind: 'start' } | { kind: 'first'; folder: string | null } | null>(null);
  const docView: DocView = form ? form.kind : docViewOf(design.overview);
  const wide = planningWide(tab, docView);
  useEffect(() => {
    onWide?.(wide);
  }, [wide]);
  useEffect(() => () => onWide?.(false), []);
  const questions = openQuestions(design.overview);
  const rememberChapter = useCallback((chapterId: string) => lastChapter.set(project.id, chapterId), [project.id]);
  // Where the doc page puts its actions (匯出, ⋯, 請隊員追問): the right end of 企劃室's one title row.
  const [actionsSlot, setActionsSlot] = useState<HTMLSpanElement | null>(null);

  // ---- 美術參考 ----
  const [boards, setBoards] = useState<ArtBoard[] | null>(null);
  const [board, setBoardHere] = useState<string | null>(() => lastBoard.get(project.id) ?? null);
  const setBoard = (next: string | null) => {
    if (next) lastBoard.set(project.id, next);
    setBoardHere(next);
  };
  const [renaming, setRenaming] = useState<string | null>(null);
  // 刪掉這張美術參考: no confirmation; this line with 復原 for 6 s.
  const [toast, setToast] = useState<{ text: string; undo: () => void } | null>(null);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(timer);
  }, [toast]);
  const loadArt = useCallback(
    (pick?: string) =>
      client
        .artBoards(project.id)
        .then((read) => {
          setBoards(read.boards);
          setBoardHere((was) => {
            const chosen = pick ?? (was && read.boards.some((one) => one.id === was) ? was : (read.boards[0]?.id ?? null));
            if (chosen) lastBoard.set(project.id, chosen);
            return chosen;
          });
        })
        .catch(() => setBoards([])),
    [client, project.id],
  );
  useEffect(() => void loadArt(), [loadArt]);
  // Second version: the members' suggestions beside the board; taken ones appear on it (read again).
  const suggestions = useSuggestions(client, data, tab === 'art' ? board : null);
  const [boardRead, setBoardRead] = useState(0);
  // Third version: the board's style book, the face shown (參考 or 風格書), and the ask column (not a dialog).
  const styleBook = useStyleBook(client, data, tab === 'art' ? board : null);
  const [face, setFace] = useState<Face>(() => {
    const next = faceNext.get(project.id) ?? 'refs';
    faceNext.delete(project.id);
    return next;
  });
  const [asking, setAsking] = useState(false);
  useEffect(() => setAsking(false), [board]);
  const [compareFirst] = useState(() => {
    const yes = compareNext.has(project.id);
    compareNext.delete(project.id);
    return yes;
  });
  const deleteBoard = (gone: ArtBoard) =>
    void client
      .deleteArtBoard(gone.id)
      .then(async () => {
        const rest = (boards ?? []).filter((one) => one.id !== gone.id);
        setBoardHere(rest[0]?.id ?? null);
        await loadArt(rest[0]?.id);
        setToast({ text: t('say.art.boardDeleted', { name: gone.name }), undo: () => void client.restoreArtBoard(gone.id).then(() => (setToast(null), loadArt(gone.id))) });
      })
      .catch(() => {});

  const head = (
    <header className="planhead" data-testid="planning-head">
      <h2 className="planhead__title">
        {t('name.planning')} <span className="board__project">{project.name}</span>
      </h2>
      <div className="planhead__tabs" role="tablist" aria-label={t('name.planning')}>
        <button type="button" role="tab" className="planhead__tab" aria-selected={tab === 'doc'} data-testid="planning-tab-doc" onClick={() => setTab('doc')}>
          <Sticker shape="planSheet" w={22} h={18} fill={tab === 'doc' ? 'var(--gold)' : 'var(--ivory)'} />
          <span>{t('name.design.doc')}</span>
          {questions > 0 && (
            <>
              <span className="planhead__count" data-testid="planning-tab-doc-count" aria-hidden="true">
                {questions}
              </span>
              <span className="planhead__said">{`${getLocale() === 'zh-TW' ? '，' : ', '}${t('say.design.openItems', { n: questions })}`}</span>
            </>
          )}
        </button>
        {/* 數值: right after the doc, because its goals are part of the plan. */}
        <button type="button" role="tab" className="planhead__tab" aria-selected={tab === 'numbers'} data-testid="planning-tab-numbers" onClick={() => setTab('numbers')}>
          <Sticker shape="console" w={22} h={18} fill={tab === 'numbers' ? 'var(--gold)' : 'var(--ivory)'} />
          <span>{t('name.numbers.tab')}</span>
        </button>
        <button type="button" role="tab" className="planhead__tab" aria-selected={tab === 'art'} data-testid="planning-tab-art" onClick={() => setTab('art')}>
          <Sticker shape="artFrame" w={22} h={18} fill={tab === 'art' ? 'var(--gold)' : 'var(--ivory)'} />
          <span>{t('name.art.refs')}</span>
        </button>
        {/* 遊戲文字: between 美術參考 and 上架準備. */}
        <button type="button" role="tab" className="planhead__tab" aria-selected={tab === 'text'} data-testid="planning-tab-text" onClick={() => setTab('text')}>
          <Sticker shape="clipboard" w={22} h={18} fill={tab === 'text' ? 'var(--gold)' : 'var(--ivory)'} />
          <span>{t('name.text.tab')}</span>
        </button>
        {/* 上架準備 (企劃室's third tab, not a rail item of its own). */}
        <button type="button" role="tab" className="planhead__tab" aria-selected={tab === 'store'} data-testid="planning-tab-store" onClick={() => setTab('store')}>
          <Sticker shape="shopBag" w={22} h={18} fill={tab === 'store' ? 'var(--gold)' : 'var(--ivory)'} />
          <span>{t('name.store.title')}</span>
        </button>
        {/* GDD: after 上架準備, which took the third place first. */}
        <button type="button" role="tab" className="planhead__tab" aria-selected={tab === 'gdd'} data-testid="planning-tab-gdd" onClick={() => setTab('gdd')}>
          <Sticker shape="flow" w={22} h={18} fill={tab === 'gdd' ? 'var(--gold)' : 'var(--ivory)'} />
          <span>{t('name.gdd.tab')}</span>
        </button>
      </div>
      <span className="planhead__actions" ref={setActionsSlot} />
    </header>
  );

  const toastLine = toast && (
    <div className="dpage__toast" role="status" data-testid="art-board-deleted">
      <span>{toast.text}</span>
      <button type="button" data-testid="art-board-undo" onClick={toast.undo}>
        {t('do.design.undo')}
      </button>
    </div>
  );

  let body: React.ReactNode = null;
  if (tab === 'doc') {
    const overview = design.overview;
    if (form?.kind === 'start') {
      // The page is shown once the overview with the new doc is read, so its head never shows an empty title (smoke root causes, A).
      body = <DesignStart client={client} project={project} onBack={() => setForm(null)} onCreated={() => void design.reload().then(() => setForm(null))} onFirstOpen={(folder) => setForm({ kind: 'first', folder })} />;
    } else if (form?.kind === 'first') {
      body = <FirstOpenPage client={client} project={project} folder={form.folder} onBack={() => setForm(null)} onConfirmed={() => void design.reload().then(() => setForm(null))} />;
    } else if (docView === 'page') {
      body = (
        <DesignDocPage
          client={client}
          data={data}
          project={project}
          overview={overview}
          reload={design.reload}
          onOpenGit={onOpenGit}
          onOpenQuest={onOpenQuest}
          onOpenScrap={onOpenScrap}
          onFillContact={onFillContact}
          focus={designFocus ?? null}
          onFocused={onDesignFocused}
          initialChapter={lastChapter.get(project.id) ?? null}
          onChapter={rememberChapter}
          actionsSlot={actionsSlot}
        />
      );
    } else if (overview) {
      body = <DocCard unconfirmed={overview.exists} onStart={() => setForm(overview.exists ? { kind: 'first', folder: overview.folder ?? null } : { kind: 'start' })} />;
    }
  } else if (tab === 'text') {
    body = <GameTextPage key={project.id} client={client} data={data} projectId={project.id} />;
  } else if (tab === 'store') {
    body = <StorePage client={client} data={data} projectId={project.id} />;
  } else if (tab === 'numbers') {
    const overview = design.overview;
    body = <NumbersPage client={client} data={data} project={project} chapters={overview?.exists && overview.confirmed ? overview.chapters.map(({ chapterId, title }) => ({ id: chapterId, title })) : []} actionsSlot={actionsSlot} onOpenChapter={(chapterId) => (lastChapter.set(project.id, chapterId), setTab('doc'))} />;
  } else if (tab === 'gdd') {
    body = (
      <GddPage
        client={client}
        data={data}
        projectId={project.id}
        nav={{
          onOpenChapter: (chapterId) => (lastChapter.set(project.id, chapterId), setTab('doc')),
          onOpenWiki: () => onOpenWiki?.(),
          onOpenArt: () => setTab('art'),
          onOpenWall: () => onOpenWall?.(),
          onOpenDesk: () => onOpenDesk?.(),
        }}
      />
    );
  } else if (boards !== null) {
    if (boards.length === 0 || board === null) {
      body = <ArtCard client={client} project={project} onMade={(made) => void loadArt(made)} />;
    } else {
      const chips = (
        <>
          <ArtBoardChips client={client} project={project} boards={boards} current={board} onPick={(id) => id && (setBoard(id), setFace('refs'))} onChanged={(made) => void loadArt(made)} renaming={renaming} onRenamed={() => setRenaming(null)} />
          <StyleFaces view={styleBook.view} face={face} onFace={setFace} />
        </>
      );
      const askSide = asking && <AskSide client={client} boardId={board} onClose={() => setAsking(false)} onAsked={() => (setAsking(false), styleBook.reload(), setFace('book'))} />;
      const boardName = boards.find((one) => one.id === board)?.name ?? '';
      body =
        face === 'book' && styleBook.view && (styleBook.view.live || styleBook.view.draft || styleBook.view.drafting) ? (
          <div className="planart" data-testid="planning-art">
            {askSide}
            <StyleBookPage client={client} view={styleBook.view} boardId={board} boardName={boardName} head={chips} onAskAgain={() => setAsking(true)} onOpenQuest={onOpenQuest} onOpenShelf={onOpenLesson} onChanged={styleBook.reload} compareFirst={compareFirst} />
          </div>
        ) : (
          <div className="planart" data-testid="planning-art">
            {askSide}
            <ArtBoardPage
              key={`${board}:${boardRead}`}
              client={client}
              data={data}
              project={project}
              boards={boards}
              boardId={board}
              layouts={chips}
              onBoardsChanged={() => void loadArt()}
              onRename={() => setRenaming(board)}
              onDelete={deleteBoard}
              chosenExtra={(covered) => <AskButton client={client} boardId={board} view={styleBook.view} asking={asking} covered={covered} onAsk={() => setAsking(true)} onSee={() => setFace('book')} />}
            />
            {!asking && <SuggestionColumn client={client} items={suggestions.items} onChanged={() => (suggestions.reload(), setBoardRead((n) => n + 1))} />}
          </div>
        );
    }
  }

  return (
    <>
      {head}
      {body}
      {toastLine}
    </>
  );
}

/** The 企劃書 tab without a doc: its title, two lines, 開一份企劃書, and where the files are. */
function DocCard({ unconfirmed, onStart }: { unconfirmed: boolean; onStart(): void }) {
  return (
    <main className="page page--plain planempty" data-testid="design-empty" data-state={unconfirmed ? 'unconfirmed' : 'none'}>
      <section className="planempty__sheet">
        <h3 className="planempty__title">
          <Sticker shape="planSheet" w={26} h={22} fill="var(--ivory)" />
          {unconfirmed ? t('say.design.folderHasDoc') : t('say.design.noDoc')}
        </h3>
        <p>{t('say.design.emptyWhat')}</p>
        <p>{t('say.design.emptyHow')}</p>
        <button type="button" className="button button--primary" data-testid="design-empty-start" onClick={onStart}>
          {unconfirmed ? t('do.design.useIt') : t('do.design.start')}
        </button>
        <p className="planempty__small">{t('say.design.emptyFiles')}</p>
      </section>
    </main>
  );
}

/** The 美術參考 tab without a board: two lines, the name, 新增一張美術參考. An empty name keeps the keyboard there. */
function ArtCard({ client, project, onMade }: { client: ApiClient; project: Project; onMade(boardId: string): void }) {
  const [name, setName] = useState('');
  const [inProject, setInProject] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const fieldId = useId();
  const make = async () => {
    if (name.trim() === '') {
      // Pressed without a name: nothing is made; the keyboard goes to the name (as send does with an empty box).
      field.current?.focus();
      return;
    }
    try {
      const made = await client.createArtBoard(project.id, name.trim(), inProject);
      onMade(made.id);
    } catch (error) {
      setFailure(failureText(error));
    }
  };
  return (
    <main className="page page--plain planempty" data-testid="art-none">
      <section className="planempty__sheet">
        <h3 className="planempty__title">
          <Sticker shape="artFrame" w={26} h={22} fill="var(--ivory)" />
          {t('say.art.none')}
        </h3>
        <p>{t('say.art.emptyWhat')}</p>
        <p>{t('say.art.emptySource')}</p>
        <div className="planempty__name">
          <label htmlFor={fieldId}>{t('name.art.boardName')}</label>
          <span className="planempty__row">
            <input
              ref={field}
              id={fieldId}
              className="input"
              maxLength={40}
              data-testid="art-empty-name"
              placeholder={t('name.art.boardNameExample')}
              value={name}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => event.key === 'Enter' && void make()}
            />
            <button type="button" className="button button--primary" data-testid="art-empty-new" onClick={() => void make()}>
              {t('do.art.newBoard')}
            </button>
          </span>
        </div>
        <KeepWhere inProject={inProject} onChange={setInProject} />
        {failure && (
          <p className="board__problem" role="alert">
            {failure}
          </p>
        )}
      </section>
    </main>
  );
}
