import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type DragEvent } from 'react';
import type { Project } from '../../shared/api-types.ts';
import type { ApiClient } from '../api.ts';
import { failureText } from '../failure.tsx';
import { t, type MessageKey } from '../i18n.ts';
import { whenOf } from '../design/ChapterHistory.tsx';
import { ART_LICENSES, type ArtBoard, type ArtBoardView, type ArtLicense, type ArtRef } from './types.ts';
import { ModelView } from './ModelView.tsx';
import { EmbedView } from './EmbedView.tsx';
import { ArtExportDialog, ArtIgnoreHint, ArtMore } from './ArtExtras.tsx';
import './art.css';
import { useSidePanel } from '../PanelColumn.tsx';
import { browserPictureVerdicts, checkBrowserPictures, pastePictures, refusalOf, sizeText, typingIn, type PasteOutcome } from './paste.ts';
import type { PasteRefusal } from '../../shared/art-paste.ts';
import { BOARD_SCENE_MAX_BYTES } from '../../shared/art-whiteboard.ts';
import { BoardView, type BoardHandle } from './BoardView.tsx';
import type { LiveData } from '../data.ts';
import { MarkedPicture, MarkView } from './MarkView.tsx';
import { Face, shownSituation } from '../ui.tsx';

// Art references, first version. A kind of layout on the bench, beside 紙片: references gathered from this computer or a
// pasted address, each with its source, licence and "what to take from it"; grouped into directions side by side; one
// direction chosen with the stamp (pick, then 蓋章; undone within 6 s); main colours worked out on this computer from the
// pictures (a canvas, nothing sent anywhere).

/** Under this window width one direction is shown at a time and the opened card fills the middle. */
export const ONE_DIRECTION_UNDER = 1100;
/**
 * Under this window width the board opens enlarged: the width at which the board's header goes to two lines (art.css,
 * max-width 1099px). At 860x700 the paper is about 798x547 and the package's ordinary layout, zoom about 0.50 instead
 * of 0.20.
 */
export const OPENS_ENLARGED_UNDER = 1100;
/**
 * The user shrank the board with ⤡ (or Esc) since LUDYN started: it no longer opens enlarged until LUDYN starts again.
 * Not saved anywhere (like "the enlarged state is not remembered").
 */
let shrunkThisRun = false;
/** The opened card's width. */
export const OPENED_WIDTH = 360;
/** Undo after removing a reference or stamping (as on other pages). */
const UNDO_MS = 6000;
/**
 * Whether the board's header needs two lines (art.css, data-narrow): on one, with the boards' names at their shortest, some
 * button would be cut. The widths are the same on one line or two, so the answer does not change by itself.
 */
function headerNeeds(page: HTMLElement): boolean {
  const head = page.querySelector<HTMLElement>(':scope > .board__head');
  if (!head) return false;
  const style = getComputedStyle(head);
  const parts = [...head.children].filter((one): one is HTMLElement => one instanceof HTMLElement && !one.matches('.dsp, .board__break') && one.offsetWidth > 0);
  const gap = parseFloat(style.columnGap) || 0;
  let need = gap * Math.max(0, parts.length); // the empty space between the two groups has a gap too
  for (const part of parts) need += part.matches('.artchips:not(.artlayouts--view)') ? parseFloat(getComputedStyle(part).minWidth) || 0 : Math.max(part.offsetWidth, part.scrollWidth);
  return need > head.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
}
/** Main colours per direction. */
const COLOURS_MAX = 6;

const LICENSE_KEY: Record<ArtLicense, MessageKey> = {
  unknown: 'name.art.lic.unknown',
  own: 'name.art.lic.own',
  cc0: 'name.art.lic.cc0',
  ccby: 'name.art.lic.ccby',
  ccbysa: 'name.art.lic.ccbysa',
  ccbync: 'name.art.lic.ccbync',
  bought: 'name.art.lic.bought',
  custom: 'name.art.lic.custom',
};

const message = failureText;

/**
 * The row of boards in 企劃室's 美術參考 tab: one small chip per board, by its name, and 新增一張美術參考 (named in place). It
 * replaced the bench's layouts row (紙片, 美術參考：{name}, "＋").
 */
export function ArtBoardChips({ client, project, boards, current, onPick, onChanged, renaming = null, onRenamed }: { client: ApiClient; project: Project; boards: ArtBoard[]; current: string | null; onPick: (boardId: string | null) => void; onChanged: (made?: string) => void; renaming?: string | null; onRenamed?: () => void }) {
  const [naming, setNaming] = useState<string | null>(null);
  // 改名: the board's name becomes a field in place; Enter or leaving it saves, Esc cancels.
  const [newName, setNewName] = useState('');
  // Filled before the field is drawn: with an effect it showed empty for a moment (smoke-art-screens read it so once).
  useLayoutEffect(() => setNewName(boards.find((board) => board.id === renaming)?.name ?? ''), [renaming]);
  const rename = async (save: boolean) => {
    const id = renaming;
    const name = newName.trim();
    onRenamed?.();
    if (!save || !id || name === '' || name === boards.find((board) => board.id === id)?.name) return;
    try {
      await client.renameArtBoard(id, name);
      onChanged(id);
    } catch (error) {
      setFailure(message(error));
    }
  };
  const [failure, setFailure] = useState<string | null>(null);
  const make = async () => {
    const name = (naming ?? '').trim();
    setNaming(null);
    if (name === '') return;
    try {
      const board = await client.createArtBoard(project.id, name);
      onChanged(board.id);
    } catch (error) {
      setFailure(message(error));
    }
  };
  return (
    <>
      {/* --chip-others: how many chips besides the chosen one, for the row's narrowest width (art.css). */}
      <span className="artlayouts artchips" role="group" aria-label={t('name.art.refs')} data-testid="art-board-chips" style={{ '--chip-others': Math.max(0, boards.length - 1) } as CSSProperties}>
        {boards.map((board) =>
          renaming === board.id ? (
            <input
              key={board.id}
              className="artlayouts__name"
              autoFocus
              maxLength={40}
              aria-label={t('name.art.boardName')}
              data-testid="art-board-rename"
              value={newName}
              onFocus={(event) => event.target.select()}
              onChange={(event) => setNewName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void rename(true);
                if (event.key === 'Escape') void rename(false);
              }}
              onBlur={() => void rename(true)}
            />
          ) : (
            <button key={board.id} type="button" aria-pressed={current === board.id} data-testid="art-board-chip" data-board={board.id} title={board.name} onClick={() => onPick(board.id)}>
              {board.name}
            </button>
          ),
        )}
        {naming !== null && (
          <input
            className="artlayouts__name"
            autoFocus
            maxLength={40}
            aria-label={t('name.art.boardName')}
            data-testid="art-board-name"
            placeholder={t('name.art.boardNameExample')}
            value={naming}
            onChange={(event) => setNaming(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void make();
              if (event.key === 'Escape') setNaming(null);
            }}
            onBlur={() => void make()}
          />
        )}
      </span>
      <button type="button" className="button artlayouts__new" data-testid="art-board-new" title={t('do.art.newBoard')} onClick={() => setNaming('')}>
        {t('do.art.newBoard')}
      </button>
      {failure && (
        <span className="board__problem" role="alert">
          {failure}
        </span>
      )}
    </>
  );
}

