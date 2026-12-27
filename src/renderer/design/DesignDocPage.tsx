import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Project } from '../../shared/api-types.ts';
import type { ApiClient } from '../api.ts';
import { failureText } from '../failure.tsx';
import type { LaunchTo } from '../LaunchWho.tsx';
import { useServices } from '../Service.tsx';
import { getLocale, t, type MessageKey } from '../i18n.ts';
import type { LiveData } from '../data.ts';
import { barCounts } from './entry.ts';
import { blocksOf, columnsFor, EDGE_WIDTH, LEFT_THREE, LEFT_TWO, LIST_FOLDS_WITH_TODO, RIGHT_WIDTH, TODO_BESIDE } from './layout.ts';
import { countsForSending, QuestionCard, type Card } from './QuestionCard.tsx';
import { OutsideView, SettledNote, type Settled } from './OutsideView.tsx';
import { RedraftPage } from './RedraftPage.tsx';
import { RoundDialog } from './RoundDialog.tsx';
import type { ChapterState, DesignChapterRow, DesignOverview } from './types.ts';
import type { ScrapSource } from './SendToDoc.tsx';
import { ChapterHistory, type HistoryRow } from './ChapterHistory.tsx';
import { RemoteView, type RemoteChapter } from './RemoteView.tsx';
import { ExportDialog } from './ExportDialog.tsx';
import { DeletedDialog, DocMenu, TemplateDialog } from './DocExtras.tsx';
import { BuiltDifferentlyCard, type BuiltDifferentlyItem } from './BuiltDifferently.tsx';
import { headingOf, LinkStamps, PassageLaunchDialog, PassageMore, passageOf, stampPlaces, type LinkStamp } from './PassageLinks.tsx';
import { SideEdge, useSidePanel } from '../PanelColumn.tsx';
import { innerWidths } from '../panels.ts';
import { ChapterGoals } from '../numbers/ChapterGoals.tsx';
import { openNumbers } from '../numbers/QuestSimulations.tsx';
import { figuresOf, footnotesOf, readMarkdown, type Figure } from '../../shared/market-cite.ts';
import { blockStarts, citeNumbers, type Quote } from './chapter-text.ts';
import { MarketDialog } from './MarketDialog.tsx';
import { bareFigures, ChapterText, type ChapterMarks, type CitePlace } from './MarketText.tsx';
import { figuresAt, GiveSourceDialog, RenewDialog, SourceCard } from './SourceCard.tsx';

// The game design doc page. Step 2 of the screens: the chapter list on the left, the chapter being read or written in
// the middle, and the right column for what is waiting (its cards come with the next steps; with nothing waiting it is
// a 14 px edge that cannot be pressed). Narrower windows fold without laying anything over anything: two columns keep
// the chapter list; one column has a 章節 button that swaps the list in. The crew column is not shown on this page (done
// in App.tsx).

/** How long the "deleted" note with Undo stays (as on the other pages). */
const UNDO_MS = 6000;
/** Writing is saved this long after the last key. */
const SAVE_AFTER_MS = 800;

interface ChapterDetail {
  chapterId: string;
  file: string;
  revision: number;
  title: string;
  text: string;
  frontMatter: string;
  disk: 'same' | 'changed' | 'missing';
  cards: Card[];
  redraft: { redraftId: string; memberId: string; memberName: string } | null;
  outsideDiff?: Array<{ op: 'same' | 'add' | 'del'; line: string }>;
  diskHash?: string;
  conflict: boolean;
  history: HistoryRow[];
  builtDifferently: BuiltDifferentlyItem[];
}

/** How long a quoted sentence lights up after its quote on a card is clicked. */
const FLASH_MS = 1600;
/** How long a chapter brought back from 刪掉的章節 keeps its gold frame. */
const BROUGHT_BACK_MS = 2400;

const STATE_KEY: Record<ChapterState, MessageKey> = {
  not_written: 'state.design.not_written',
  draft: 'state.design.draft',
  questions_open: 'state.design.questions_open',
  ready: 'state.design.ready',
};

