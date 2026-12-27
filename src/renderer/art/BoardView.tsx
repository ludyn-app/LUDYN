import '../drawing-fonts.ts';
import { convertToExcalidrawElements, Excalidraw, hashElementsVersion, newElementWith } from '@excalidraw/excalidraw';
import '@excalidraw/excalidraw/index.css';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BOARD_ELEMENTS_MAX, BOARD_SCENE_MAX_BYTES, BOARD_UI_OPTIONS, boardRefusesPaste, cleanScene, directionIdOf, fileIdOf, isSticky, refIdOf, type BoardElement } from '../../shared/art-whiteboard.ts';
import { barSpot, besideFree, fillFrame, firstLayout, nextFrame, pictureSize, placeNew, spotInFrame, touches, type Box } from '../../shared/art-whiteboard-layout.ts';
import type { ApiClient } from '../api.ts';
import { failureText } from '../failure.tsx';
import { t, useLocale } from '../i18n.ts';
import type { ArtBoardView, ArtRef, BoardNote, BoardScene } from './types.ts';

// The art board's whiteboard. The canvas is the napkin's drawing package (Excalidraw 0.18.1, no new package). Cards and
// Board are one set of references: the drawing keeps only where each picture sits and which reference it is; the
// picture is fed to the package from the reference's own file and never kept with the drawing. A direction is a frame
// (choice 1); a picture is in the frame the package records for it (choice 2). Pictures come in only through LUDYN (the
// page's paste and drop, handled by ArtBoard); anything else that slips in is taken out at once.

/** How long after the last change the board saves itself (the napkin's two seconds). */
export const BOARD_SAVE_AFTER_MS = 2000;
/** No opening or saving files, no export, no sharing; no insert-picture tool. */
/** A sticky note: a yellow box with its writing (LUDYN's own; the package has none). */
/**
 * Room kept around the first layout, in screen pixels: clear of the package's tools (top), footer (bottom) and side
 * buttons (right); on a small paper a share of it, so the layout is not shrunk to nothing. When the package is in its
 * compact layout, at least what its footer and its side buttons measure, plus 10.
 */
export function boardFitOffsets(width: number, height: number, compact: { footer: number; side: number; tools?: number } = { footer: 0, side: 0 }): { top: number; right: number; bottom: number; left: number } {
  const bottom = Math.min(88, Math.round(height * 0.2));
  const right = Math.min(72, Math.round(width * 0.08));
  const top = Math.min(96, Math.round(height * 0.22));
  // A frame's name (方向 A) sits above it, unscaled, like a picture's source line under it: clear of the tools too.
  return { top: compact.tools ? Math.max(top, compact.tools + PACKAGE_CLEAR + CAPTION_HEIGHT) : top, right: compact.side > 0 ? Math.max(right, compact.side + PACKAGE_CLEAR) : right, bottom: compact.footer > 0 ? Math.max(bottom, compact.footer + PACKAGE_CLEAR + CAPTION_HEIGHT) : bottom, left: Math.min(32, Math.round(width * 0.04)) };
}
/** How far LUDYN keeps from the package's own bars (the floating bar's 10 px). */
const PACKAGE_CLEAR = 10;
/** The source line under a picture (and a frame's name above it): screen pixels, not scaled with the board. */
const CAPTION_HEIGHT = 20;
/**
 * What the package's compact layout takes from the paper (Excalidraw 0.18.1: under 730 wide, or under 500 high and under
 * 1000 wide): its footer's height from the paper's bottom, its side buttons' width from the right; and in either layout
 * how far down its tools reach. Measured; 0 when not shown.
 */
export function compactParts(paper: HTMLElement | null): { footer: number; side: number; tools: number } {
  if (!paper) return { footer: 0, side: 0, tools: 0 };
  const box = paper.getBoundingClientRect();
  // The tools along the top (in the compact layout the footer has an .App-toolbar too: only one in the upper half counts).
  const tools = [...paper.querySelectorAll('.App-toolbar')].map((one) => one.getBoundingClientRect()).find((one) => one.height > 0 && one.bottom <= box.top + box.height / 2);
  // .App-bottom-bar itself covers the whole paper (inset 0, no pointer events); the footer drawn is its Island.
  const footer = paper.querySelector('.App-bottom-bar > .Island')?.getBoundingClientRect();
  const side = paper.querySelector('.mobile-misc-tools-container')?.getBoundingClientRect();
  return {
    // Only a part drawn inside the paper's lower or right half counts: before the package has laid it out it sits at 0.
    footer: footer && footer.height > 0 && footer.top >= box.top + box.height / 2 && footer.bottom <= box.bottom + 1 ? Math.round(box.bottom - footer.top) : 0,
    side: side && side.width > 0 && side.left >= box.left + box.width / 2 && side.right <= box.right + 1 ? Math.round(box.right - side.left) : 0,
    tools: tools && tools.top >= box.top - 1 ? Math.round(tools.bottom - box.top) : 0,
  };
}
/**
 * The whole board in view with room around it, clear of the package's tools (top), its footer (bottom), its side
 * buttons (right); never larger than 100 %. (The properties panel, left, is cleared when it opens: clearPanel.) The
 * first layout, and again when 放大白板 changes the paper's size. The package reads its canvas size only on a window
 * resize: told first, and again once its compact footer and side buttons are drawn and can be measured (up to 20
 * frames). Its refresh() moves the canvas offsets only: the width and height it fits to come from its own
 * ResizeObserver, a frame or more after the paper changes. So it waits until the package's size is the drawing area's
 * (up to 30 frames; the board fitted with the old size); past that it fits anyway and says so in the console.
 */
async function fitBoard(target: Api, holder: { current: HTMLElement | null }): Promise<void> {
  target.refresh();
  const frame = () => new Promise((done) => requestAnimationFrame(done));
  await frame();
  await frame();
  const sizes = () => {
    const area = holder.current?.querySelector('.excalidraw')?.getBoundingClientRect();
    const state = target.getAppState();
    return { area: area ? ([Math.round(area.width), Math.round(area.height)] as const) : null, known: [Math.round(state.width), Math.round(state.height)] as const };
  };
  const same = ({ area, known }: ReturnType<typeof sizes>) => !area || (Math.abs(area[0] - known[0]) <= 1 && Math.abs(area[1] - known[1]) <= 1);
  let waited = 0;
  while (!same(sizes()) && waited < 30) {
    await frame();
    waited += 1;
  }
  if (!same(sizes())) console.warn(`board: fitted with the drawing package's old size ${JSON.stringify(sizes())} after ${waited} frames`);
  for (let wait = 0; wait < 20; wait += 1) {
    const paper = holder.current;
    const parts = compactParts(paper);
    const drawn = (selector: string) => Boolean(paper?.querySelector(selector)?.getBoundingClientRect().height);
    if ((!drawn('.App-bottom-bar > .Island') || parts.footer > 0) && (!drawn('.mobile-misc-tools-container') || parts.side > 0)) break;
    await frame();
  }
  target.refresh();
  target.scrollToContent(undefined, { fitToContent: true, maxZoom: 1, canvasOffsets: boardFitOffsets(holder.current?.clientWidth ?? 0, holder.current?.clientHeight ?? 0, compactParts(holder.current)) });
}
const STICKY = { width: 200, height: 120, background: '#ffec99' } as const;