/** Object URLs for the references' pictures (revoked when they change or the board goes away). */
function usePictures(client: ApiClient, refs: ArtRef[]): Record<string, string> {
  const [urls, setUrls] = useState<Record<string, string>>({});
  // Pictures, and 3D references (files and Sketchfab embeds) with a saved angle (their card shows the angle).
  const shown = (ref: ArtRef) => ref.kind === 'image' || ((ref.kind === 'model' || ref.embedUid !== null) && ref.angleFile !== null);
  const key = refs.filter(shown).map((ref) => `${ref.id}:${ref.file}:${ref.angleFile}`).join(',');
  useEffect(() => {
    let alive = true;
    const made: string[] = [];
    void Promise.all(
      refs
        .filter(shown)
        .map(async (ref) => {
          try {
            const url = await client.artFileUrl(ref.id, ref.kind === 'image' ? 'file' : 'angle');
            made.push(url);
            return [ref.id, url] as const;
          } catch {
            return null;
          }
        }),
    ).then((pairs) => {
      if (alive) setUrls(Object.fromEntries(pairs.filter((pair): pair is readonly [string, string] => pair !== null)));
      else for (const url of made) URL.revokeObjectURL(url);
    });
    return () => {
      alive = false;
      for (const url of made) URL.revokeObjectURL(url);
    };
  }, [client, key]);
  return urls;
}

/**
 * A picture's main colours, worked out here (requirement 2.1.6: on this computer): drawn small on a canvas, the
 * pixels counted in coarse bins; transparent and near-white pixels left out. The most common bins, as CSS colours.
 */
export function coloursOf(image: HTMLImageElement, count = 4): string[] {
  const size = 48;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return [];
  context.drawImage(image, 0, 0, size, size);
  const data = context.getImageData(0, 0, size, size).data;
  const bins = new Map<string, number>();
  for (let at = 0; at < data.length; at += 4) {
    const [r, g, b, a] = [data[at]!, data[at + 1]!, data[at + 2]!, data[at + 3]!];
    if (a < 200 || (r > 232 && g > 232 && b > 232)) continue;
    const bin = `${r >> 5},${g >> 5},${b >> 5}`;
    bins.set(bin, (bins.get(bin) ?? 0) + 1);
  }
  return [...bins.entries()]
    .sort((x, y) => y[1] - x[1])
    .slice(0, count)
    .map(([bin]) => {
      const [r, g, b] = bin.split(',').map((value) => Number(value) * 32 + 16);
      return `rgb(${r}, ${g}, ${b})`;
    });
}

function usePalettes(pictures: Record<string, string>): Record<string, string[]> {
  const [palettes, setPalettes] = useState<Record<string, string[]>>({});
  const key = Object.keys(pictures).sort().join(',');
  useEffect(() => {
    let alive = true;
    for (const [refId, url] of Object.entries(pictures)) {
      const image = new Image();
      image.onload = () => alive && setPalettes((was) => ({ ...was, [refId]: coloursOf(image) }));
      image.src = url;
    }
    return () => {
      alive = false;
    };
  }, [key]);
  return palettes;
}

/**
 * References the browser extension sent since LUDYN opened: a mint ring on their cards until the next act on the
 * page, also when the board is opened later; the ones whose ring has gone are remembered here.
 */
const OPENED_AT = new Date().toISOString();
const seenArrivals = new Set<string>();

/**
 * A dialog of LUDYN's over the board. The drawing package marks its own pickers (the colours in its properties panel, shown
 * whenever something is chosen in its normal layout) aria-modal too: those are part of the board and do not count.
 */
/**
 * Enlarged, the board covers the crew column; who needs the user still shows. The same rule and the same look as the
 * folded crew strip (CrewFrame): the face of each member standing still because of the user (a question, a finished
 * turn waiting, a hand-over), with the red dot. Nothing when nobody does, so it takes no room. Pressing one shrinks the
 * board: the crew column is back, with that member in it.
 */
function BoardCalls({ data, projectId, onShrink }: { data: LiveData | undefined; projectId: string; onShrink(): void }) {
  const waiting = (data?.members[projectId] ?? []).filter((member) => member.now.stoppedSince !== null);
  if (waiting.length === 0) return null;
  return (
    <span className="artcalls" data-testid="art-board-calls">
      {waiting.map((member) => {
        const role = data?.roles.find((one) => one.id === member.roleId);
        const said = t('name.crew.face', { role: role?.title ?? member.name, state: t(`state.member.${shownSituation(member)}` as MessageKey) });
        return (
          <button key={member.id} type="button" className="artcalls__who" aria-label={said} title={`${member.name} · ${t(`state.member.${shownSituation(member)}` as MessageKey)}`} data-testid="art-board-call" data-member={member.id} onClick={onShrink}>
            {role?.avatar && <Face avatar={role.avatar} situation={shownSituation(member)} size="full" className="artcalls__face" />}
            <i aria-hidden="true" />
          </button>
        );
      })}
    </span>
  );
}

const dialogOverBoard = (): boolean => [...document.querySelectorAll('[aria-modal="true"]')].some((dialog) => !dialog.closest('[data-art-whiteboard]'));