export function DesignDocPage({ client, data, project, overview, onBack, reload, onOpenGit, onOpenQuest, focus, onFocused, onOpenScrap, onFillContact, initialChapter, onChapter, actionsSlot }: { onFillContact?: () => void; client: ApiClient; data: LiveData; project: Project; overview: DesignOverview | null; onBack?: () => void; actionsSlot?: HTMLElement | null; reload: () => void; onOpenGit?: () => void; onOpenQuest?: (questId: string) => void; focus?: { chapterId: string; passage: string; at: number } | null; onFocused?: () => void; onOpenScrap?: (scrapId: string) => void; initialChapter?: string | null; onChapter?: (chapterId: string) => void }) {
  const chapters = overview?.exists ? overview.chapters : [];
  // 企劃室 opens again at the chapter it was left on.
  const [current, setCurrent] = useState<string | null>(initialChapter ?? null);
  const [detail, setDetail] = useState<ChapterDetail | null>(null);
  const [mode, setMode] = useState<'read' | 'write' | 'history'>('read');
  const [draft, setDraft] = useState('');
  const [saved, setSaved] = useState(false);
  const [openChapters, setOpenChapters] = useState(false);
  const [chapterMenu, setChapterMenu] = useState(false);
  const [deleted, setDeleted] = useState<{ chapterId: string; title: string } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [newChapter, setNewChapter] = useState('');
  const [width, setWidth] = useState(0);
  const [openTodo, setOpenTodo] = useState(false);
  const [asking, setAsking] = useState(false);
  const [exporting, setExporting] = useState(false);
  // 我去改企劃書 (extras): the item being fixed; its passage stays marked until 改好了.
  const [fixing, setFixing] = useState<BuiltDifferentlyItem | null>(null);
  // Extras: the title bar's "⋯" dialogs, the toast after saving a template (with 復原 when one was replaced), and the
  // chapter just brought back, framed in gold for a moment.
  const [extra, setExtra] = useState<'template' | 'deleted' | null>(null);
  const [templateSaid, setTemplateSaid] = useState<{ name: string; replaced: string | null } | null>(null);
  const [broughtBack, setBroughtBack] = useState<string | null>(null);
  // The template toast goes like the delete toast (its 復原 is offered as long).
  useEffect(() => {
    if (!templateSaid) return;
    const timer = setTimeout(() => setTemplateSaid(null), UNDO_MS);
    return () => clearTimeout(timer);
  }, [templateSaid]);
  useEffect(() => {
    if (!broughtBack) return;
    const timer = setTimeout(() => setBroughtBack(null), BROUGHT_BACK_MS);
    return () => clearTimeout(timer);
  }, [broughtBack]);
  const [flash, setFlash] = useState<string | null>(null);
  // The redraft page open over this page (the whole page), and the redraft the editor was filled from (我來改).
  const [seeing, setSeeing] = useState<string | null>(null);
  const editingRedraft = useRef<string | null>(null);
  // After a git conflict is settled here: which side was used, shown on that chapter until another one is opened
  // (when it goes away is not designed yet).
  const [settled, setSettled] = useState<{ chapterId: string; used: Settled } | null>(null);
  // Page 8: this chapter's links with their work, the passage whose "⋯" menu is open (-1 is the chapter's own
  // menu), the start dialog, and a question being written on a passage (这段有疑問).
  const [links, setLinks] = useState<LinkStamp[]>([]);
  const [fromScraps, setFromScraps] = useState<ScrapSource[]>([]);
  const [passageMenu, setPassageMenu] = useState<number | null>(null);
  const [launching, setLaunching] = useState<{ linkId: string; title: string; text: string } | null>(null);
  const services = useServices(client, data, project.id);
  const [questioning, setQuestioning] = useState<{ index: number; quote: string; text: string } | null>(null);
  // A quest's 出處 asked for a passage: lit a moment once its chapter shows.
  const [lit, setLit] = useState<string | null>(null);
  // The starting chapters' hints (shown over an empty chapter's write box).
  const [hints, setHints] = useState<Record<string, string>>({});
  useEffect(() => void client.listDesignTemplates().then((read) => setHints(Object.fromEntries(read.starting.map((one) => [one.title['zh-TW'], (getLocale() === 'en' ? one.hint.en : undefined) ?? one.hint['zh-TW']])))).catch(() => undefined), [client]);
  // Market data: which of its dialogs is open, and the last unsourced number jumped to.
  const [marketOpen, setMarketOpen] = useState<{ kind: 'find' } | { kind: 'source'; place: CitePlace } | { kind: 'give'; figure: Figure } | { kind: 'renew'; cites: string[] } | null>(null);
  const bareAt = useRef(-1);
  const pageRef = useRef<HTMLElement | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // The content width decides the columns: the page's own width, padding left out. Measured again when the page
  // comes back from the redraft page, which replaces it (the old element is gone).
  useLayoutEffect(() => {
    const node = pageRef.current;
    if (!node) return;
    const measure = () => setWidth(node.clientWidth - 32);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [seeing]);
  // A chapter just added or brought back is opened once the list has it (until then the list does not show it yet).
  const pending = useRef<string | null>(null);
  useEffect(() => {
    if (pending.current && chapters.some((chapter) => chapter.chapterId === pending.current)) {
      setCurrent(pending.current);
      pending.current = null;
      return;
    }
    if (pending.current) return;
    if (current === null || !chapters.some((chapter) => chapter.chapterId === current)) setCurrent(chapters[0]?.chapterId ?? null);
  }, [chapters, current]);
  const row = chapters.find((chapter) => chapter.chapterId === current) ?? null;
  useEffect(() => {
    if (current) onChapter?.(current);
  }, [current, onChapter]);

  const loadDetail = useCallback(
    (chapterId: string) =>
      client
        .getDesignChapter(project.id, chapterId)
        .then((read) => {
          setDetail(read);
          // The editor filled from a redraft keeps its text until it is saved.
          if (editingRedraft.current === null) setDraft(read.text);
        })
        .catch((error) => setFailure(text(error))),
    [client, project.id],
  );
  useEffect(() => {
    if (current) void loadDetail(current);
  }, [current, row?.revision, row?.openItems, row?.redraftWaiting, row?.redraftId, row?.disk, row?.conflict, loadDetail]);
  useEffect(() => {
    if (!focus || !chapters.some((chapter) => chapter.chapterId === focus.chapterId)) return;
    setCurrent(focus.chapterId);
    setMode('read');
    setLit(focus.passage);
    onFocused?.();
  }, [focus, chapters, onFocused]);
  useEffect(() => {
    if (!lit || !detail) return;
    const at = setTimeout(() => document.querySelector('[data-testid="design-passage"][data-lit="true"]')?.scrollIntoView({ block: 'center' }), 50);
    const off = setTimeout(() => setLit(null), FLASH_MS);
    return () => (clearTimeout(at), clearTimeout(off));
  }, [lit, detail]);
  const loadLinks = useCallback(
    (chapterId: string) =>
      client
        .designLinks(project.id, chapterId)
        .then((read) => setLinks(read.links))
        .catch(() => setLinks([])),
    [client, project.id],
  );
  useEffect(() => {
    if (current) void client.chapterScrapSources(project.id, current).then((read) => setFromScraps(read.sources)).catch(() => setFromScraps([]));
    else setFromScraps([]);
  }, [client, project.id, current, row?.revision]);
  // Page 10: the chapters newer on the remote, read again whenever the doc is (the page opens again after the Git
  // page, where Fetch is pressed).
  const [remote, setRemote] = useState<RemoteChapter[]>([]);
  useEffect(() => void client.designRemote(project.id).then((read) => setRemote(read.chapters)).catch(() => setRemote([])), [client, project.id, overview]);
  useEffect(() => {
    if (current) void loadLinks(current);
    else setLinks([]);
    setPassageMenu(null);
    setQuestioning(null);
  }, [current, row?.revision, loadLinks]);
  // A quest that changes hands or finishes changes its stamp.
  useEffect(() => data.onEvent((event) => (event.topic.startsWith('quest') && current ? void loadLinks(current) : undefined)), [data, current, loadLinks]);
  // A chapter with nothing in it opens in write mode; others in read mode.
  useEffect(() => {
    editingRedraft.current = null;
    if (row) setMode(row.state === 'not_written' ? 'write' : 'read');
    setSaved(false);
    setChapterMenu(false);
  }, [current]);
  useEffect(() => () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    if (undoTimer.current) clearTimeout(undoTimer.current);
  }, []);

  const save = async (value: string) => {
    if (!detail) return;
    try {
      // Saved after 我來改: the route marks the redraft as taken after the user's edit.
      const result = await client.saveDesignChapterText(project.id, detail.chapterId, detail.frontMatter + value, editingRedraft.current ?? undefined);
      if (result.written) {
        editingRedraft.current = null;
        setSaved(true);
        setDetail({ ...detail, text: value, revision: result.revision });
        reload();
      } else reload();
    } catch (error) {
      setFailure(text(error));
    }
  };
  const onWrite = (value: string) => {
    setDraft(value);
    setSaved(false);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => void save(value), SAVE_AFTER_MS);
  };
  const flushSave = () => {
    if (saveTimer.current && detail && draft !== detail.text) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
      void save(draft);
    }
  };
  /** Writes the chapter's text changed by a market dialog; false: it was changed outside meanwhile, nothing written. */
  const replaceText = async (value: string): Promise<boolean> => {
    if (!detail) return false;
    const result = await client.saveDesignChapterText(project.id, detail.chapterId, detail.frontMatter + value);
    reload();
    await loadDetail(detail.chapterId);
    return result.written === true;
  };
  const setFlags = async (flags: { ready?: boolean; numbers?: boolean; market?: boolean }) => {
    if (!row) return;
    setChapterMenu(false);
    try {
      await client.setDesignChapterFlags(project.id, row.chapterId, flags);
      reload();
    } catch (error) {
      setFailure(text(error));
    }
  };
  const removeChapter = async () => {
    if (!row) return;
    setChapterMenu(false);
    try {
      await client.deleteDesignChapter(project.id, row.chapterId);
      setDeleted({ chapterId: row.chapterId, title: row.title });
      if (undoTimer.current) clearTimeout(undoTimer.current);
      undoTimer.current = setTimeout(() => setDeleted(null), UNDO_MS);
      setCurrent(null);
      reload();
    } catch (error) {
      setFailure(text(error));
    }
  };
  const undoDelete = async () => {
    if (!deleted) return;
    const { chapterId } = deleted;
    setDeleted(null);
    try {
      await client.restoreDesignChapter(project.id, chapterId);
      pending.current = chapterId;
      reload();
    } catch (error) {
      setFailure(text(error));
    }
  };
  const addChapter = async () => {
    const name = newChapter.trim();
    if (name === '') return;
    try {
      const made = await client.addDesignChapter(project.id, name);
      setNewChapter('');
      pending.current = made.chapterId;
      reload();
    } catch (error) {
      setFailure(text(error));
    }
  };
  const pick = (chapterId: string) => {
    flushSave();
    setCurrent(chapterId);
    setOpenChapters(false);
  };

  // What waits on this chapter: its redraft, its question cards and its "built differently" items (extras).
  const cards = detail && detail.chapterId === current ? detail.cards : [];
  const redraft = detail && detail.chapterId === current ? detail.redraft : null;
  const differently = detail && detail.chapterId === current ? (detail.builtDifferently ?? []) : [];
  const waiting = cards.length + (redraft ? 1 : 0) + differently.length;
  // With something waiting, the chapter list folds under 1100 px so the chapter keeps its width.
  const columns = waiting > 0 && width < LIST_FOLDS_WITH_TODO && columnsFor(width) === 3 ? 2 : columnsFor(width);
  const fixingNow = fixing && differently.some((item) => item.id === fixing.id) ? fixing : null;
  // One vermilion at a time, following the next step: answers ready to send; nothing while questions wait for an
  // answer or the chapter was changed outside (choosing a version is a choice); a redraft to see; else asking.
  const lead: 'ask' | 'send' | 'redraft' | 'none' = (row && row.disk !== 'same') || fixingNow ? 'none' : cards.length > 0 ? (cards.some(countsForSending) ? 'send' : 'none') : redraft ? 'redraft' : 'ask';
  const beside = width >= TODO_BESIDE;
  // The chapter list and the waiting column, resizable (resizable panels, batch 2): what the user asked for, given back
  // toward the defaults and then the minimums so the chapter keeps 360 px; the 3/2/1 columns stay as they were.
  const chapSide = useSidePanel('planning', 'doc.chapters', t('name.panel.docChapters'), 'left');
  const todoSide = useSidePanel('planning', 'doc.todo', t('name.panel.docTodo'));
  const chapDefault = columns === 3 ? LEFT_THREE : LEFT_TWO;
  const chapSpec = { ...chapSide.state.spec, def: chapDefault };
  const todoColumnWish = (wish: number | undefined) => ({ id: 'todo', spec: todoSide.state.spec, wish });
  const docFit = innerWidths(width - (columns === 3 ? 24 : 12), [
    { id: 'chap', spec: chapSpec, wish: chapSide.wished ? chapSide.width : undefined },
    ...(columns === 3 ? [todoColumnWish(todoSide.wished ? todoSide.width : undefined)] : []),
  ], 360);
  const chapWidth = docFit.widths['chap']!;
  // In two columns the waiting column sits in the chapter list's place, beside the text.
  const todoAlone = (wish: number | undefined) => innerWidths(width - 12, [todoColumnWish(wish)], 360).widths['todo']!;
  const todoWidth = docFit.widths['todo'] ?? todoAlone(todoSide.wished ? todoSide.width : RIGHT_WIDTH);
  const chapMax = innerWidths(width - (columns === 3 ? 24 : 12), [{ id: 'chap', spec: chapSpec, wish: chapSpec.max }, ...(columns === 3 ? [todoColumnWish(todoWidth)] : [])], 360).widths['chap']!;
  const todoMax = columns === 3 ? innerWidths(width - 24, [{ id: 'chap', spec: chapSpec, wish: chapSide.wished ? chapSide.width : undefined }, todoColumnWish(todoSide.state.spec.max)], 360).widths['todo']! : todoAlone(todoSide.state.spec.max);
  const todoShown = columns === 3 ? waiting > 0 : openTodo && waiting > 0;
  const todoOnly = columns < 3 && todoShown && !beside;
  const rounds = [...new Map(cards.filter((card) => card.roundId !== null).map((card) => [card.roundId!, card])).values()];
  const sendAnswers = async (roundId: string) => {
    try {
      await client.sendDesignAnswers(roundId);
      reload();
      if (current) void loadDetail(current);
    } catch (error) {
      setFailure(text(error));
    }
  };
  const showQuote = (quote: string) => {
    flushSave();
    setMode('read');
    if (todoOnly) setOpenTodo(false);
    setFlash(quote);
    setTimeout(() => document.querySelector('[data-testid="design-read"] mark[data-flash="true"]')?.scrollIntoView({ block: 'center' }), 50);
    setTimeout(() => setFlash(null), FLASH_MS);
  };
  const onlyChapters = columns === 1 && openChapters;
  // The history is shown while the chapter is as LUDYN keeps it (a chapter changed outside is settled first).
  const showHistory = mode === 'history' && row !== null && row.disk === 'same' && detail !== null && detail.chapterId === row.chapterId;
  const title = overview?.exists ? (overview.title ?? '') : '';
  // The design doc's folder (在檔案總管打開資料夾) and the chapters in the contents' order (存成我的範本 saves them so).
  const docFolder = overview?.exists ? (/^([a-zA-Z]:[\\/]|[\\/]{2})/.test(overview.folder) ? overview.folder : `${project.folderPath.replace(/[\\/]+$/, '')}\\${overview.folder.replace(/\//g, '\\')}`) : project.folderPath;
  const order = overview?.exists ? (overview.order ?? []) : [];
  const rank = (file: string) => (order.indexOf(file) < 0 ? order.length : order.indexOf(file));
  const inOrder = [...chapters].sort((a, b) => rank(a.file) - rank(b.file));
  const target = overview?.exists ? (overview.targetPlayTime ?? null) : null;
  const colon = getLocale() === 'en' ? ': ' : '：';

  const chapterList = (
    <>
    <aside className={`dcol dchap ${onlyChapters ? 'dcol--full' : ''}`} style={onlyChapters ? undefined : { width: chapWidth }} aria-label={t('name.design.chapterList')} data-testid="design-chapters">
      <div className="dchap__list">
        {chapters.map((chapter: DesignChapterRow) => (
          <button key={chapter.chapterId} type="button" className="dchap__row" data-testid="design-chapter" data-chapter={chapter.chapterId} data-new={broughtBack === chapter.chapterId} data-on={chapter.chapterId === current} aria-current={chapter.chapterId === current} title={chapter.title} onClick={() => pick(chapter.chapterId)}>
            <b>{chapter.title}</b>
            {chapter.openItems > 0 ? (
              <span className="dnum" aria-label={t('say.design.openItems', { n: chapter.openItems })}>
                {chapter.openItems}
              </span>
            ) : (
              <span />
            )}
            <span className="dchap__marks">
              <span className="dchip" data-s={chapter.state}>
                {t(STATE_KEY[chapter.state])}
              </span>
              {chapter.redraftWaiting && (
                <span className="dchip" data-s="questions_open" data-testid="design-chapter-redraft">
                  {t('state.design.redraftWaiting')}
                </span>
              )}
              {chapter.disk !== 'same' && (
                <span className="dchip" data-s="bad">
                  {chapter.conflict ? t('state.design.gitConflict') : t('state.design.changedOutside')}
                </span>
              )}
              {remote.some((one) => one.chapterId === chapter.chapterId) && (
                <span className="dchip" data-s="remote" data-testid="design-chapter-remote">
                  {t('state.design.remoteNewer')}
                </span>
              )}
            </span>
          </button>
        ))}
      </div>
      <div className="dchap__add">
        <input className="dfield" data-testid="design-new-chapter" placeholder={t('name.design.newChapterName')} aria-label={t('name.design.newChapterName')} maxLength={80} value={newChapter} onChange={(event) => setNewChapter(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && void addChapter()} />
        <button type="button" className="dbtn" data-testid="design-add-chapter" disabled={newChapter.trim() === ''} onClick={() => void addChapter()}>
          {t('do.design.addChapter')}
        </button>
      </div>
    </aside>
    {!onlyChapters && <SideEdge panel="doc.chapters" name={t('name.panel.docChapters')} side="left" width={chapWidth} max={chapMax} spec={chapSpec} state={chapSide.state} />}
    </>
  );

  const shownText = detail && detail.chapterId === current ? detail.text : '';
  const blocks = blocksOf(shownText);
  const { figures, footnotes, unsourced, numbers } = useMemo(() => {
    const [all, notes] = [figuresOf(shownText), footnotesOf(shownText)];
    return { figures: all, footnotes: notes, unsourced: bareFigures(all, notes), numbers: citeNumbers(shownText, notes) };
  }, [shownText]);
  const starts = blockStarts(shownText, blocks);
  const quotes: Quote[] = cards.flatMap((card, index) => [card.quote, card.otherQuote?.quote ?? ''].filter((quote) => quote !== '').map((quote) => ({ quote, n: index + 1 })));
  const marks: ChapterMarks = {
    market: row?.market === true,
    footnotes,
    numbers,
    bare: row?.market === true ? unsourced : [],
    onCite: (place) => setMarketOpen({ kind: 'source', place }),
    onBare: (figure) => setMarketOpen({ kind: 'give', figure }),
    onRenewTable: (cites) => setMarketOpen({ kind: 'renew', cites }),
  };
  const nextBare = () => {
    const all = [...document.querySelectorAll<HTMLElement>('[data-testid="design-read"] [data-testid="market-bare"]')];
    if (all.length === 0) return;
    bareAt.current = (bareAt.current + 1) % all.length;
    all[bareAt.current]!.scrollIntoView({ block: 'center' });
    all[bareAt.current]!.focus();
  };
  const members = data.members[project.id] ?? [];
  const nameOf = (memberId: string) => members.find((member) => member.id === memberId)?.name ?? '';
  const places = stampPlaces(blocks, links);
  // 來自紙片〈標題〉: under the last block a scrap's passage holds, while it is still there.
  const scrapPlaces = new Map<number, ScrapSource[]>();
  for (const source of fromScraps) {
    if (source.state !== 'unchanged') continue;
    const passage = source.text.replace(/\s+/gu, '');
    const inside = blocks.map((block, at) => ({ at, text: block.text.replace(/\s+/gu, '') })).filter((one) => one.text !== '' && passage.includes(one.text));
    if (inside.length === 0) continue;
    const at = inside.at(-1)!.at;
    scrapPlaces.set(at, [...(scrapPlaces.get(at) ?? []), source]);
  }
  // The blocks a lit passage holds (the quest's 出處).
  const shine = lit ?? fixingNow?.passageNow ?? fixingNow?.quote ?? null;
  const litBlocks = new Set(shine === null ? [] : blocks.map((block, at) => ({ at, text: block.text.replace(/\s+/gu, '') })).filter((one) => one.text !== '' && shine.replace(/\s+/gu, '').includes(one.text)).map((one) => one.at));
  const linkChange = { client, onChanged: () => current && void loadLinks(current), onFail: (message: string) => setFailure(message) };
  // The link is made from the passage first (so the quest's text names it), then the dialog opens with the title and
  // the text prefilled; the work is attached to the link once it is made.
  const startFrom = async (passage: string, heading: string | null) => {
    if (!detail || !row) return;
    setPassageMenu(null);
    try {
      const made = await client.makeDesignLink(project.id, detail.chapterId, passage);
      const from = heading !== null && heading !== row.title ? t('say.design.launchFrom', { chapter: row.title, heading }) : t('say.design.launchFromChapter', { chapter: row.title });
      setLaunching({ linkId: made.linkId, title: heading ?? row.title, text: `${from}\n\n${passage}\n\n${made.questNote}` });
    } catch (error) {
      setFailure(text(error));
    }
  };
  const sendLaunch = async (linkId: string, input: LaunchTo & { title: string; text: string; artRelated?: boolean; scopeConfirmed: boolean }) => {
    setLaunching(null);
    try {
      if (input.serviceId) {
        const quest = await client.assignQuestToService(input.serviceId, { title: input.title, text: input.text });
        await client.attachDesignLink(linkId, { questId: quest.id });
      } else if (input.toDrawer) {
        const note = await client.addNote({ text: input.text.trim() === '' ? input.title : `${input.title}\n\n${input.text}`, memberId: input.memberId, projectId: project.id });
        await client.attachDesignLink(linkId, { drawerNoteId: note.id });
      } else {
        const quest = await client.assignQuest(input.memberId, { title: input.title, text: input.text, artRelated: input.artRelated, scopeConfirmed: input.scopeConfirmed });
        await client.attachDesignLink(linkId, { questId: quest.id });
      }
      if (current) void loadLinks(current);
    } catch (error) {
      setFailure(text(error));
    }
  };
  const askOnPassage = async () => {
    if (!questioning || !detail || questioning.text.trim() === '') return;
    try {
      await client.addDesignQuestion(project.id, detail.chapterId, { question: questioning.text.trim(), quote: questioning.quote });
      setQuestioning(null);
      reload();
      void loadDetail(detail.chapterId);
    } catch (error) {
      setFailure(text(error));
    }
  };
  const passageItems = (index: number) => [
    { text: t('do.design.startFromThis'), testId: 'design-start-from-this', run: () => void startFrom(passageOf(blocks, index), headingOf(blocks, index)) },
    { text: t('do.design.questionThis'), testId: 'design-question-this', run: () => (setPassageMenu(null), setQuestioning({ index, quote: blocks[index]!.kind === 'heading' ? blocks[index]!.text : passageOf(blocks, index), text: '' })) },
  ];
  const readView =
    blocks.length === 0 ? (
      <div className="ddoc__body">
        <p className="dsay">{t('say.design.emptyChapter')}</p>
      </div>
    ) : (
      <div className="ddoc__body" data-testid="design-read">
        {marks.bare.length > 0 && (
          <div className="mwarn">
            <button type="button" className="dbtn dbtn--gold" data-testid="market-unsourced" onClick={nextBare}>
              {t('do.market.unsourced', { n: marks.bare.length })}
            </button>
          </div>
        )}
        <LinkStamps links={places.get(-1) ?? []} nameOf={nameOf} onOpenQuest={onOpenQuest} change={linkChange} />
        {blocks.map((block, index) => (
          <div key={index} className="dpsg" data-testid="design-passage" data-on={passageMenu === index} data-lit={shine !== null && litBlocks.has(index)}>
            {block.kind === 'heading' ? (
              <h3 data-level={block.level}>{readMarkdown(block.text)}</h3>
            ) : (
              <ChapterText text={block.text} line={starts[index]!} marks={marks} quotes={quotes} flash={flash} />
            )}
            <PassageMore label={t('name.design.passageActions')} open={passageMenu === index} onToggle={() => setPassageMenu(passageMenu === index ? null : index)} items={passageItems(index)} />
            <LinkStamps links={places.get(index) ?? []} nameOf={nameOf} onOpenQuest={onOpenQuest} change={linkChange} />
            {(scrapPlaces.get(index) ?? []).map((source) => (
              <div key={`${source.scrapId}-${source.at}`} className="dlinks">
                <button type="button" className="linkish" data-testid="design-from-scrap" disabled={!onOpenScrap} onClick={() => onOpenScrap?.(source.scrapId)}>
                  {t('name.design.fromScrap', { title: source.scrapTitle })}
                </button>
              </div>
            ))}
            {questioning && questioning.index === index && (
              <div className="dask" data-testid="design-own-question">
                <input className="dfield" autoFocus aria-label={t('do.design.questionThis')} placeholder={t('do.design.questionThis')} value={questioning.text} onChange={(event) => setQuestioning({ ...questioning, text: event.target.value })} onKeyDown={(event) => (event.key === 'Enter' ? void askOnPassage() : event.key === 'Escape' ? setQuestioning(null) : undefined)} />
                <button type="button" className="dbtn" data-testid="design-own-question-send" disabled={questioning.text.trim() === ''} onClick={() => void askOnPassage()}>
                  {t('do.message.send')}
                </button>
                <button type="button" className="dbtn" onClick={() => setQuestioning(null)}>
                  {t('do.cancel')}
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
    );
  // The title line is the file's own and stays; while nothing follows it, the chapter's hint shows where the
  // writing goes (a placeholder, never written into the file).
  const emptyBelowTitle = draft.replace(/\r\n/g, '\n').replace(/^#[^\n]*\n?/, '').trim() === '';
  const writeView = (
    <>
      <div className="ddoc__writewrap">
        <textarea className="ddoc__write" data-testid="design-write" aria-label={row?.title ?? ''} value={draft} onChange={(event) => onWrite(event.target.value)} onBlur={flushSave} />
        {emptyBelowTitle && (
          <span className="ddoc__hint" aria-hidden="true" data-testid="design-write-hint">
            {(row && hints[row.title]) || t('say.design.emptyChapter')}
          </span>
        )}
      </div>
      <p className="dsay" data-testid="design-saved" aria-live="polite">
        {saved ? t('say.design.saved') : ' '}
      </p>
    </>
  );
  // Newer on the remote: the body is what the remote changed, read only (no 讀・寫 then).
  const remoteRow = row && row.disk === 'same' ? remote.find((one) => one.chapterId === row.chapterId) : undefined;
  const docHead = row && (
      <div className="ddoc__head">
        <span className="ddoc__name" data-testid="design-chapter-name">
          {row.title}
        </span>
        <span className="dchip" data-s={row.state}>
          {t(STATE_KEY[row.state])}
        </span>
        {row.numbers && <span className="dchip">{t('name.design.numbers')}</span>}
        {row.market && <span className="dchip" data-testid="market-chip">{t('name.market.chapter')}</span>}
        {row.disk !== 'same' && (
          <span className="dchip" data-s="bad">
            {row.conflict ? t('state.design.gitConflict') : t('state.design.changedOutside')}
          </span>
        )}
        {remoteRow && (
          <span className="dchip" data-s="remote">
            {t('state.design.remoteNewer')}
          </span>
        )}
        <span className="dsp" />
        {row.market && row.disk === 'same' && !remoteRow && detail && detail.chapterId === row.chapterId && (
          <button type="button" className="dbtn" data-testid="market-open" onClick={() => (flushSave(), setMarketOpen({ kind: 'find' }))}>
            {t('do.market.lookUp')}
          </button>
        )}
        {/* No read or write while the chapter waits to be settled. */}
        {row.disk === 'same' && !remoteRow && (
        <span className="dseg" role="group">
          <button type="button" aria-pressed={mode === 'read'} data-testid="design-mode-read" onClick={() => (flushSave(), setMode('read'))}>
            {t('do.design.read')}
          </button>
          <button type="button" aria-pressed={mode === 'write'} data-testid="design-mode-write" onClick={() => setMode('write')}>
            {t('do.design.write')}
          </button>
        </span>
        )}
        <div className="dmore">
          <button type="button" className="dico" aria-label={t('name.design.chapterActions')} aria-haspopup="menu" aria-expanded={chapterMenu} data-testid="design-chapter-more" onClick={() => setChapterMenu(!chapterMenu)}>
            ⋯
          </button>
          {chapterMenu && (
            <div role="menu" className="dmenu" data-testid="design-chapter-menu">
              {/* The whole chapter starts work (only once it has something written). */}
              {detail && detail.chapterId === row.chapterId && blocks.length > 0 && row.disk === 'same' && (
                <button type="button" role="menuitem" data-testid="design-start-from-chapter" onClick={() => (setChapterMenu(false), void startFrom(detail.text, null))}>
                  {t('do.design.startFromChapter')}
                </button>
              )}
              {row.state === 'ready' ? (
                <button type="button" role="menuitem" onClick={() => void setFlags({ ready: false })}>
                  {t('do.design.unmarkReady')}
                </button>
              ) : (
                <button type="button" role="menuitem" data-testid="design-mark-ready" disabled={row.openItems > 0 || row.state === 'not_written'} onClick={() => void setFlags({ ready: true })}>
                  {t('do.design.markReady')}
                  {row.openItems > 0 && <small>{t('say.design.stillOpen', { n: row.openItems })}</small>}
                </button>
              )}
              <button type="button" role="menuitemcheckbox" aria-checked={row.numbers} data-testid="design-numbers" onClick={() => void setFlags({ numbers: !row.numbers })}>
                {t('name.design.numbers')}
              </button>
              <button type="button" role="menuitemcheckbox" aria-checked={row.market === true} data-testid="market-mark" onClick={() => void setFlags({ market: !row.market })}>
                {t('do.market.markChapter')}
              </button>
              <button type="button" role="menuitem" data-testid="design-history-open" onClick={() => (setChapterMenu(false), flushSave(), setMode('history'))}>
                {t('do.design.history')}
              </button>
              <hr />
              <button type="button" role="menuitem" className="dmenu__danger" data-testid="design-delete-chapter" onClick={() => void removeChapter()}>
                {t('do.design.deleteChapter')}
              </button>
            </div>
          )}
        </div>
      </div>
  );
  const docColumn = row && (
    <section className="dcol ddoc" data-testid="design-chapter-view">
      {docHead}
      <ChapterGoals client={client} data={data} projectId={project.id} chapterId={row.chapterId} before={flushSave} />
      {settled && settled.chapterId === row.chapterId && row.disk === 'same' && <SettledNote used={settled.used} onOpenGit={onOpenGit} />}
      {row.disk !== 'same' && detail && detail.chapterId === row.chapterId ? (
        <OutsideView
          client={client}
          projectId={project.id}
          chapterId={row.chapterId}
          conflict={row.conflict === true}
          outsideDiff={detail.outsideDiff ?? []}
          diskHash={detail.diskHash}
          onChanged={() => (reload(), void loadDetail(row.chapterId))}
          onSettled={(used) => setSettled({ chapterId: row.chapterId, used })}
        />
      ) : remoteRow ? (
        <RemoteView remote={remoteRow} onOpenGit={onOpenGit && (() => (flushSave(), onOpenGit()))} />
      ) : mode === 'write' ? (
        writeView
      ) : (
        readView
      )}
    </section>
  );
  const todoColumn = (
    <>
    {!todoOnly && <SideEdge panel="doc.todo" name={t('name.panel.docTodo')} side="right" width={todoWidth} max={todoMax} state={todoSide.state} />}
    <aside className={`dcol dtodo ${todoOnly ? 'dcol--full' : ''}`} style={todoOnly ? undefined : { width: todoWidth }} aria-label={t('name.design.todo')} data-testid="design-todo">
      <div className="dtodo__head">
        <b>{t('name.design.todo')}</b>
        <span className="dnum">{waiting}</span>
        <span className="dsp" />
        {columns < 3 && (
          <button type="button" className="dbtn" data-testid="design-todo-fold" onClick={() => setOpenTodo(false)}>
            {t('do.design.fold')}
          </button>
        )}
      </div>
      <div className="dtodo__cards">
        {redraft && row && (
          <div className="dtodo__redraft" data-testid="design-redraft-card">
            <b>{t('name.design.redraftOf', { name: redraft.memberName, chapter: row.title })}</b>
            <div className="dtodo__end">
              <button type="button" className={lead === 'redraft' ? 'button button--primary' : 'button'} data-testid="design-see-redraft" onClick={() => (flushSave(), setSeeing(redraft.redraftId))}>
                {t('do.design.seeRedraft')}
              </button>
            </div>
          </div>
        )}
        {cards.map((card, index) => (
          <QuestionCard key={card.id} client={client} card={card} number={index + 1} onChanged={() => (reload(), current && void loadDetail(current))} onQuote={showQuote} onOpenRun={(runId) => (flushSave(), openNumbers(project.id, runId, null))} onTarget={async (value) => (await client.setDesignTarget(project.id, value), reload())} />
        ))}
        {row && differently.map((item) => (
          <BuiltDifferentlyCard key={item.id} client={client} projectId={project.id} chapterId={row.chapterId} item={item} fixing={fixingNow?.id === item.id} onFix={(one) => (setFixing(one), one && setMode('read'))} onChanged={() => (reload(), current && void loadDetail(current))} />
        ))}
        {rounds.map((round) => {
          const ready = cards.some((card) => card.roundId === round.roundId && countsForSending(card));
          return (
            <div key={round.roundId} className="dtodo__send">
              <button type="button" className={lead === 'send' && ready ? 'button button--primary' : 'button'} data-testid="design-send-answers" disabled={!ready} onClick={() => void sendAnswers(round.roundId!)}>
                {t('do.design.sendAnswers', { name: round.askedByName })}
              </button>
              <p className="dsay">{t('say.design.sendNote')}</p>
            </div>
          );
        })}
      </div>
    </aside>
    </>
  );
  const rightColumn = columns === 3 ? (waiting > 0 ? todoColumn : <div className="dedge" style={{ width: EDGE_WIDTH }} role="img" aria-label={`${t('name.design.todo')} ${waiting}`} data-testid="design-edge" />) : todoShown ? todoColumn : null;

  // 我來改 and 我來合併: the editor is filled with the redraft's whole text (its own front matter left out); saving it is
  // the user's own change.
  const editFromRedraft = (redraftId: string, whole: string) => {
    const all = whole.replace(/\r\n/g, '\n');
    const front = detail?.frontMatter ?? '';
    editingRedraft.current = redraftId;
    setDraft(front !== '' && all.startsWith(front) ? all.slice(front.length) : all);
    setSaved(false);
    setMode('write');
    setSeeing(null);
  };
  if (seeing && row) {
    return (
      <RedraftPage
        client={client}
        redraftId={seeing}
        chapterTitle={row.title}
        numbers={row.numbers}
        onBack={() => (setSeeing(null), reload())}
        onEdit={(whole) => editFromRedraft(seeing, whole)}
        onUsed={() => (setSeeing(null), reload(), current && void loadDetail(current))}
        onOpenRun={(runId) => openNumbers(project.id, runId, null)}
        onChanged={reload}
      />
    );
  }

  // Page 9: Export beside Ask, never vermilion; while its dialog is open the dialog's Export is the page's one.
  const actions = (
    <span className="dpage__actions" data-testid="design-actions">
      <button type="button" className="button" data-testid="design-export-open" onClick={() => (flushSave(), setExporting(true))}>
        {t('do.design.export')}
      </button>
      <DocMenu onTemplate={() => (flushSave(), setTemplateSaid(null), setExtra('template'))} onDeleted={() => setExtra('deleted')} onFolder={() => void window.ludynShell.showFolder(docFolder)} />
      <button type="button" className={lead === 'ask' && !exporting && extra === null ? 'button button--primary' : 'button'} data-testid="design-ask" onClick={() => setAsking(true)}>
        {t('do.design.ask')}
      </button>
    </span>
  );
  return (
    <main className="page dpage" data-testid="design-page" data-columns={columns} ref={pageRef}>
      {/* In 企劃室 (actionsSlot) its one title row is 企劃室's: the doc's actions go there and its title starts the second
          row; elsewhere the page keeps its own head. */}
      {actionsSlot ? (
        createPortal(actions, actionsSlot)
      ) : (
        <header className="dpage__head">
          {onBack && (
            <button type="button" className="dpage__back" aria-label={t('do.cast.back')} data-testid="design-back" onClick={() => (flushSave(), onBack())}>
              ←
            </button>
          )}
          <h2 className="dpage__title" data-testid="design-page-title">
            {t('name.design.doc')}・{title}
          </h2>
          <span className="dsp" />
          {actions}
        </header>
      )}
      <div className="dpage__sub">
        {actionsSlot && (
          <b className="dpage__doctitle" data-testid="design-page-title">
            {title}
          </b>
        )}
        {columns === 1 && (
          <button type="button" className="dbtn" aria-expanded={openChapters} data-testid="design-open-chapters" onClick={() => setOpenChapters(!openChapters)}>
            {t('name.design.chapterList')} ▾
          </button>
        )}
        {/* With nothing waiting, no 待處理 0. */}
        {columns < 3 && waiting > 0 && !showHistory && (
          <button type="button" className={waiting > 0 && !openTodo ? 'dbtn dbtn--gold' : 'dbtn'} aria-expanded={openTodo} disabled={waiting === 0} data-testid="design-open-todo" onClick={() => (setOpenTodo(!openTodo), setOpenChapters(false))}>
            {t('name.design.todo')} {waiting}
          </button>
        )}
        {/* The summary the bench's bar used to carry (n 章・r 章可以做了・q 題待答) now stays on the page. */}
        <span data-testid="design-summary">{t('say.design.barSummary', barCounts(chapters))}</span>
        <span data-testid="design-target">{target ? `${t('name.design.target')}${colon}${target}` : t('say.design.targetNotSet')}</span>
      </div>
      <div className="dpage__cols">
        {/* Page 10: this chapter's history takes the chapter list's and the waiting column's place. */}
        {showHistory && row && detail ? (
          <ChapterHistory key={row.chapterId} client={client} projectId={project.id} chapterId={row.chapterId} history={detail.history} inUse={detail.revision} current={detail.text} width={width} head={docHead} nameOf={nameOf} onChanged={() => (reload(), void loadDetail(row.chapterId))} />
        ) : (
          <>
        {((columns === 3) || (columns === 2 && !todoShown) || onlyChapters) && chapterList}
        {!onlyChapters && !todoOnly && docColumn}
        {rightColumn}
          </>
        )}
      </div>
      {asking && (
        <RoundDialog client={client} data={data} projectId={project.id} chapters={chapters} current={current} targetSet={target !== null} onClose={() => setAsking(false)} onStarted={() => (setAsking(false), reload())} />
      )}
      {exporting && <ExportDialog client={client} projectId={project.id} title={title} unaccepted={chapters.filter((chapter) => chapter.disk !== 'same').map((chapter) => chapter.title)} onClose={() => setExporting(false)} />}
      {extra === 'template' && <TemplateDialog client={client} projectId={project.id} chapters={inOrder} onClose={() => setExtra(null)} onSaved={(name, replaced) => (setExtra(null), setTemplateSaid({ name, replaced }))} />}
      {extra === 'deleted' && <DeletedDialog client={client} projectId={project.id} onClose={() => setExtra(null)} onBack={(chapterId) => (setBroughtBack(chapterId), deleted?.chapterId === chapterId && setDeleted(null), reload())} />}
      {templateSaid && (
        <div className="dpage__toast" role="status" data-testid="design-template-saved">
          <span>{templateSaid.replaced ? t('say.design.templateReplaced', { name: templateSaid.name }) : t('say.design.templateSaved', { name: templateSaid.name })}</span>
          {templateSaid.replaced && (
            <button type="button" data-testid="design-template-undo" onClick={() => void client.restoreDesignTemplate(templateSaid.replaced!).then(() => setTemplateSaid(null), (error) => setFailure(text(error)))}>
              {t('do.design.undo')}
            </button>
          )}
        </div>
      )}
      {launching && <PassageLaunchDialog client={client} data={data} project={project} members={members} services={services} title={launching.title} text={launching.text} onClose={() => setLaunching(null)} onSend={(input) => void sendLaunch(launching.linkId, input)} />}
      {marketOpen?.kind === 'find' && row && (
        <MarketDialog
          client={client}
          projectId={project.id}
          chapterId={row.chapterId}
          chapterTitle={row.title}
          chapterText={shownText}
          onAskMember={() => (setMarketOpen(null), setAsking(true))}
          onFillContact={onFillContact}
          onClose={() => setMarketOpen(null)}
          onPut={() => {
            setMarketOpen(null);
            setMode('read');
            reload();
            void loadDetail(row.chapterId);
          }}
        />
      )}
      {marketOpen?.kind === 'source' && <SourceCard key={marketOpen.place.cite} client={client} projectId={project.id} place={marketOpen.place} footnote={footnotes.get(marketOpen.place.cite)} figures={figuresAt(shownText, figures, marketOpen.place)} onClose={() => setMarketOpen(null)} onRenew={() => setMarketOpen({ kind: 'renew', cites: [marketOpen.place.cite] })} />}
      {marketOpen?.kind === 'renew' && <RenewDialog client={client} projectId={project.id} cites={marketOpen.cites} text={shownText} onFillContact={onFillContact} onClose={() => setMarketOpen(null)} onWrite={replaceText} />}
      {marketOpen?.kind === 'give' && <GiveSourceDialog client={client} projectId={project.id} figure={marketOpen.figure} text={shownText} onClose={() => setMarketOpen(null)} onWrite={replaceText} />}
      {failure && (
        <p className="dpage__fail" role="alert">
          {failure}
        </p>
      )}
      {deleted && (
        <div className="dpage__toast" role="status" data-testid="design-chapter-deleted">
          <span>{t('say.design.chapterDeleted', { chapter: deleted.title })}</span>
          <button type="button" onClick={() => void undoDelete()}>
            {t('do.design.undo')}
          </button>
        </div>
      )}
    </main>
  );
}


const text = failureText;