type Element = BoardElement & { version?: number };
type Api = ExcalidrawImperativeAPI;

export interface BoardHandle {
  /** The package's own clipboard data, pasted by LUDYN: no pictures, new ids, in the middle of the view. */
  /** How many elements came in; 'too_big' when the board would pass 5000 elements or 12 MB: none came in. */
  pasteElements(elements: unknown[]): number | 'too_big';
  /** Plain words pasted on the board: a piece of writing in the middle of the view. */
  pasteText(text: string): void;
  /** Saves what is waiting now (switching to Cards, closing). */
  flush(): Promise<void>;
  /**
   * Whether the drawing package has a use for Esc now (放大白板 puts the board back only when it has none): writing, drawing
   * or a tool other than choosing, an open menu, panel, picker or right-click menu. Something chosen is not one: the
   * package's Esc (0.18.1, its finalize action) keeps the choice, and after writing the words stay chosen.
   */
  packageWantsEsc(): boolean;
  /** The whole board in view again (after 放大白板 or 縮回 changed the paper's size). */
  fit(): Promise<void>;
  /** A new sticky note in the middle of the view (便利貼 in LUDYN's head). */
  addSticky(): void;
}

const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => byte.toString(36).padStart(2, '0')).join('').slice(0, 20);
const nameOf = (ref: ArtRef) => ref.file ?? ref.url;
const boxOf = (element: Element): Box => ({ x: element.x, y: element.y, width: element.width, height: element.height });

/** A reference drawn as a picture: a picture, or a 3D reference's saved angle (the same as its card). */
export const pictured = (ref: ArtRef): boolean => ref.kind === 'image' || ((ref.kind === 'model' || ref.embedUid !== null) && ref.angleFile !== null);

interface Picture {
  dataURL: string;
  mimeType: string;
  natural: { width: number; height: number } | null;
}

/** A reference's picture for the package: its data and its own size (the board draws it 220 wide in its proportions). */
async function pictureOf(client: ApiClient, ref: ArtRef): Promise<Picture | null> {
  try {
    const blob = await client.artFileBlob(ref.id, ref.kind === 'image' ? 'file' : 'angle');
    const { dataURL, mimeType } = await dataUrlOf(blob);
    const image = new Image();
    image.src = dataURL;
    await image.decode().catch(() => undefined);
    return { dataURL, mimeType, natural: image.naturalWidth > 0 ? { width: image.naturalWidth, height: image.naturalHeight } : null };
  } catch {
    return null;
  }
}

async function dataUrlOf(blob: Blob): Promise<{ dataURL: string; mimeType: string }> {
  const dataURL = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  return { dataURL, mimeType: blob.type || 'image/png' };
}

/** Drawing elements for references (a picture, or a box for a link with no picture) at the given spots. */
function refElements(refs: ReadonlyArray<{ ref: ArtRef; spot: Box; picture: boolean; frameId: string | null }>): Element[] {
  const skeleton = refs.map(({ ref, spot, picture, frameId }) =>
    picture
      ? { type: 'image' as const, id: randomId(), fileId: fileIdOf(ref.id) as never, status: 'saved' as const, x: spot.x, y: spot.y, width: spot.width, height: spot.height, frameId, customData: { ludyn: 'ref', refId: ref.id } }
      : { type: 'rectangle' as const, id: randomId(), x: spot.x, y: spot.y, width: spot.width, height: spot.height, frameId, strokeStyle: 'dashed' as const, customData: { ludyn: 'ref', refId: ref.id }, label: { text: `${t('name.art.linkOnly')}\n${ref.site || ref.url}` } },
  );
  return convertToExcalidrawElements(skeleton as never, { regenerateIds: false }) as unknown as Element[];
}

function frameElement(directionId: string, letter: string, box: Box): Element {
  return convertToExcalidrawElements([{ type: 'frame', id: randomId(), children: [], name: t('name.art.direction', { letter }), x: box.x, y: box.y, width: box.width, height: box.height, customData: { ludyn: 'frame', directionId } }] as never, { regenerateIds: false })[0] as unknown as Element;
}

export interface BoardViewProps {
  client: ApiClient;
  view: ArtBoardView;
  /** References to ring in mint until the next act (just pasted or just placed). */
  fresh: ReadonlySet<string>;
  /** A reference event (the page's reload) changes this; the board places what is new. */
  onOpen(refId: string): void;
  onAskRemove(ref: ArtRef): void;
  onRemoveDirection(directionId: string): void;
  onPick(directionId: string): void;
  /** References the board just placed in the view (new in Cards, or pasted here). */
  onPlaced(refIds: string[]): void;
  /** After a save that moved references between frames: the page reads the board again. */
  onMoved(moved: Array<{ refId: string; directionId: string | null }>): void;
  onFailure(text: string): void;
  /** Whether the board can take a sticky note yet (便利貼 in the page's head waits for it). */
  onReady?(ready: boolean): void;
  say(text: string): void;
  /** Calls back when members' notes on this board change (the app's event stream). */
  watch?(listener: () => void): () => void;
}