export function ArtBoardPage({ client, project, boards, boardId, layouts, onBoardsChanged, onRename, onDelete, chosenExtra, data }: { data?: LiveData; client: ApiClient; project: Project; boards: ArtBoard[]; boardId: string; layouts: React.ReactNode; onBoardsChanged: () => void; onRename: () => void; onDelete: (board: ArtBoard) => void; chosenExtra?: (covered: boolean) => React.ReactNode }) {
  const [exporting, setExporting] = useState(false);
  // The opened reference's column, resizable (resizable panels, batch 2).
  const openSide = useSidePanel('planning', 'art.open', t('name.panel.artOpen'), 'right', 360);
  const [view, setView] = useState<ArtBoardView | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const [url, setUrl] = useState('');
  const [toast, setToast] = useState<{ text: string; undo?: () => Promise<unknown> } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [narrow, setNarrow] = useState(() => window.innerWidth < ONE_DIRECTION_UNDER);
  // No room for the opened reference beside 360 px of the board (a suggestions column is open, a narrow window): it takes
  // the board's place, as in a narrow window; closing it brings the board back.
  const [mainBox, setMainBox] = useState<HTMLDivElement | null>(null);
  const [mainWidth, setMainWidth] = useState(0);
  useEffect(() => {
    if (!mainBox) return;
    const measure = () => setMainWidth(mainBox.clientWidth);
    const observer = new ResizeObserver(measure);
    observer.observe(mainBox);
    measure();
    return () => observer.disconnect();
  }, [mainBox]);
  const tight = mainWidth > 0 && mainWidth - 12 - openSide.state.spec.min < 360;
  const [over, setOver] = useState(false);
  // Fourth version (2.1): what the last paste could not add, the cards it added (a mint ring until the next act), and
  // the reference waiting for 拿掉 to be confirmed.
  const [pasteNote, setPasteNote] = useState<PasteOutcome | null>(null);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  // The line under the page when the extension added one while this page is open, with 改放到….
  const [arrival, setArrival] = useState<{ refId: string; boardId: string; browser: string; board: string } | null>(null);
  const [moving, setMoving] = useState(false);
  const [confirming, setConfirming] = useState<ArtRef | null>(null);
  // Whiteboards holding a card of the one about to be deleted: the question says the card keeps its source.
  const [onWalls, setOnWalls] = useState(0);
  useEffect(() => {
    setOnWalls(0);
    if (!confirming) return;
    let gone = false;
    void client.whiteboardsWithRef(confirming.id).then((answer) => !gone && setOnWalls(answer.count)).catch(() => {});
    return () => {
      gone = true;
    };
  }, [client, confirming]);
  // The mark view (2.3) over the page: which reference, and which mark to light up when it opens.
  const [marking, setMarking] = useState<{ refId: string; focus: number | null } | null>(null);
  const [pageBox, setPageBox] = useState<HTMLElement | null>(null);
  // The crew column open takes the header's room in a wide window too: two lines when one cannot hold it, as always
  // in a window under 1100.
  const [twoLines, setTwoLines] = useState(false);
  useLayoutEffect(() => {
    if (!pageBox) return;
    const measure = () => setTwoLines(headerNeeds(pageBox));
    measure();
    const watcher = new ResizeObserver(measure);
    watcher.observe(pageBox);
    return () => watcher.disconnect();
  }, [pageBox]);
  // What stands in the header changes with the page (the style book's two faces come once it is read).
  useLayoutEffect(() => {
    if (pageBox) setTwoLines(headerNeeds(pageBox));
  });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Fourth version, part two: Cards or Board (choice 5, remembered per board), the board's handle, and references this
  // page just pasted as against ones added in Cards that the board places when it opens.
  const [mode, setMode] = useState<'cards' | 'board' | null>(null);
  const boardHandle = useRef<BoardHandle>(null);
  // In board mode the add row is a menu in the head (加圖片 ▾), 便利貼 is in the head, and the board can be enlarged over
  // the whole window (not remembered); Esc puts it back.
  const [boardReady, setBoardReady] = useState(false);
  const [adding, setAdding] = useState(false);
  const [big, setBig] = useState(false);
  // Shrunk by the user: no more opening enlarged in this run of LUDYN.
  const shrink = () => {
    shrunkThisRun = true;
    setBig(false);
  };
  // In a window under 1100 wide the board opens enlarged, unless the user shrank it since LUDYN started.
  useEffect(() => {
    if (mode === 'board' && !shrunkThisRun && window.innerWidth < OPENS_ENLARGED_UNDER) setBig(true);
  }, [mode]);
  const addBox = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!adding) return;
    const away = (event: MouseEvent) => !addBox.current?.contains(event.target as Node) && setAdding(false);
    const key = (event: KeyboardEvent) => event.key === 'Escape' && (event.stopPropagation(), setAdding(false));
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('mousedown', away);
      window.removeEventListener('keydown', key, true);
    };
  }, [adding]);
  // 放大白板 and 縮回 change the paper's size: the whole board is fitted in view again.
  const bigBefore = useRef(big);
  useEffect(() => {
    if (bigBefore.current === big) return;
    bigBefore.current = big;
    void boardHandle.current?.fit();
  }, [big]);
  useEffect(() => {
    if (!big) return;
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // A dialog of its own (a reference opened, removing asked) takes Esc first; so do the words being written.
      if (dialogOverBoard() || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement) return;
      // The package's own Esc first: it ends writing or drawing, closes its menus and panels, lets go of what is
      // chosen. Only when it has none of those does Esc put the board back.
      if (boardHandle.current?.packageWantsEsc()) return;
      shrink();
    };
    // Capture, so it is read before the package handles Esc (and stops it); the package's state is read as it was.
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [big]);
  const pastedIds = useRef(new Set<string>());

  const load = useCallback(
    () =>
      client
        .artBoard(boardId, true)
        .then((found) => {
          setView(found);
          const arrived = found.refs.filter((one) => one.via === 'browser' && one.addedAt >= OPENED_AT && !seenArrivals.has(one.id)).map((one) => one.id);
          if (arrived.length > 0) setFresh((now) => new Set([...now, ...arrived]));
          setMode((now) => now ?? found.board.view);
        })
        .catch((error) => setFailure(message(error))),
    [client, boardId],
  );
  const watch = useCallback((listener: () => void) => data?.onEvent((event) => event.topic === 'art.board' && event.id === boardId && listener()) ?? (() => undefined), [data, boardId]);
  // The extension added one (to this board or another of this project): said in one line; this board's own is placed
  // where the board shows now and read again.
  useEffect(
    () =>
      data?.onEvent((event) => {
        if (event.topic !== 'art.from_browser') return;
        const info = event.data as { boardId: string; refId: string; browser: string; board: string };
        if (!boards.some((one) => one.id === info.boardId)) return;
        // A picture is decoded here first and its decoded size checked; only then is it said as added.
        void checkBrowserPictures(client, project.id).then((results) => {
          sayRefused(results);
          if (browserPictureVerdicts.get(info.refId)) {
            // An earlier "added" line would stand beside "not added": it goes.
            setArrival(null);
            void load();
            onBoardsChanged();
            return;
          }
          setArrival(info);
          setMoving(false);
          if (info.boardId === boardId) {
            pastedIds.current.add(info.refId);
            void load();
          } else onBoardsChanged();
        }, (error) => setFailure(message(error)));
      }) ?? undefined,
    [data, boards, boardId, load, onBoardsChanged, client, project.id],
  );
  // Pictures the extension sent while this page was not open are checked when it opens.
  useEffect(() => {
    void checkBrowserPictures(client, project.id).then((results) => {
      sayRefused(results);
      if (results.some((one) => one.refusal)) {
        void load();
        onBoardsChanged();
      }
    }, (error) => setFailure(message(error)));
  }, [client, project.id]);
  useEffect(() => {
    setOpened(null);
    setPicked(null);
    setShown(null);
    void load();
  }, [load]);
  // A board renamed (or the list read again): this board's own view is read again, so its name is the new one.
  const boardsKey = boards.map((one) => `${one.id}:${one.name}`).join(',');
  useEffect(() => void load(), [boardsKey]);
  useEffect(() => {
    const onResize = () => setNarrow(window.innerWidth < ONE_DIRECTION_UNDER);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  // The next act after a paste takes the mint ring off its cards.
  useEffect(() => {
    if (fresh.size === 0) return;
    const clear = () => {
      for (const id of fresh) seenArrivals.add(id);
      setFresh(new Set());
    };
    window.addEventListener('pointerdown', clear, { once: true });
    window.addEventListener('keydown', clear, { once: true });
    return () => {
      window.removeEventListener('pointerdown', clear);
      window.removeEventListener('keydown', clear);
    };
  }, [fresh]);

  const refs = view?.refs ?? [];
  const pictures = usePictures(client, refs);
  const palettes = usePalettes(pictures);
  /** What the window refused of the extension's pictures, said with the paste refusal lines. */
  const sayRefused = (results: Array<{ file: string; refusal: PasteRefusal | null }>) => {
    const lines = results.flatMap((one) => (one.refusal ? [refusalLine(one.file, one.refusal)] : []));
    if (lines.length > 0) say(lines.join(' '));
  };
  const say = (text: string, undo?: () => Promise<unknown>) => {
    if (timer.current) clearTimeout(timer.current);
    setToast({ text, ...(undo ? { undo } : {}) });
    timer.current = setTimeout(() => setToast(null), UNDO_MS);
  };
  const run = async (work: () => Promise<unknown>) => {
    setFailure(null);
    try {
      await work();
      await load();
    } catch (error) {
      setFailure(message(error));
    }
  };

  // Ctrl+V on this page: only the paste event, never a key of its own, so the context menu's paste is the same; only
  // while this page is shown, no dialog is open and the keyboard is not in a field.
  const pasteRef = useRef<(event: ClipboardEvent) => void>(() => {});
  pasteRef.current = (event: ClipboardEvent) => {
    if (mode === 'board' || !view || !pageBox || !pageBox.isConnected || pageBox.offsetParent === null) return;
    if (typingIn(event.target) || dialogOverBoard() || exporting || confirming || marking) return;
    const data = event.clipboardData;
    if (!data) return;
    event.preventDefault();
    const files = [...data.files];
    const html = data.getData('text/html');
    const text = data.getData('text/plain');
    setPasteNote(null);
    setFailure(null);
    void (async () => {
      try {
        const outcome = await pastePictures(client, view.board.id, { files, html, text }, window.ludynShell);
        await load();
        if (outcome.link) return;
        if (outcome.none?.why === 'nothing') return say(t('say.art.pasteNothing'));
        if (outcome.none || outcome.refused.length > 0) setPasteNote(outcome);
        if (outcome.added.length > 0) {
          const added = outcome.added;
          setFresh(new Set(added.map((one) => one.id)));
          // A narrow window shows Not grouped, where they went.
          setShown('');
          say(t('say.art.pasted', { n: added.length }), async () => {
            for (const one of added) await client.removeArtRef(one.id);
          });
        }
      } catch (error) {
        setFailure(message(error));
        await load();
      }
    })();
  };
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => pasteRef.current(event);
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, []);

  // On the board: every paste and every drop is LUDYN's before the drawing package sees it. Pictures go the way of 2.1
  // (a reference with its source, or 出處不知道); the package's own clipboard data is pasted by LUDYN without any picture; a
  // web address becomes a link reference; other words become writing on the board. A drop takes files only.
  const bringIn = (files: File[], html: string, text: string, own: unknown[] | null) => {
    if (!view) return;
    setPasteNote(null);
    setFailure(null);
    if (files.length === 0 && own) {
      const came = boardHandle.current?.pasteElements(own) ?? 0;
      if (came === 'too_big') say(t('say.art.boardPasteTooBig'));
      else if (came === 0) say(t('say.art.pasteNothing'));
      return;
    }
    void (async () => {
      try {
        const outcome = await pastePictures(client, view.board.id, { files, html, text }, window.ludynShell);
        if (outcome.none?.why === 'nothing') {
          if (text.trim() !== '') boardHandle.current?.pasteText(text);
          else say(t('say.art.pasteNothing'));
          return;
        }
        if (outcome.link) pastedIds.current.add(outcome.link.id);
        for (const one of outcome.added) pastedIds.current.add(one.id);
        await load();
        if (outcome.none || outcome.refused.length > 0) setPasteNote(outcome);
        if (outcome.added.length > 0) {
          const added = outcome.added;
          say(t('say.art.boardPasted', { n: added.length }), async () => {
            for (const one of added) await client.removeArtRef(one.id);
          });
        }
      } catch (error) {
        setFailure(message(error));
        await load();
      }
    })();
  };
  const boardPasteRef = useRef<(event: ClipboardEvent) => void>(() => {});
  boardPasteRef.current = (event: ClipboardEvent) => {
    if (mode !== 'board' || !view || !pageBox || !pageBox.isConnected || pageBox.offsetParent === null) return;
    if (dialogOverBoard() || exporting || confirming || marking) return;
    // Writing in a field or in the drawing's own text box: the words go in as the field takes them, the package sees none.
    event.stopImmediatePropagation();
    if (typingIn(event.target)) return;
    event.preventDefault();
    const data = event.clipboardData;
    if (!data) return;
    const text = data.getData('text/plain');
    const ownText = data.getData('application/vnd.excalidraw+json') || (/^\s*\{/.test(text) ? text : '');
    // The package's clipboard data over 12 MB is not even read; none of it comes in.
    if (ownText !== '' && /"type"\s*:\s*"excalidraw/.test(ownText.slice(0, 400)) && new Blob([ownText]).size > BOARD_SCENE_MAX_BYTES) {
      setPasteNote(null);
      say(t('say.art.boardPasteTooBig'));
      return;
    }
    let own: unknown[] | null = null;
    try {
      const parsed = ownText ? (JSON.parse(ownText) as { type?: unknown; elements?: unknown }) : null;
      if (parsed && (parsed.type === 'excalidraw/clipboard' || parsed.type === 'excalidraw') && Array.isArray(parsed.elements)) own = parsed.elements;
    } catch {
      own = null;
    }
    bringIn([...data.files], data.getData('text/html'), own ? '' : text, own);
  };
  const boardDropRef = useRef<(event: globalThis.DragEvent) => void>(() => {});
  boardDropRef.current = (event: globalThis.DragEvent) => {
    if (mode !== 'board' || !(event.target instanceof Element) || !event.target.closest('[data-art-whiteboard]')) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.type !== 'drop') return;
    const files = [...(event.dataTransfer?.files ?? [])];
    if (files.length > 0) bringIn(files, '', '', null);
  };
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => boardPasteRef.current(event);
    const onDrag = (event: globalThis.DragEvent) => boardDropRef.current(event);
    window.addEventListener('paste', onPaste, true);
    window.addEventListener('dragover', onDrag, true);
    window.addEventListener('drop', onDrag, true);
    return () => {
      window.removeEventListener('paste', onPaste, true);
      window.removeEventListener('dragover', onDrag, true);
      window.removeEventListener('drop', onDrag, true);
    };
  }, []);

  if (!view) {
    return (
      <main className="page bench art" data-testid="art-board">
        <header className="board__head">{layouts}</header>
        {failure && <p className="board__problem">{failure}</p>}
      </main>
    );
  }

  const { board, directions } = view;
  const groups: Array<{ id: string | null; label: string }> = [{ id: null, label: t('name.art.notGrouped') }, ...directions.map((one) => ({ id: one.id, label: t('name.art.direction', { letter: one.letter }) }))];
  const canStamp = !board.chosen && picked !== null && refs.some((ref) => ref.directionId === picked);
  const ref = refs.find((one) => one.id === opened) ?? null;

  // Dropped or chosen files: a picture core refuses (the same checks as a pasted one) is said the same way as a refused
  // paste.
  const addFiles = async (paths: string[]) => {
    const refused: PasteOutcome['refused'] = [];
    setPasteNote(null);
    for (const one of paths.filter((value) => value !== '')) {
      await run(async () => {
        try {
          await client.addArtFile(board.id, one);
        } catch (error) {
          const refusal = refusalOf(error, one.replace(/^.*[\\/]/, ''));
          if (!refusal) throw error;
          refused.push(refusal);
        }
      });
    }
    if (refused.length > 0) setPasteNote({ added: [], refused, none: null, link: null, addedBy: 'files' });
  };
  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setOver(false);
    const paths = [...event.dataTransfer.files].map((file) => window.ludynShell.pathOfFile(file));
    void addFiles(paths);
  };
  const addLink = () => {
    const value = url.trim();
    if (value === '') return;
    void run(async () => {
      await client.addArtLink(board.id, value);
      setUrl('');
    });
  };
  const stamp = () => {
    if (!picked) return;
    const letter = directions.find((one) => one.id === picked)?.letter ?? '';
    void run(async () => {
      await client.chooseArtDirection(board.id, picked);
      say(t('say.art.stamped', { letter }), () => client.chooseArtDirection(board.id, null));
    });
  };
  // 拿掉 asks first; undo stays after it.
  const remove = (one: ArtRef) => setConfirming(one);
  const removeNow = (one: ArtRef) =>
    void run(async () => {
      setConfirming(null);
      await client.removeArtRef(one.id);
      setOpened(null);
      say(t('say.art.removed'), () => client.restoreArtRef(one.id));
    });
  // 拿掉方向 (choice 3): its references stay, now in Not grouped; 復原 brings it back with them.
  const removeDirection = (directionId: string) =>
    void run(async () => {
      const gone = await client.removeArtDirection(directionId);
      if (picked === directionId) setPicked(null);
      say(t('say.art.directionRemoved', { letter: gone.letter, n: gone.refIds.length }), () => client.restoreArtDirection(directionId, { refIds: gone.refIds, wasChosen: gone.wasChosen }));
    });
  const switchTo = (next: 'cards' | 'board') => {
    if (next === mode) return;
    void (async () => {
      if (mode === 'board') await boardHandle.current?.flush();
      setOpened(null);
      setMode(next);
      try {
        await client.setArtBoardView(board.id, { view: next });
      } catch (error) {
        setFailure(message(error));
      }
    })();
  };
  // A picture dragged into or out of a frame: Cards follows, and says where it went.
  const boardMoved = (moved: Array<{ refId: string; directionId: string | null }>) => {
    void load();
    const told = moved
      .map((one) => {
        const target = refs.find((ref) => ref.id === one.refId);
        const letter = directions.find((direction) => direction.id === one.directionId)?.letter;
        return target ? t('say.art.boardMoved', { name: target.file ?? target.url, group: letter ? t('name.art.direction', { letter }) : t('name.art.notGrouped') }) : '';
      })
      .filter((one) => one !== '');
    if (told.length > 0) say(told.join(' '));
  };
  const boardPlaced = (ids: string[]) => {
    setFresh(new Set(ids));
    const fromCards = ids.filter((id) => !pastedIds.current.has(id));
    for (const id of ids) pastedIds.current.delete(id);
    if (fromCards.length > 0) say(t('say.art.boardFromCards', { n: fromCards.length }));
  };
  // In the profile, or in the project where the user keeps it there.
  const showFolder = () => void client.places(project.id).then((view) => window.ludynShell.showFolder(view.places.find((one) => one.kind === 'art-reference')!.path)).catch(() => undefined);

  const card = (one: ArtRef) => {
    const known = one.license !== 'unknown';
    return (
      <button key={one.id} type="button" className="artcard" aria-pressed={opened === one.id} data-testid="art-card" data-ref={one.id} data-kind={one.kind} data-fresh={fresh.has(one.id) || undefined} onClick={() => setOpened(opened === one.id ? null : one.id)}>
        {markable(one) && one.marks.length > 0 ? (
          <MarkedPicture src={pictures[one.id]} marks={one.marks} className="artcard__thumb artcard__thumb--marked" testId="art-card-marked" small />
        ) : one.kind === 'image' ? (
          <span className="artcard__thumb" style={pictures[one.id] ? { backgroundImage: `url(${pictures[one.id]})` } : undefined} />
        ) : one.kind === 'link' && one.embedUid && pictures[one.id] ? (
          <span className="artcard__thumb artcard__thumb--model" data-testid="art-card-angle" style={{ backgroundImage: `url(${pictures[one.id]})` }} />
        ) : one.kind === 'link' && one.embedUid ? (
          <span className="artcard__thumb artcard__thumb--embed" data-testid="art-card-embed">
            {t('name.art.embed')}
          </span>
        ) : one.kind === 'link' ? (
          <span className="artcard__thumb artcard__thumb--link">{t('name.art.linkOnly')}</span>
        ) : pictures[one.id] ? (
          <span className="artcard__thumb artcard__thumb--model" data-testid="art-card-angle" style={{ backgroundImage: `url(${pictures[one.id]})` }} />
        ) : (
          <span className="artcard__thumb artcard__thumb--model">3D</span>
        )}
        <span className={one.take ? 'artcard__take' : 'artcard__take artcard__take--none'} data-testid="art-card-take">
          {one.take || t('say.art.noTake')}
        </span>
        <span className="artcard__src" data-testid="art-card-source">
          {one.sourceUnknown ? t('name.art.clipUnknown') : one.origin === 'computer' ? t('name.art.fromComputer') : one.site}
          {one.author ? `・${one.author}` : ''}
        </span>
        {one.sourceUnknown && (
          <span className="artcard__ask" data-testid="art-card-source-ask">
            {t('say.art.addSourceAsk')}
          </span>
        )}
        {one.marks.length > 0 && (
          <span className="artcard__marks" data-testid="art-card-marks">
            {t('name.art.marksCount', { n: one.marks.length })}
          </span>
        )}
        {one.noAi && (
          <span className="artcard__noai" data-testid="art-card-no-ai" data-why={one.noAiPage ? 'page' : 'site'}>
            {/* The page's own mark; the site's default keeps the first version's sentence. */}
            {one.noAiPage ? t('name.art.noAi') : t('say.art.noAi')}
          </span>
        )}
        <span className="artcard__lic" data-k={one.usable ? 'usable' : known ? 'known' : 'unknown'} data-testid="art-card-license">
          {one.usable ? t('name.art.usable') : known ? t('name.art.licenseIs', { license: one.license === 'custom' && one.licenseNote ? one.licenseNote : t(LICENSE_KEY[one.license]) }) : t('name.art.licenseUnknown')}
        </span>
      </button>
    );
  };

  const column = (group: { id: string | null; label: string }, only = false) => {
    const inside = refs.filter((one) => one.directionId === group.id);
    const colours = group.id === null ? [] : inside.flatMap((one) => (palettes[one.id] ?? []).slice(0, 2)).slice(0, COLOURS_MAX);
    return (
      <section key={group.id ?? 'none'} className={only ? 'artcol artcol--only' : 'artcol'} data-chosen={board.chosen !== null && board.chosen === group.id} aria-label={group.label} data-testid="art-direction" data-direction={group.id ?? ''}>
        <div className="artcol__head">
          <b>{group.label}</b>
          <span className="dsay">{inside.length}</span>
          <span className="dsp" />
          {board.chosen !== null && board.chosen === group.id && (
            <span className="artcol__chosen" data-testid="art-chosen">
              {t('name.art.chosen')}
            </span>
          )}
          {group.id !== null && (
            <button type="button" className="artpick" data-testid="art-remove-direction" onClick={() => removeDirection(group.id!)}>
              {t('do.art.removeDirection', { letter: directions.find((one) => one.id === group.id)?.letter ?? '' })}
            </button>
          )}
          {group.id !== null && !board.chosen && (
            <button type="button" className="artpick" aria-pressed={picked === group.id} data-testid="art-pick" onClick={() => setPicked(picked === group.id ? null : group.id)}>
              {t('do.art.pickDirection')}
            </button>
          )}
        </div>
        {colours.length > 0 && (
          <div className="artcol__colours" title={t('say.art.colors')} aria-label={t('say.art.colors')} data-testid="art-colours">
            {colours.map((colour, index) => (
              <i key={index} style={{ background: colour }} />
            ))}
          </div>
        )}
        <div className="artcol__cards">{inside.length > 0 ? inside.map(card) : <p className="dsay">{t('say.art.dropHere')}</p>}</div>
      </section>
    );
  };

  const detail = ref && (
    <>
    {!narrow && !tight && openSide.edge}
    <aside className={narrow || tight ? 'artopen artopen--full' : 'artopen'} style={narrow || tight ? undefined : { width: openSide.width }} aria-label={t('name.art.thisRef')} data-testid="art-opened">
      <div className="artrow">
        <b>{t('name.art.thisRef')}</b>
        <span className="dsp" />
        <button type="button" className="button" data-testid="art-close" onClick={() => setOpened(null)}>
          {t('do.close')}
        </button>
      </div>
      {ref.kind === 'image' ? (
        <button type="button" className="artopen__bigbutton" aria-label={t('do.art.markUp')} data-testid="art-open-big" onClick={() => setMarking({ refId: ref.id, focus: null })}>
          <MarkedPicture src={pictures[ref.id]} marks={ref.marks} className="artopen__big artopen__big--marked" testId="art-open-marked" />
        </button>
      ) : ref.kind === 'link' && ref.embedUid ? (
        <EmbedView key={ref.id} client={client} refId={ref.id} uid={ref.embedUid} onSaved={() => void load()} onFail={setFailure} />
      ) : ref.kind === 'link' ? (
        <div className="artopen__big artopen__big--link">{t('name.art.linkOnly')}</div>
      ) : (
        <ModelView key={ref.id} client={client} refId={ref.id} onSaved={() => void load()} onFail={setFailure} />
      )}
      {markable(ref) && (
        <div className="artopen__marks" data-testid="art-open-marks">
          <button type="button" className="button" data-testid="art-mark-up" onClick={() => setMarking({ refId: ref.id, focus: null })}>
            {t('do.art.markUp')}
          </button>
          {ref.marks.length > 0 && (
            <ol className="artopen__notes">
              {[...ref.marks]
                .sort((a, b) => a.n - b.n)
                .map((mark) => (
                  <li key={mark.n}>
                    <button type="button" className="artopen__note" data-testid="art-open-note" data-n={mark.n} onClick={() => setMarking({ refId: ref.id, focus: mark.n })}>
                      <b>{mark.n}</b> {mark.note || '—'}
                    </button>
                  </li>
                ))}
            </ol>
          )}
        </div>
      )}
      <label className="artlbl" htmlFor="art-take">
        {t('name.art.take')}
      </label>
      <textarea key={`take-${ref.id}`} id="art-take" className="artta" defaultValue={ref.take} placeholder={t('say.art.takeHint')} maxLength={2000} data-testid="art-take" onBlur={(event) => event.target.value !== ref.take && void run(() => client.updateArtRef(ref.id, { take: event.target.value }))} />
      <div className="artlic" data-k={ref.license === 'unknown' ? 'unknown' : 'known'} data-testid="art-license-box">
        <div className="artrow">
          <label className="artlbl" htmlFor="art-license">
            {t('name.art.licenseField')}
          </label>
          <select id="art-license" className="artsel" value={ref.license} data-testid="art-license" onChange={(event) => void run(() => client.updateArtRef(ref.id, { license: event.target.value }))}>
            {ART_LICENSES.map((one) => (
              <option key={one} value={one}>
                {t(LICENSE_KEY[one])}
              </option>
            ))}
          </select>
        </div>
        {ref.license === 'custom' && <input key={`note-${ref.id}`} className="dfield artfld" aria-label={t('name.art.licenseNote')} defaultValue={ref.licenseNote} maxLength={500} data-testid="art-license-note" onBlur={(event) => event.target.value !== ref.licenseNote && void run(() => client.updateArtRef(ref.id, { licenseNote: event.target.value }))} />}
        <label className="artchk">
          <input type="checkbox" checked={ref.usable} disabled={ref.license === 'unknown'} aria-describedby={ref.license === 'unknown' ? 'art-usable-why' : undefined} data-testid="art-usable" onChange={(event) => void run(() => client.updateArtRef(ref.id, { usable: event.target.checked }))} />
          {t('do.art.usable')}
        </label>
        {ref.license === 'unknown' && (
          <p className="dsay artink" id="art-usable-why" data-testid="art-usable-why">
            {t('say.art.usableWhy')}
          </p>
        )}
        <p className="dsay">{t('say.art.licenseOnly')}</p>
      </div>
      {ref.noAi && (
        <p className="artopen__noai" data-testid="art-opened-no-ai" data-why={ref.noAiPage ? 'page' : 'site'}>
          {ref.noAiPage ? t('name.art.noAi') : t('say.art.noAi')}
        </p>
      )}
      <dl className="artfacts" data-testid="art-facts">
        <dt>{t('name.art.source')}</dt>
        <dd data-testid="art-source">{ref.sourceUnknown ? t('name.art.clipUnknown') : ref.origin === 'computer' ? `${t('name.art.fromComputer')}（${ref.url}）` : ref.url}</dd>
        {ref.pictureUrl !== '' && (
          <>
            <dt>{t('name.art.pictureUrl')}</dt>
            <dd data-testid="art-picture-url">{ref.pictureUrl}</dd>
          </>
        )}
        {ref.via === 'browser' && ref.viaBrowser !== '' && (
          <>
            <dt>{t('name.art.cameFrom')}</dt>
            <dd data-testid="art-came-from">{t('say.art.viaBrowser', { browser: ref.viaBrowser })}</dd>
          </>
        )}
        {ref.pageTitle !== '' && (
          <>
            <dt>{t('name.art.pageTitle')}</dt>
            <dd data-testid="art-page-title">{ref.pageTitle}</dd>
          </>
        )}
        {ref.site !== '' && (
          <>
            <dt>{t('name.art.site')}</dt>
            <dd>{ref.site}</dd>
          </>
        )}
        <dt>
          <label htmlFor="art-author">{t('name.art.author')}</label>
        </dt>
        <dd>
          <input key={`author-${ref.id}`} id="art-author" className="dfield artfld" defaultValue={ref.author} placeholder={t('name.art.notKnown')} maxLength={200} data-testid="art-author" onBlur={(event) => event.target.value !== ref.author && void run(() => client.updateArtRef(ref.id, { author: event.target.value }))} />
        </dd>
        <dt>{t('name.art.added')}</dt>
        <dd>
          {whenOf(new Date(ref.addedAt), new Date())}・{t('name.art.byUser')}
          {ref.via === 'clipboard' ? `・${t('name.art.viaClipboard')}` : ''}
        </dd>
      </dl>
      {ref.sourceUnknown && <AddSource key={`source-${ref.id}`} onAdd={(address) => run(() => client.addArtSource(ref.id, address))} />}
      <div className="artrow">
        <label className="artlbl" htmlFor="art-move">
          {t('name.art.in')}
        </label>
        <select id="art-move" className="artsel" value={ref.directionId ?? ''} data-testid="art-move" onChange={(event) => void run(() => client.updateArtRef(ref.id, { directionId: event.target.value === '' ? null : event.target.value }))}>
          {groups.map((group) => (
            <option key={group.id ?? 'none'} value={group.id ?? ''}>
              {group.label}
            </option>
          ))}
        </select>
      </div>
      <div className="artrow artrow--wrap">
        {boards
          .filter((other) => other.id !== board.id)
          .map((other) => (
            <button key={other.id} type="button" className="button" data-testid="art-copy" data-board={other.id} onClick={() => void run(async () => (await client.copyArtRef(ref.id, other.id), say(t('say.art.copied', { board: other.name }))))}>
              {t('do.art.copyTo', { board: other.name })}
            </button>
          ))}
        <span className="dsp" />
        <button type="button" className="button" data-testid="art-remove" onClick={() => remove(ref)}>
          {t('do.art.remove')}
        </button>
      </div>
    </aside>
    </>
  );

  // One direction at a time: direction A first.
  const showing = (shown === null ? groups[1] : groups.find((group) => (group.id ?? '') === shown)) ?? groups[0]!;
  const body =
    refs.length === 0 ? (
      <div className="artcols">
        <section className="artcol artcol--only" data-testid="art-empty">
          <p className="artink">{t('say.art.empty')}</p>
          <p className="dsay">{t('say.art.folder')}</p>
        </section>
      </div>
    ) : narrow ? (
      detail || (
        <div className="artcols artcols--one">
          <span className="artlayouts" role="group" aria-label={t('name.art.directions')} data-testid="art-direction-tabs">
            {groups.map((group) => (
              <button key={group.id ?? 'none'} type="button" aria-pressed={showing.id === group.id} onClick={() => setShown(group.id ?? '')}>
                {group.label}
              </button>
            ))}
          </span>
          {column(showing, true)}
        </div>
      )
    ) : tight && detail ? (
      detail
    ) : (
      <>
        <div className="artcols">{groups.map((group) => column(group))}</div>
        {detail}
      </>
    );

  // The add row's parts: a row in Cards, the 加圖片 menu on the board (the same words and buttons).
  const addParts = (
    <>
      <span className="artink">{t('say.art.addRow')}</span>
      <input className="dfield artadd__url" type="url" placeholder="https://" aria-label={t('name.art.url')} value={url} data-testid="art-url" autoFocus={mode === 'board'} onChange={(event) => setUrl(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && (addLink(), setAdding(false))} />
      <button type="button" className="button" data-testid="art-add-url" onClick={() => (addLink(), setAdding(false))}>
        {t('do.art.add')}
      </button>
      <button type="button" className="button" data-testid="art-choose-files" onClick={() => (setAdding(false), void window.ludynShell.askForArtFiles().then(addFiles))}>
        {t('do.art.chooseFiles')}
      </button>
      <button type="button" className="button" data-testid="art-paste" onClick={() => (setAdding(false), void window.ludynShell.pasteHere())}>
        {t('do.art.paste')}
      </button>
    </>
  );

  return (
    <main ref={setPageBox} className={`page bench art${over ? ' art--over' : ''}${mode === 'board' ? ' art--board' : ''}${mode === 'board' && big ? ' art--big' : ''}`} data-testid="art-board" data-board={board.id} data-narrow={twoLines} onDragOver={(event) => (event.preventDefault(), setOver(true))} onDragLeave={() => setOver(false)} onDrop={onDrop}>
      {/* 企劃室's head (its name and the two tabs) is above the page; this row starts with the boards' chips. */}
      <header className="board__head">
        {layouts}
        <span className="dsp" />
        {mode === 'board' && (
          <>
            <button type="button" className="button" data-testid="art-board-sticky" disabled={!boardReady} onClick={() => boardHandle.current?.addSticky()}>
              {t('do.art.sticky')}
            </button>
            <div className="dmore" ref={addBox}>
              <button type="button" className="button" aria-haspopup="dialog" aria-expanded={adding} data-testid="art-add-open" onClick={() => setAdding(!adding)}>
                {t('do.art.addPictures')} ▾
              </button>
              {adding && (
                <div className="artaddpop" role="dialog" aria-label={t('do.art.addPictures')} data-testid="art-add">
                  {addParts}
                </div>
              )}
            </div>
          </>
        )}
        {/* Under 1100 wide the board's header is two lines; the second starts here. */}
        {mode === 'board' && <span className="board__break" aria-hidden="true" />}
        {!big && (
        <span className="artlayouts artlayouts--view" role="group" aria-label={t('name.art.views')} data-testid="art-view">
          <button type="button" aria-pressed={mode !== 'board'} data-testid="art-view-cards" onClick={() => switchTo('cards')}>
            {t('name.art.viewCards')}
          </button>
          <button type="button" aria-pressed={mode === 'board'} data-testid="art-view-board" onClick={() => switchTo('board')}>
            {t('name.art.viewBoard')}
          </button>
        </span>
        )}
        {refs.length > 0 && (
          <button type="button" className="button" data-testid="art-new-direction" onClick={() => void run(() => client.addArtDirection(board.id))}>
            {t('do.art.newDirection')}
          </button>
        )}
        <ArtMore onRename={onRename} onShowFolder={showFolder} onExport={() => setExporting(true)} onDelete={() => onDelete(board)} />
        {/* covered: a dialog is open over the page, so the page shows no vermilion of its own (one per screen). */}
        {board.chosen && chosenExtra?.(exporting)}
        {board.chosen ? (
          <button type="button" className="button" data-testid="art-choose-again" onClick={() => void run(async () => (await client.chooseArtDirection(board.id, null), setPicked(null)))}>
            {t('do.art.chooseAgain')}
          </button>
        ) : (
          <button type="button" className={canStamp ? 'button button--primary' : 'button'} disabled={!canStamp} data-testid="art-stamp" onClick={stamp}>
            {t('do.art.stamp')}
          </button>
        )}
        {mode === 'board' && big && <BoardCalls data={data} projectId={project.id} onShrink={shrink} />}
        {mode === 'board' && (
          <button type="button" className="button artbig" aria-label={t(big ? 'do.art.shrink' : 'do.art.enlarge')} title={t(big ? 'do.art.shrink' : 'do.art.enlarge')} aria-pressed={big} data-testid="art-enlarge" onClick={() => (big ? shrink() : setBig(true))}>
            {big ? '⤡' : '⤢'}
          </button>
        )}
      </header>
      <ArtIgnoreHint client={client} projectId={project.id} refsCount={refs.length} />
      {mode !== 'board' && (
        <div className="artadd" data-testid="art-add">
          {addParts}
        </div>
      )}
      {pasteNote && <PasteNote outcome={pasteNote} onClose={() => setPasteNote(null)} />}
      {failure && (
        <p className="board__problem" role="alert" data-testid="art-problem">
          {failure}
        </p>
      )}
      <div className="artmain" ref={setMainBox}>
        {mode === 'board' ? (
          <div className="artboardwrap">
            <BoardView
              ref={boardHandle}
              client={client}
              view={view}
              fresh={fresh}
              onOpen={setOpened}
              onAskRemove={remove}
              onRemoveDirection={removeDirection}
              onPick={setPicked}
              onPlaced={boardPlaced}
              onMoved={boardMoved}
              onFailure={setFailure}
              onReady={setBoardReady}
              say={say}
              watch={watch}
            />
            {detail && <div className="artboardwrap__detail">{detail}</div>}
          </div>
        ) : (
          body
        )}
      </div>
      {marking && (() => {
        const target = refs.find((one) => one.id === marking.refId);
        return target ? <MarkView key={target.id} client={client} refOf={target} src={pictures[target.id]} name={target.file ?? target.url} focus={marking.focus} onClose={() => (setMarking(null), void load())} onSaved={() => undefined} onFail={setFailure} /> : null;
      })()}
      {exporting && <ArtExportDialog client={client} board={board} refs={refs} onClose={() => setExporting(false)} onDone={() => setExporting(false)} />}
      {confirming && <RemoveAsk name={confirming.file ?? confirming.url} extra={[mode === 'board' ? t('say.art.boardRemoveToo') : '', onWalls > 0 ? t('say.art.wallKeepsSource') : ''].filter(Boolean).join(' ') || undefined} onCancel={() => setConfirming(null)} onRemove={() => removeNow(confirming)} />}
      {arrival && (
        <div className="dpage__toast artarrival" role="status" data-testid="art-arrival">
          <span>{t('say.art.fromBrowser', { browser: arrival.browser, board: arrival.board })}</span>
          {moving ? (
            <select
              className="input"
              data-testid="art-arrival-move-to"
              aria-label={t('do.art.moveTo')}
              autoFocus
              defaultValue=""
              onChange={(event) => {
                const to = event.target.value;
                if (!to) return;
                const one = arrival;
                setArrival(null);
                void run(async () => {
                  await client.moveArtRef(one.refId, to);
                  await load();
                  onBoardsChanged();
                });
              }}
            >
              <option value="" disabled>
                {t('do.art.moveTo')}
              </option>
              {boards
                .filter((one) => one.id !== arrival.boardId)
                .map((one) => (
                  <option key={one.id} value={one.id}>
                    {one.name}
                  </option>
                ))}
            </select>
          ) : (
            boards.length > 1 && (
              <button type="button" data-testid="art-arrival-move" onClick={() => setMoving(true)}>
                {t('do.art.moveTo')}
              </button>
            )
          )}
          <button type="button" data-testid="art-arrival-close" onClick={() => setArrival(null)}>
            {t('do.close')}
          </button>
        </div>
      )}
      {toast && (
        <div className="dpage__toast" role="status" data-testid="art-toast">
          <span>{toast.text}</span>
          {toast.undo && (
            <button type="button" data-testid="art-undo" onClick={() => void run(async () => (await toast.undo!(), setToast(null), onBoardsChanged()))}>
              {t('do.design.undo')}
            </button>
          )}
        </div>
      )}
    </main>
  );
}

/** 補上出處: for a picture pasted with no address; the reminder goes once one is added. */
function AddSource({ onAdd }: { onAdd: (address: string) => Promise<unknown> }) {
  const [address, setAddress] = useState('');
  const add = () => {
    if (address.trim() === '') return;
    void onAdd(address.trim());
  };
  return (
    <div className="artsource" data-testid="art-add-source">
      <b className="artlbl">{t('name.art.addSource')}</b>
      <p className="dsay">{t('say.art.addSourceWhy')}</p>
      <div className="artrow">
        <input className="dfield artfld" type="url" placeholder="https://" aria-label={t('name.art.sourceAddress')} value={address} data-testid="art-add-source-url" onChange={(event) => setAddress(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && add()} />
        <button type="button" className="button" data-testid="art-add-source-go" onClick={add}>
          {t('do.art.add')}
        </button>
      </div>
    </div>
  );
}

/** One refused picture in the paste refusal lines: the same words for pasted, dropped and extension pictures. */
function refusalLine(name: string, one: PasteRefusal): string {
  if (one.why === 'too_big') return t('say.art.pasteTooBig', { name, size: sizeText(one.size) });
  if (one.why === 'too_wide') return t('say.art.pasteTooWide', { name, w: one.width, h: one.height });
  if (one.why === 'too_many_pixels') return t('say.art.pasteTooManyPixels', { name, w: one.width, h: one.height });
  if (one.why === 'format') return t('say.art.pasteFormat', { name, type: one.type });
  return t('say.art.pasteUnreadable', { name });
}

/** 這次貼上, or 這次加入的檔案 for dropped or chosen files: every picture not added and why, each saying LUDYN does not shrink it;
 * closed with 知道了. */
export function PasteNote({ outcome, onClose }: { outcome: PasteOutcome; onClose: () => void }) {
  const lines: string[] = [];
  if (outcome.none?.why === 'too_many') lines.push(t('say.art.pasteTooMany', { n: outcome.none.count }));
  for (const one of outcome.refused) lines.push(refusalLine(one.name, one));
  return (
    <div className="artpaste" role="alert" data-testid="art-paste-note">
      <b>{t(outcome.addedBy === 'files' ? 'name.art.thisAdd' : 'name.art.thisPaste')}</b>
      <ul>
        {lines.map((line, index) => (
          <li key={index} data-testid="art-paste-refused">
            {line}
          </li>
        ))}
      </ul>
      <button type="button" className="button" data-testid="art-paste-note-close" onClick={onClose}>
        {t('do.dismiss')}
      </button>
    </div>
  );
}

/** 拿掉「{name}」？: 取消 and 拿掉 (the danger colour, not the page's main button). */
function RemoveAsk({ name, extra, onCancel, onRemove }: { name: string; extra?: string; onCancel: () => void; onRemove: () => void }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onCancel();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);
  return (
    <div className="dround__veil" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onCancel()}>
      <div className="dround" role="dialog" aria-modal="true" aria-labelledby="art-remove-ask" data-testid="art-remove-ask" style={{ width: 440 }}>
        <p className="dround__body" id="art-remove-ask">
          {t('say.art.removeAsk', { name })}
        </p>
        {extra && (
          <p className="dround__body" data-testid="art-remove-extra">
            {extra}
          </p>
        )}
        <div className="dround__end">
          <button type="button" className="button" autoFocus data-testid="art-remove-cancel" onClick={onCancel}>
            {t('do.cancel')}
          </button>
          <button type="button" className="button button--danger" data-testid="art-remove-confirm" onClick={onRemove}>
            {t('do.art.removeConfirm')}
          </button>
        </div>
      </div>
    </div>
  );
}

/** A reference whose picture can be marked: a picture, or a 3D reference's saved angle. */
function markable(ref: ArtRef): boolean {
  return ref.kind === 'image' || ((ref.kind === 'model' || ref.embedUid !== null) && ref.angleFile !== null);
}