export const BoardView = forwardRef<BoardHandle, BoardViewProps>(function BoardView({ client, view, fresh, onOpen, onAskRemove, onRemoveDirection, onPick, onPlaced, onMoved, onFailure, onReady, say, watch }, handle) {
  const boardId = view.board.id;
  const locale = useLocale();
  const [scene, setScene] = useState<BoardScene | null>(null);
  const [api, setApi] = useState<Api | null>(null);
  const [ready, setReady] = useState(false);
  const [intro, setIntro] = useState(false);
  // The package's hint for one selected picture is "Double click the image or press Enter to crop the image" (its
  // hints.enterCropEditor). Cropping is gone here (double-click and Enter open the reference), and the package has no
  // zh-TW text for it, so it showed in English. While it would show, it is hidden.
  const [cropHint, setCropHint] = useState(false);
  const [notes, setNotes] = useState<BoardNote[]>([]);
  // What is drawn over the canvas, recomputed when the view or the drawing moves: picture captions, the mint rings, the
  // selection's small bar, members' suggestions.
  const [overlay, setOverlay] = useState<{ items: Array<{ refId: string; box: Box }>; frames: Array<{ directionId: string; box: Box }>; selected: { kind: 'ref'; refId: string; box: Box } | { kind: 'frame'; directionId: string; box: Box } | null; anchors: Record<string, Box | null>; others: Box[] }>({ items: [], frames: [], selected: null, anchors: {}, others: [] });
  // The bar over a chosen picture or frame, as drawn (its size decides where it fits).
  const [barSize, setBarSize] = useState({ width: 180, height: 40 });
  const measureBar = useCallback((bar: HTMLElement | null) => {
    if (!bar) return;
    const size = { width: bar.offsetWidth, height: bar.offsetHeight };
    setBarSize((now) => (now.width === size.width && now.height === size.height ? now : size));
  }, []);
  const holder = useRef<HTMLDivElement>(null);
  const revision = useRef(0);
  const savedHash = useRef<number | null>(null);
  /** The drawing's hash when the save timer was last set: the package calls onChange for every redraw, which must not put the save off. */
  const seenHash = useRef<number | null>(null);
  const timer = useRef<number | null>(null);
  const saving = useRef<Promise<void>>(Promise.resolve());
  const loaded = useRef(new Map<string, Promise<Picture | null>>());
  const fed = useRef(new Set<string>());
  /** Ref and frame elements as they were after the last change, to see what the package deleted. */
  const known = useRef(new Map<string, Element>());
  /** Frames the user drew that are being made into directions. */
  const naming = useRef(new Set<string>());
  /** Elements LUDYN itself removes (a reference removed after 拿掉, a direction removed): not asked about again. */
  const letGo = useRef(new Set<string>());
  const viewRef = useRef(view);
  viewRef.current = view;

  useEffect(() => {
    let live = true;
    client
      .artBoardScene(boardId)
      .then((found) => {
        if (!live) return;
        revision.current = found.revision;
        setNotes(found.notes);
        setScene(found);
      })
      .catch((error: unknown) => live && onFailure(failureText(error)));
    return () => {
      live = false;
    };
  }, [client, boardId]);

  const refIds = useMemo(() => new Set(view.refs.map((one) => one.id)), [view.refs]);

  // ---- saving ---------------------------------------------------------------------------------------------------------
  const save = useCallback(() => {
    if (!api) return Promise.resolve();
    const elements = api.getSceneElements() as unknown as Element[];
    const hash = hashElementsVersion(api.getSceneElementsIncludingDeleted());
    const state = api.getAppState();
    saving.current = saving.current.then(async () => {
      if (hash === savedHash.current) return;
      try {
        const done = await client.saveArtBoardScene(boardId, { base_revision: revision.current, elements, appState: { scrollX: state.scrollX, scrollY: state.scrollY, zoom: { value: state.zoom.value } } });
        revision.current = done.revision;
        savedHash.current = hash;
        if (done.moved.length > 0) onMoved(done.moved);
      } catch (error) {
        onFailure(failureText(error));
      }
    });
    return saving.current;
  }, [api, client, boardId, onMoved, onFailure]);
  const later = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      void save();
    }, BOARD_SAVE_AFTER_MS);
  }, [save]);
  const flush = useCallback(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    return save();
  }, [save]);
  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => window.ludynShell?.onClosing?.(() => flushRef.current()), []);
  useLayoutEffect(() => () => void flushRef.current(), []);

  // ---- feeding pictures and placing references ------------------------------------------------------------------------
  const picture = useCallback(
    (ref: ArtRef) => {
      const key = `${ref.id}:${ref.file}:${ref.angleFile}`;
      if (!loaded.current.has(key)) loaded.current.set(key, pictured(ref) ? pictureOf(client, ref) : Promise.resolve(null));
      return loaded.current.get(key)!;
    },
    [client],
  );
  const feed = useCallback(
    async (target: Api, refs: ArtRef[]) => {
      const files = [];
      for (const ref of refs.filter(pictured)) {
        if (fed.current.has(ref.id)) continue;
        const found = await picture(ref);
        if (!found) continue; // Not readable now; the box stays empty until the board is opened again.
        files.push({ id: fileIdOf(ref.id) as never, dataURL: found.dataURL as never, mimeType: found.mimeType as never, created: Date.now() });
        fed.current.add(ref.id);
      }
      if (files.length > 0) target.addFiles(files);
    },
    [picture],
  );
  const sizeOf = useCallback(async (ref: ArtRef) => pictureSize((await picture(ref))?.natural ?? null), [picture]);
  const hasPicture = pictured;

  /** The visible part of the board, in its own coordinates. */
  const viewBox = (target: Api): Box => {
    const state = target.getAppState();
    return { x: -state.scrollX, y: -state.scrollY, width: state.width / state.zoom.value, height: state.height / state.zoom.value };
  };

  /**
   * Makes the drawing agree with the references and directions (Cards and Board are one set): a frame for every direction
   * and none for a removed one, frames named 方向 X, each picture in its direction's frame (moved there when Cards moved it),
   * and references not drawn yet placed in the view. Not on the package's undo list.
   */
  const reconcile = useCallback(
    async (target: Api, first: boolean) => {
      const { refs, directions } = viewRef.current;
      await feed(target, refs);
      const all = target.getSceneElementsIncludingDeleted() as unknown as Element[];
      let elements = all.filter((one) => !one.isDeleted);
      const placed: string[] = [];
      if (first && scene?.fresh) {
        const laid = firstLayout(await Promise.all(refs.map(async (ref) => ({ id: ref.id, directionId: ref.directionId, size: await sizeOf(ref) }))), directions);
        const frames = directions.map((one) => frameElement(one.id, one.letter, laid.frames.get(one.id)!));
        const frameOf = new Map(directions.map((one, index) => [one.id, frames[index]!.id]));
        const pics = refElements(refs.map((ref) => ({ ref, spot: laid.pictures.get(ref.id)!, picture: hasPicture(ref), frameId: ref.directionId ? (frameOf.get(ref.directionId) ?? null) : null })));
        target.updateScene({ elements: [...frames, ...pics] as never, captureUpdate: 'NEVER' as never });
        await fitBoard(target, holder);
        if (!viewRef.current.board.boardIntroSeen) setIntro(true);
        return;
      }
      const live = new Set(directions.map((one) => one.id));
      const letter = new Map(directions.map((one) => [one.id, one.letter]));
      const changed: Element[] = [];
      // Frames: removed directions lose theirs (what was in it stays, outside); every frame is named 方向 X.
      for (const frame of elements.filter((one) => directionIdOf(one))) {
        const direction = directionIdOf(frame)!;
        if (!live.has(direction)) {
          letGo.current.add(frame.id);
          changed.push(newElementWith(frame as never, { isDeleted: true } as never) as unknown as Element);
          for (const child of elements.filter((one) => one.frameId === frame.id)) changed.push(newElementWith(child as never, { frameId: null } as never) as unknown as Element);
        } else if (frame.name !== t('name.art.direction', { letter: letter.get(direction)! })) {
          changed.push(newElementWith(frame as never, { name: t('name.art.direction', { letter: letter.get(direction)! }) } as never) as unknown as Element);
        }
      }
      const apply = (list: Element[]) => {
        const byId = new Map(list.map((one) => [one.id, one]));
        elements = elements.map((one) => byId.get(one.id) ?? one).filter((one) => !one.isDeleted);
        for (const one of list) if (!elements.some((e) => e.id === one.id) && !one.isDeleted) elements.push(one);
      };
      apply(changed);
      // A frame for each direction that has none (a new direction, or one brought back).
      const added: Element[] = [];
      for (const direction of directions) {
        if (elements.some((one) => directionIdOf(one) === direction.id)) continue;
        const frames = elements.filter((one) => directionIdOf(one)).map(boxOf);
        const frame = frameElement(direction.id, direction.letter, nextFrame(frames, elements.filter((one) => refIdOf(one) && !one.frameId).map(boxOf)));
        added.push(frame);
        elements.push(frame);
      }
      // Pictures whose frame disagrees with their direction (Cards moved them): into a free spot of the right frame, or
      // out of every frame into the view.
      const frameOfDirection = (directionId: string) => elements.find((one) => directionIdOf(one) === directionId);
      const moved: Element[] = [];
      const loose: ArtRef[] = [];
      for (const ref of refs) {
        const drawn = elements.find((one) => refIdOf(one) === ref.id);
        if (!drawn) continue;
        const frame = drawn.frameId ? elements.find((one) => one.id === drawn.frameId) : undefined;
        const now = frame ? directionIdOf(frame) : null;
        if (now === ref.directionId) continue;
        if (ref.directionId && frameOfDirection(ref.directionId)) {
          const target = frameOfDirection(ref.directionId)!;
          const taken = elements.filter((one) => one.frameId === target.id && one.id !== drawn.id).map(boxOf);
          const found = spotInFrame(boxOf(target), taken, { width: drawn.width, height: drawn.height });
          moved.push(newElementWith(drawn as never, { x: found.spot.x, y: found.spot.y, frameId: target.id } as never) as unknown as Element);
          if (found.frame.height !== target.height) moved.push(newElementWith(target as never, { height: found.frame.height } as never) as unknown as Element);
        } else {
          loose.push(ref);
          letGo.current.add(drawn.id);
          moved.push(newElementWith(drawn as never, { isDeleted: true } as never) as unknown as Element);
        }
      }
      apply(moved);
      // References not drawn: in the middle of the view, side by side, never touching a frame (2.4).
      const missing = [...refs.filter((ref) => !elements.some((one) => refIdOf(one) === ref.id)), ...loose.filter((ref) => elements.some((one) => refIdOf(one) === ref.id))];
      if (missing.length > 0) {
        const state = target.getAppState();
        const frames = elements.filter((one) => one.type === 'frame').map(boxOf);
        const others = elements.filter((one) => refIdOf(one) || isSticky(one)).map(boxOf);
        const where = placeNew(await Promise.all(missing.map(sizeOf)), viewBox(target), [...frames, ...others], state.zoom.value);
        const made = refElements(missing.map((ref, index) => ({ ref, spot: where.spots[index]!, picture: hasPicture(ref), frameId: null })));
        apply(made);
        placed.push(...missing.map((ref) => ref.id));
        if (where.slide > 0) target.updateScene({ appState: { scrollY: state.scrollY - where.slide } as never });
      }
      if (changed.length + added.length + moved.length + placed.length > 0) {
        target.updateScene({ elements: [...(all.filter((one) => one.isDeleted)), ...elements.filter((one) => !one.isDeleted)] as never, captureUpdate: 'NEVER' as never });
        later();
      }
      if (placed.length > 0) onPlaced(placed);
    },
    [feed, sizeOf, hasPicture, scene?.fresh, later, onPlaced],
  );

  // First drawing, then every time the references or directions change (the page read the board again).
  const refsKey = `${view.refs.map((one) => `${one.id}:${one.directionId}`).join(',')}|${view.directions.map((one) => one.id).join(',')}`;
  const firstDone = useRef(false);
  useEffect(() => {
    if (!api || !scene) return;
    const first = !firstDone.current;
    firstDone.current = true;
    void reconcile(api, first).then(() => {
      if (first) {
        savedHash.current = scene.fresh ? null : hashElementsVersion(api.getSceneElementsIncludingDeleted());
        known.current = new Map((api.getSceneElements() as unknown as Element[]).filter((one) => refIdOf(one) || directionIdOf(one)).map((one) => [one.id, one]));
        setReady(true);
        // The first layout is saved with the view it fitted: the package applies the fit on its next render, so the
        // save waits two frames. Saved at once, it kept 100 % at the origin, and the board opened that way.
        if (scene.fresh) window.requestAnimationFrame(() => window.requestAnimationFrame(() => void save()));
      }
    });
  }, [api, scene, refsKey]);

  // ---- what the package changed -------------------------------------------------------------------------------------
  const place = useCallback(() => {
    if (!api || !holder.current) return;
    const state = api.getAppState();
    const elements = api.getSceneElements() as unknown as Element[];
    // Where the package draws a box on its canvas, from the paper's top left. Not sceneCoordsToViewportCoords: that adds
    // where the package last read its canvas to be on the page, which lags when a line above the paper comes or goes.
    const zoom = state.zoom.value;
    const at = (box: Box): Box => ({ x: (box.x + state.scrollX) * zoom, y: (box.y + state.scrollY) * zoom, width: box.width * zoom, height: box.height * zoom });
    const items = elements.filter((one) => refIdOf(one)).map((one) => ({ refId: refIdOf(one)!, box: at(boxOf(one)) }));
    const frames = elements.filter((one) => directionIdOf(one)).map((one) => ({ directionId: directionIdOf(one)!, box: at(boxOf(one)) }));
    const chosen = Object.keys(state.selectedElementIds).filter((id) => state.selectedElementIds[id]);
    const only = chosen.length === 1 ? elements.find((one) => one.id === chosen[0]) : undefined;
    const selected = only && refIdOf(only) ? { kind: 'ref' as const, refId: refIdOf(only)!, box: at(boxOf(only)) } : only && directionIdOf(only) ? { kind: 'frame' as const, directionId: directionIdOf(only)!, box: at(boxOf(only)) } : null;
    const anchors: Record<string, Box | null> = {};
    for (const note of notes) {
      const anchor = elements.find((one) => one.id === note.anchor);
      anchors[note.id] = anchor ? at(boxOf(anchor)) : null;
    }
    // What the chosen one's bar must not cover: everything else drawn (a picture with its source line under it), not the
    // chosen one, its words, or the frame it is in.
    const others: Box[] = [];
    if (selected && only) {
      for (const one of elements) {
        if (one.id === only.id || one.id === only.frameId || (one as { containerId?: string | null }).containerId === only.id) continue;
        const box = at(boxOf(one));
        others.push(refIdOf(one) ? { ...box, height: box.height + 20 } : box);
      }
      // And the package's own panels and buttons: its tools, the properties panel it opens for what is chosen (normal
      // layout), its menu, zoom, help and library buttons, the compact footer and side buttons.
      const paperBox = holder.current.getBoundingClientRect();
      for (const part of holder.current.querySelectorAll('.Island, .mobile-misc-tools-container, .help-icon, .main-menu-trigger, .layer-ui__wrapper__top-right > *')) {
        const box = part.getBoundingClientRect();
        if (box.width > 0 && box.height > 0) others.push({ x: box.left - paperBox.left, y: box.top - paperBox.top, width: box.width, height: box.height });
      }
    }
    const next = { items, frames, selected, anchors, others };
    setOverlay((now) => (JSON.stringify(now) === JSON.stringify(next) ? now : next));
    // The package opens its properties panel (normal layout, .App-menu__left) when something is chosen, over the left
    // of the paper: a picture or frame under it is moved out, the board slid right by as much. Not while the mouse is
    // down; the panel is drawn a frame after the choice, so it is looked at then.
    requestAnimationFrame(() => {
      const paper = holder.current;
      const panel = paper?.querySelector('.App-menu__left')?.getBoundingClientRect();
      if (!paper || !panel || panel.width === 0) return;
      const now = api.getAppState();
      if (now.cursorButton === 'down') return;
      const paperBox = paper.getBoundingClientRect();
      const right = panel.right - paperBox.left;
      const top = panel.top - paperBox.top;
      const bottom = panel.bottom - paperBox.top;
      const covered = [...items.map((one) => ({ ...one.box, height: one.box.height + CAPTION_HEIGHT })), ...frames.map((one) => ({ ...one.box, y: one.box.y - CAPTION_HEIGHT, height: one.box.height + CAPTION_HEIGHT }))].filter((box) => box.x < right && box.x + box.width > panel.left - paperBox.left && box.y < bottom && box.y + box.height > top);
      if (covered.length === 0) return;
      const shift = right + PACKAGE_CLEAR - Math.min(...covered.map((box) => box.x));
      api.updateScene({ appState: { scrollX: now.scrollX + shift / now.zoom.value } as never, captureUpdate: 'NEVER' as never });
    });
  }, [api, notes]);
  useEffect(() => place(), [place, ready]);
  // The package reads where its canvas is only when the window resizes; the paper also changes size when a line above it
  // goes (a hint put away, the details opened), so it is told then too.
  useEffect(() => {
    if (!api || !holder.current) return;
    const watcher = new ResizeObserver(() => {
      api.refresh();
      latest.current.place();
    });
    watcher.observe(holder.current);
    return () => watcher.disconnect();
  }, [api]);

  const changed = useCallback(
    (raw: readonly unknown[]) => {
      if (!api || !ready) return;
      place();
      // The package hands onChange its live elements; deleted ones are read from the scene itself.
      const all = api.getSceneElementsIncludingDeleted() as unknown as Element[];
      void raw;
      const fixes: Element[] = [];
      // A picture that is not a reference of this board (the package's own paste, drop or library) goes at once.
      const kept = new Set(cleanScene(all.filter((one) => !one.isDeleted), refIds).elements.map((one) => one.id));
      for (const one of all) if (!one.isDeleted && one.type === 'image' && !kept.has(one.id)) fixes.push(newElementWith(one as never, { isDeleted: true } as never) as unknown as Element);
      // A reference picture is shown whole: a crop made in the package goes at once.
      for (const one of all) if (!one.isDeleted && one.type === 'image' && kept.has(one.id) && (one as { crop?: unknown }).crop) fixes.push(newElementWith(one as never, { crop: null } as never) as unknown as Element);
      // A reference picture or a direction's frame deleted in the package: put back, then ask (拿掉這張) or remove the
      // direction keeping its references (choice 3).
      let ask: ArtRef | null = null;
      let removeDirection: string | null = null;
      for (const [id, was] of known.current) {
        const now = all.find((one) => one.id === id);
        if (now && !now.isDeleted) continue;
        if (letGo.current.has(id)) continue;
        const refId = refIdOf(was);
        if (refId) {
          fixes.push(newElementWith((now ?? was) as never, { isDeleted: false } as never) as unknown as Element);
          for (const label of all.filter((one) => one.containerId === id && one.isDeleted)) fixes.push(newElementWith(label as never, { isDeleted: false } as never) as unknown as Element);
          ask ??= viewRef.current.refs.find((one) => one.id === refId) ?? null;
        } else if (directionIdOf(was)) {
          letGo.current.add(id);
          // What sat in the frame stays on the board, outside every frame.
          for (const child of all.filter((one) => one.frameId === id)) fixes.push(newElementWith(child as never, { isDeleted: false, frameId: null } as never) as unknown as Element);
          removeDirection ??= directionIdOf(was);
        }
      }
      // Frames: one the user drew becomes the next direction; a direction's frame keeps its name.
      for (const one of all) {
        if (one.isDeleted || one.type !== 'frame') continue;
        const direction = directionIdOf(one);
        if (!direction && !naming.current.has(one.id)) {
          naming.current.add(one.id);
          void client
            .addArtDirection(boardId)
            .then((made) => {
              const latest = (api.getSceneElementsIncludingDeleted() as unknown as Element[]).find((element) => element.id === one.id);
              if (latest) api.updateScene({ elements: (api.getSceneElementsIncludingDeleted() as unknown as Element[]).map((element) => (element.id === one.id ? newElementWith(element as never, { customData: { ludyn: 'frame', directionId: made.id }, name: t('name.art.direction', { letter: made.letter }) } as never) : element)) as never });
              onMoved([]);
            })
            .catch((error: unknown) => {
              onFailure(failureText(error));
              api.updateScene({ elements: (api.getSceneElementsIncludingDeleted() as unknown as Element[]).map((element) => (element.id === one.id ? newElementWith(element as never, { isDeleted: true } as never) : element)) as never });
            })
            .finally(() => naming.current.delete(one.id));
        } else if (direction) {
          const letter = viewRef.current.directions.find((d) => d.id === direction)?.letter;
          if (letter && one.name !== t('name.art.direction', { letter })) fixes.push(newElementWith(one as never, { name: t('name.art.direction', { letter }) } as never) as unknown as Element);
        }
      }
      if (fixes.length > 0) {
        const byId = new Map(fixes.map((one) => [one.id, one]));
        api.updateScene({ elements: [...all.map((one) => byId.get(one.id) ?? one), ...fixes.filter((one) => !all.some((element) => element.id === one.id))] as never, captureUpdate: 'NEVER' as never });
      }
      const after = (fixes.length > 0 ? (api.getSceneElementsIncludingDeleted() as unknown as Element[]) : all).filter((one) => !one.isDeleted);
      known.current = new Map(after.filter((one) => refIdOf(one) || directionIdOf(one)).map((one) => [one.id, one]));
      if (ask) onAskRemove(ask);
      if (removeDirection) onRemoveDirection(removeDirection);
      const hash = hashElementsVersion(api.getSceneElementsIncludingDeleted());
      if (hash !== savedHash.current && hash !== seenHash.current) {
        seenHash.current = hash;
        later();
      }
    },
    [api, ready, place, refIds, client, boardId, later, onAskRemove, onRemoveDirection, onMoved, onFailure],
  );
  const latest = useRef({ changed, place });
  latest.current = { changed, place };
  const onChange = useCallback((elements: readonly unknown[], appState: { selectedElementIds?: Record<string, boolean>; isResizing?: boolean; isRotating?: boolean; editingTextElement?: unknown; croppingElementId?: string | null }) => {
    latest.current.changed(elements);
    // The same test the package's hint makes for "crop" (one picture selected, not resizing, rotating or editing text).
    const selected = Object.keys(appState?.selectedElementIds ?? {}).filter((id) => appState.selectedElementIds![id]);
    const one = selected.length === 1 ? (elements as Array<{ id: string; type: string; isDeleted?: boolean }>).find((element) => element.id === selected[0] && !element.isDeleted) : undefined;
    const showsCrop = one?.type === 'image' && !appState.isResizing && !appState.isRotating && !appState.editingTextElement;
    setCropHint((before) => (before === showsCrop ? before : showsCrop));
  }, []);
  const onScroll = useCallback(() => latest.current.place(), []);
  // Every paste is LUDYN's (ArtBoard takes it before the package); the package's onPaste is boardRefusesPaste (always false).

  // ---- LUDYN's own acts on the board ------------------------------------------------------------------------------------
  const middle = (target: Api) => {
    const box = viewBox(target);
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const addSticky = (text = '', by?: { name: string; noteId: string }, at?: { x: number; y: number }) => {
    if (!api) return;
    const centre = at ?? { x: middle(api).x - STICKY.width / 2, y: middle(api).y - STICKY.height / 2 };
    const placeholder = t('say.art.stickyPlaceholder');
    const [box, ...label] = convertToExcalidrawElements(
      [{ type: 'rectangle', id: randomId(), x: centre.x, y: centre.y, width: STICKY.width, height: STICKY.height, backgroundColor: STICKY.background, fillStyle: 'solid', roundness: null, customData: { ludyn: 'sticky', ...(by ? { by: by.name, noteId: by.noteId } : { placeholder }) }, label: { text: text || placeholder } }] as never,
      { regenerateIds: false },
    );
    // Only the box carries what it is; the package copies customData to the label, which is just its writing.
    const writing = label.map((one) => ({ ...one, customData: undefined }));
    api.updateScene({ elements: [...api.getSceneElementsIncludingDeleted(), box!, ...writing] as never, appState: { selectedElementIds: { [box!.id]: true } } as never });
    // The keyboard goes to the board (Enter writes on the note), not back to the button.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    holder.current?.querySelector<HTMLElement>('.excalidraw')?.focus();
  };
  // Writing on a new sticky note starts with its hint selected, so typing replaces it.
  useEffect(() => {
    const paper = holder.current;
    if (!paper) return;
    const onFocus = (event: FocusEvent) => {
      const target = event.target;
      const hint = t('say.art.stickyPlaceholder');
      if (!(target instanceof HTMLTextAreaElement) || target.value !== hint) return;
      // Now, and once more after the package places the caret itself; but never after a key already changed the words
      // (selecting then would let the next key replace the first one typed).
      target.select();
      requestAnimationFrame(() => {
        if (target.value === hint) target.select();
      });
    };
    paper.addEventListener('focusin', onFocus);
    return () => paper.removeEventListener('focusin', onFocus);
  }, [scene]);

  const stickyNow = useRef(() => addSticky());
  stickyNow.current = () => addSticky();
  useEffect(() => onReady?.(ready), [ready, onReady]);
  useImperativeHandle(
    handle,
    () => ({
      pasteElements(raw) {
        if (!api) return 0;
        // Counted and measured now, not only when the board is saved; too much and none of it comes in.
        const now = (api.getSceneElements() as unknown as Element[]).length;
        if (raw.length + now > BOARD_ELEMENTS_MAX) return 'too_big';
        // No pictures (a reference is on the board once; any other picture has no source) and no picture data; new ids,
        // the links between the pasted elements kept; in the middle of the view.
        const list = (raw as Element[]).filter((one) => typeof one === 'object' && one !== null && one.type !== 'image' && !refIdOf(one) && one.isDeleted !== true);
        const clean = cleanScene(list, new Set()).elements as Element[];
        if (clean.length === 0) return 0;
        const ids = new Map(clean.map((one) => [one.id, randomId()]));
        const groups = new Map<string, string>();
        const left = Math.min(...clean.map((one) => one.x));
        const top = Math.min(...clean.map((one) => one.y));
        const right = Math.max(...clean.map((one) => one.x + one.width));
        const bottom = Math.max(...clean.map((one) => one.y + one.height));
        const centre = middle(api);
        const dx = centre.x - (left + right) / 2;
        const dy = centre.y - (top + bottom) / 2;
        const swap = (id: unknown) => (typeof id === 'string' ? (ids.get(id) ?? null) : null);
        const made = clean.map((one) => {
          const copy: Record<string, unknown> = { ...one, id: ids.get(one.id), x: one.x + dx, y: one.y + dy, frameId: null, seed: Math.floor(Math.random() * 2 ** 31), version: 1, versionNonce: Math.floor(Math.random() * 2 ** 31) };
          if (Array.isArray(one['groupIds'])) copy['groupIds'] = (one['groupIds'] as string[]).map((group) => (groups.get(group) ?? groups.set(group, randomId()).get(group))!);
          if (typeof one.containerId === 'string') copy['containerId'] = swap(one.containerId);
          if (Array.isArray(one['boundElements'])) copy['boundElements'] = (one['boundElements'] as Array<{ id: string; type: string }>).filter((bound) => ids.has(bound.id)).map((bound) => ({ ...bound, id: ids.get(bound.id) }));
          for (const end of ['startBinding', 'endBinding'] as const) {
            const binding = one[end];
            if (binding && typeof binding === 'object') copy[end] = ids.has(String(binding.elementId)) ? { ...binding, elementId: ids.get(String(binding.elementId)) } : null;
          }
          // Nothing pasted says what LUDYN's own elements say (a member's note, a reference, a direction).
          copy['customData'] = undefined;
          return copy;
        });
        const total = new TextEncoder().encode(JSON.stringify([...(api.getSceneElements() as unknown as Element[]), ...made])).length;
        if (now + made.length > BOARD_ELEMENTS_MAX || total > BOARD_SCENE_MAX_BYTES) return 'too_big';
        api.updateScene({ elements: [...api.getSceneElementsIncludingDeleted(), ...made] as never, appState: { selectedElementIds: Object.fromEntries(made.map((one) => [one['id'], true])) } as never });
        return made.length;
      },
      pasteText(text) {
        if (!api) return;
        const centre = middle(api);
        const [made] = convertToExcalidrawElements([{ type: 'text', x: centre.x, y: centre.y, text: text.slice(0, 5000) }] as never);
        api.updateScene({ elements: [...api.getSceneElementsIncludingDeleted(), made!] as never, appState: { selectedElementIds: { [made!.id]: true } } as never });
      },
      flush,
      addSticky: () => stickyNow.current(),
      fit: () => (api ? fitBoard(api, holder) : Promise.resolve()),
      packageWantsEsc: () => {
        if (!api) return false;
        const state = api.getAppState() as unknown as {
          editingTextElement: unknown; newElement: unknown; multiElement: unknown; selectionElement: unknown; resizingElement: unknown;
          editingLinearElement: unknown; editingFrame: unknown; croppingElementId?: unknown; openMenu: unknown; openPopup: unknown;
          openDialog: unknown; openSidebar: unknown; activeTool: { type: string };
        };
        if (state.editingTextElement || state.newElement || state.multiElement || state.selectionElement || state.resizingElement) return true;
        if (state.editingLinearElement || state.editingFrame || state.croppingElementId) return true;
        if (state.openMenu || state.openPopup || state.openDialog || state.openSidebar) return true;
        if (state.activeTool.type !== 'selection') return true;
        return Boolean(holder.current?.querySelector('.context-menu, .dropdown-menu, .popover'));
      },
    }),
    [api, flush],
  );

  const takeNote = async (note: BoardNote) => {
    if (!api) return;
    const elements = api.getSceneElements() as unknown as Element[];
    const anchor = elements.find((one) => one.id === note.anchor);
    // Beside what it points at, touching nothing else (labels and frames aside); in the middle of the view when it is gone.
    const taken = elements.filter((one) => one.type !== 'frame' && typeof one.containerId !== 'string');
    const spot = anchor ? besideFree(anchor, STICKY, taken) : undefined;
    addSticky(note.text, { name: note.memberName, noteId: note.id }, spot);
    await flush();
    try {
      await client.settleArtBoardNote(note.id, boardId, 'taken');
      setNotes((now) => now.filter((one) => one.id !== note.id));
      say(t('say.art.noteTaken'));
    } catch (error) {
      onFailure(failureText(error));
    }
  };
  const refuseNote = async (note: BoardNote) => {
    try {
      await client.settleArtBoardNote(note.id, boardId, 'refused');
      setNotes((now) => now.filter((one) => one.id !== note.id));
      say(t('say.art.noteRefused'));
    } catch (error) {
      onFailure(failureText(error));
    }
  };
  // Members' notes come in while the board is open.
  const reloadNotes = useCallback(() => void client.artBoardScene(boardId).then((found) => setNotes(found.notes)).catch(() => undefined), [client, boardId]);
  useEffect(() => watch?.(reloadNotes), [watch, reloadNotes]);

  // Double-clicking a reference opens it (the package would start cropping the picture).
  const onDoubleClick = (event: React.MouseEvent) => {
    if (overlay.selected?.kind === 'ref') {
      event.stopPropagation();
      event.preventDefault();
      onOpen(overlay.selected.refId);
    }
  };

  // Enter on a selected reference picture would crop it too: it opens the reference instead.
  const onEnter = (event: React.KeyboardEvent) => {
    if (event.key !== 'Enter' || overlay.selected?.kind !== 'ref') return;
    if (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement || event.target instanceof HTMLButtonElement) return;
    event.stopPropagation();
    event.preventDefault();
    onOpen(overlay.selected.refId);
  };

  const initialData = useMemo(
    () => (scene ? { elements: scene.elements as never, appState: { ...scene.appState, collaborators: new Map() } as never, files: {} as never } : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scene?.boardId],
  );
  const refsById = new Map(view.refs.map((one) => [one.id, one]));
  // A bar stays on the paper, clear of the package's tools (top), side buttons (right) and footer (bottom), even when
  // its picture or frame runs off an edge; and it covers nothing else drawn: under the picture, over it, right of it,
  // left of it, whichever is free first.
  const paperWidth = holder.current?.clientWidth ?? 9999;
  const paperHeight = holder.current?.clientHeight ?? 9999;
  // In the compact layout, clear of the footer and side buttons by what they measure.
  const parts = compactParts(holder.current);
  const barRoom: Box = { x: 8, y: 56, width: Math.max(0, paperWidth - 8 - Math.max(56, parts.side + PACKAGE_CLEAR)), height: Math.max(0, paperHeight - 56 - Math.max(70, parts.footer + PACKAGE_CLEAR)) };
  const refBarAt = (box: Box) => barSpot([{ x: box.x, y: box.y + box.height + 22 }, { x: box.x, y: box.y - barSize.height - 8 }, { x: box.x + box.width + 8, y: box.y }, { x: box.x - barSize.width - 8, y: box.y }], barSize, overlay.others, barRoom, { ...box, height: box.height + 20 });
  // For the smokes: whether the bar is clear of everything else drawn.
  const clearOf = (spot: { x: number; y: number }) => !overlay.others.some((other) => touches({ ...spot, ...barSize }, other));
  const frameBarAt = (box: Box) => barSpot([{ x: box.x, y: box.y - 44 }, { x: box.x, y: box.y + box.height + 8 }, { x: box.x + 8, y: box.y + 8 }], barSize, overlay.others, barRoom, { x: box.x, y: box.y - 20, width: box.width, height: 20 });
  const orphans = notes.filter((note) => overlay.anchors[note.id] === null);

  return (
    <div className="artboard" data-art-whiteboard="" data-testid="art-whiteboard" data-ready={ready || undefined} data-revision={revision.current}>
      <div className="artboard__paper" ref={holder} onDoubleClickCapture={onDoubleClick} onKeyDownCapture={onEnter} data-testid="art-board-paper" data-crop-hint={cropHint || undefined}>
      {intro && (
        <div className="artboard__intro" role="status" data-testid="art-board-intro">
          <span>{t('say.art.boardIntro')}</span>
          <button type="button" className="button" data-testid="art-board-intro-close" onClick={() => (setIntro(false), void client.setArtBoardView(boardId, { boardIntroSeen: true }))}>
            {t('do.dismiss')}
          </button>
        </div>
      )}
        {initialData && (
          <Excalidraw
            initialData={initialData}
            excalidrawAPI={setApi}
            onChange={onChange as never}
            onScrollChange={onScroll}
            onPaste={boardRefusesPaste}
            langCode={locale === 'en' ? 'en' : 'zh-TW'}
            aiEnabled={false}
            isCollaborating={false}
            validateEmbeddable={false}
            UIOptions={BOARD_UI_OPTIONS}
          />
        )}
        <div className="artboard__over">
          {overlay.items.map(({ refId, box }) => {
            const ref = refsById.get(refId);
            if (!ref) return null;
            return (
              <span key={refId} className="artboard__item" style={{ left: box.x, top: box.y, width: box.width, height: box.height }} data-testid="art-board-item" data-ref={refId} data-fresh={fresh.has(refId) || undefined}>
                <span className={ref.sourceUnknown ? 'artboard__src artboard__src--ask' : 'artboard__src'} data-testid="art-board-source">
                  {ref.sourceUnknown ? t('name.art.clipUnknown') : ref.origin === 'computer' ? t('name.art.fromComputer') : ref.site}
                </span>
                {ref.marks.length > 0 && (
                  <span className="artboard__marks" data-testid="art-board-marks">
                    {ref.marks.length}
                  </span>
                )}
              </span>
            );
          })}
          {overlay.frames.map(({ directionId, box }) => (
            <span key={directionId} className="artboard__frame" style={{ left: box.x, top: box.y, width: box.width, height: box.height }} data-testid="art-board-frame" data-direction={directionId} data-chosen={view.board.chosen === directionId || undefined} />
          ))}
          {overlay.selected?.kind === 'ref' && refsById.get(overlay.selected.refId) && (
            <span className="artboard__sel" ref={measureBar} style={(({ x, y }) => ({ left: x, top: y }))(refBarAt(overlay.selected.box))} data-clear={clearOf(refBarAt(overlay.selected.box))} data-testid="art-board-ref-bar">
              <button type="button" className="button" data-testid="art-board-open" onClick={() => onOpen((overlay.selected as { refId: string }).refId)}>
                {t('do.art.open')}
              </button>
              <button type="button" className="button" data-testid="art-board-remove" onClick={() => onAskRemove(refsById.get((overlay.selected as { refId: string }).refId)!)}>
                {t('do.art.remove')}
              </button>
            </span>
          )}
          {overlay.selected?.kind === 'frame' && (() => {
            const directionId = (overlay.selected as { directionId: string }).directionId;
            const letter = view.directions.find((one) => one.id === directionId)?.letter ?? '';
            return (
              <span className="artboard__sel artboard__sel--up" ref={measureBar} style={(({ x, y }) => ({ left: x, top: y }))(frameBarAt(overlay.selected.box))} data-clear={clearOf(frameBarAt(overlay.selected.box))} data-testid="art-board-frame-bar">
                {!view.board.chosen && (
                  <button type="button" className="button" data-testid="art-board-pick" onClick={() => onPick(directionId)}>
                    {t('do.art.pickDirection')}
                  </button>
                )}
                <button type="button" className="button" data-testid="art-board-remove-direction" onClick={() => onRemoveDirection(directionId)}>
                  {t('do.art.removeDirection', { letter })}
                </button>
              </span>
            );
          })()}
          {notes.map((note) => {
            const box = overlay.anchors[note.id];
            if (!box) return null;
            return <BoardNoteCard key={note.id} note={note} style={{ left: box.x + box.width + 8, top: box.y }} onTake={() => void takeNote(note)} onRefuse={() => void refuseNote(note)} />;
          })}
          {orphans.length > 0 && (
            <aside className="artboard__orphans" data-testid="art-board-orphans">
              <h3>{t('name.napkin.orphans')}</h3>
              {orphans.map((note) => (
                <BoardNoteCard key={note.id} note={note} onTake={() => void takeNote(note)} onRefuse={() => void refuseNote(note)} />
              ))}
            </aside>
          )}
        </div>
      </div>
    </div>
  );
});

/** A member's suggestion (dashed, pale yellow, above the board, not part of it): 不收 or 收下. */
function BoardNoteCard({ note, style, onTake, onRefuse }: { note: BoardNote; style?: React.CSSProperties; onTake(): void; onRefuse(): void }) {
  return (
    <div className="artboard__note" style={style} data-testid="art-board-note" data-note={note.id}>
      <b>{t('name.napkin.noteBy', { name: note.memberName })}</b>
      <p>{note.text}</p>
      <span className="artrow">
        <button type="button" className="button" data-testid="art-board-note-refuse" onClick={onRefuse}>
          {t('do.art.dontTake')}
        </button>
        <button type="button" className="button" data-testid="art-board-note-take" onClick={onTake}>
          {t('do.desk.accept')}
        </button>
      </span>
    </div>
  );
}

export { touches, fillFrame };
