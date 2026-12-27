import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { BRUSH_POINTS_MAX, MARK_NOTE_MAX, MARKS_MAX, share, type MarkPoint } from '../shared/art-marks.ts';
import { FEEDBACK_MAX_BYTES, FROM_MAX, packSent, type SentMark } from '../shared/fix-note-sent.ts';
import { FIX_WORDS_MAX, goesByItself, withoutCovered, type CoveredPart, type FixFacts, type FixMark, type FixNote, type FixSendingSetup, type FixStopped, type ScreenPart } from '../shared/fix-notes.ts';
import type { ApiClient } from './api.ts';
import { MarkShapes, useFitted } from './art/MarkView.tsx';
import { failureText, recentFailures } from './failure.tsx';
import { getLocale, ownWording, t, type MessageKey } from './i18n.ts';
import { useCoversPlay } from './play-cover.ts';
import { railPages, type RailPage } from './Rail.tsx';
import { formatDateTime } from './ui.tsx';
import './art/art.css';
import './fix-notes.css';

// The marking screen of a fix note 回報: the picture of LUDYN's window, the marks of 在圖上標記 on it, each with a line.
// Everything underneath stays as it was: focus, typing, open menus.

type Tool = 'box' | 'arrow' | 'brush' | 'cover';
const TOOLS: Array<{ tool: Tool; glyph: string; key: MessageKey }> = [
  { tool: 'box', glyph: '▭', key: 'name.art.tool.box' },
  { tool: 'arrow', glyph: '↗', key: 'name.art.tool.arrow' },
  { tool: 'brush', glyph: '〰', key: 'name.art.tool.brush' },
  { tool: 'cover', glyph: '▓', key: 'name.fixNote.cover' },
];
/** Smaller than this on screen is a slip of the hand, not a mark. */
const SLIP_PX = 8;

// ---- the keys: while the marking screen is open they are taken before any other part of LUDYN sees them ---------------
/** `view`: the marking screen, while it is open. `take`: the key that takes a picture; true when it was that key. */
export const fixKeys: { view: ((event: KeyboardEvent) => void) | null; take: ((event: KeyboardEvent) => boolean) | null } = { view: null, take: null };
window.addEventListener(
  'keydown',
  (event) => {
    if (fixKeys.view) {
      event.stopImmediatePropagation();
      fixKeys.view(event);
    } else if (fixKeys.take?.(event)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  },
  true,
);
for (const name of ['keyup', 'keypress', 'paste']) window.addEventListener(name, (event) => void (fixKeys.view && event.stopImmediatePropagation()), true);

const KEPT_IN = ['mousedown', 'mouseup', 'click', 'dblclick', 'pointerdown', 'pointerup', 'contextmenu', 'wheel', 'focusin', 'focusout', 'dragover', 'drop'];
/** One layer over everything. What happens in it goes no further, so a menu open underneath does not close. */
export function TopLayer({ children }: { children: ReactNode }) {
  const [place] = useState(() => {
    const wall = document.createElement('div');
    wall.className = 'fixnote-layer';
    for (const name of KEPT_IN) wall.addEventListener(name, (event) => event.stopPropagation());
    const inner = document.createElement('div');
    wall.append(inner);
    return { wall, inner };
  });
  useLayoutEffect(() => {
    document.body.append(place.wall);
    return () => place.wall.remove();
  }, [place]);
  // React hands events on to where the layer was asked for; they stop here too.
  const stop = (event: { stopPropagation(): void }) => event.stopPropagation();
  return createPortal(
    <div onMouseDown={stop} onClick={stop} onPointerDown={stop} onFocus={stop} onBlur={stop}>
      {children}
    </div>,
    place.inner,
  );
}

// ---- what is known without asking -------------------------------------------------------------------------------------
/** What a tab, a page or a dialog is called, only when that is LUDYN's own wording: never a member, a file or a project. */
const wordsOf = (element: Element): string => {
  const texts = [element.getAttribute('aria-label'), element.querySelector('h1, h2, h3')?.textContent, element.textContent];
  const walk = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  while (texts.length < 12 && walk.nextNode()) texts.push(walk.currentNode.textContent);
  for (const text of texts) {
    const own = text && ownWording(text.trim());
    if (own) return own;
  }
  return '';
};
/** Only the code: the words on a part may be a project, a path or someone's sentence. */
const partOf = (element: Element): ScreenPart | null => {
  const named = element.getAttribute('data-testid') ?? '', css = element.classList[0];
  // Some carry the id of a role or a member: that is not a code of the source.
  const id = /_[0-9a-z]{20}/.test(named) ? '' : named;
  if (!id && !css) return null;
  const box = element.getBoundingClientRect();
  return { code: id ? `data-testid=${id}` : `.${css}`, x: share(box.left / window.innerWidth), y: share(box.top / window.innerHeight), w: share(box.width / window.innerWidth), h: share(box.height / window.innerHeight) };
};
const under = (box: CoveredPart): Element | null => document.elementsFromPoint((box.x + box.w / 2) * window.innerWidth, (box.y + box.h / 2) * window.innerHeight).find((one) => !one.closest('.fixnote-layer')) ?? null;
/** The three layers of LUDYN's own screen at the middle of a mark, the smallest that fills the mark first. */
function partsUnder(box: CoveredPart): ScreenPart[] {
  let element = under(box);
  const area = box.w * window.innerWidth * box.h * window.innerHeight;
  const sizeOf = (one: Element) => one.getBoundingClientRect().width * one.getBoundingClientRect().height;
  while (element?.parentElement && sizeOf(element) < area / 2) element = element.parentElement;
  const parts: ScreenPart[] = [];
  for (; element && element !== document.body && element.id !== 'root' && parts.length < 3; element = element.parentElement) {
    const one = partOf(element);
    if (one && !parts.some((other) => other.code === one.code)) parts.push(one);
  }
  return parts;
}
const pageName = (page: RailPage | 'projects'): string => {
  if (page === 'projects') return t('name.project.list');
  const item = railPages(true).find((one) => one.page === page);
  return item ? t(item.label) : page;
};
export function factsNow(page: RailPage | 'projects', build: { version: string; commit: string }): FixFacts {
  const own = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].filter((one) => one.offsetWidth > 0).map(wordsOf);
  const steps = [
    pageName(page),
    ...own(page === 'crew' ? '.crewhead__switch [aria-pressed="true"]' : '.shell__main :is([role="tab"][aria-selected="true"], [aria-current="true"], [aria-current="page"])'),
    ...(document.querySelector('[data-testid="shelf-add"]') ? [t('do.shelf.add')] : []),
    ...own('.sidepanel'),
    ...own('[role="dialog"], [role="menu"]'),
  ];
  return {
    ...build,
    language: getLocale(),
    window: { width: window.innerWidth, height: window.innerHeight },
    scale: window.devicePixelRatio,
    place: steps.filter((one, index) => one && steps.indexOf(one) === index).join(' › '),
    errors: recentFailures(60_000),
  };
}

/** Why a note did not get to the developer, and what happens next. */
export const stoppedText = (stopped: FixStopped): string => t(`fail.${stopped.code}` as MessageKey, { time: stopped.until ? formatDateTime(stopped.until) : '', size: stopped.size ?? 0, most: stopped.most ?? 0 });

// ---- painting: what is kept has the covered parts painted over, with no untouched copy ------------------------------
const load = async (source: string) => {
  const image = new Image();
  image.src = source;
  await image.decode();
  return image;
};
const pngOf = async (canvas: HTMLCanvasElement): Promise<Uint8Array> => {
  const made = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'));
  if (!made) throw new Error('The picture could not be made.');
  return new Uint8Array(await made.arrayBuffer());
};
async function paint(source: string, covers: CoveredPart[], marks: SVGSVGElement | null): Promise<{ clean: Uint8Array; marked: Uint8Array; canvas: HTMLCanvasElement }> {
  const image = await load(source);
  const canvas = document.createElement('canvas');
  const [w, h] = [image.naturalWidth, image.naturalHeight];
  canvas.width = w;
  canvas.height = h;
  const pen = canvas.getContext('2d')!;
  const tokens = getComputedStyle(document.documentElement);
  const colour = (name: string) => tokens.getPropertyValue(name).trim();
  pen.drawImage(image, 0, 0);
  pen.fillStyle = colour('--ink');
  for (const one of covers) pen.fillRect(Math.floor(one.x * w), Math.floor(one.y * h), Math.ceil(one.w * w) + 1, Math.ceil(one.h * h) + 1);
  const clean = await pngOf(canvas);
  if (marks?.childElementCount) {
    const text = new XMLSerializer().serializeToString(marks).replace(/var\((--[\w-]+)\)/g, (_all, name: string) => colour(name));
    pen.drawImage(await load(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`), 0, 0, w, h);
  }
  return { clean, marked: await pngOf(canvas), canvas };
}
/** The longest side a picture that is too large to send is made smaller to, the first that fits; never smaller than the last. */
const SMALLER = [2400, 1600];
/** The smaller copy that is sent; nothing when the picture itself fits, or can only be made too small to read. */
async function smallerFor(room: number, marked: Uint8Array, canvas: HTMLCanvasElement): Promise<Uint8Array> {
  let made = new Uint8Array();
  if (marked.length <= room) return made;
  const longest = Math.max(canvas.width, canvas.height);
  for (const side of SMALLER.filter((one) => one < longest)) {
    const small = document.createElement('canvas');
    small.width = Math.round((canvas.width * side) / longest);
    small.height = Math.round((canvas.height * side) / longest);
    const pen = small.getContext('2d')!;
    pen.imageSmoothingQuality = 'high';
    pen.drawImage(canvas, 0, 0, small.width, small.height);
    made = new Uint8Array(await pngOf(small));
    if (made.length <= room) break;
  }
  return made;
}

// ---- the marking screen -----------------------------------------------------------------------------------------------
interface Sheet {
  marks: FixMark[];
  covers: CoveredPart[];
}
interface Draft {
  tool: Tool;
  points: MarkPoint[];
}
const boxOf = (points: MarkPoint[]): CoveredPart => {
  const xs = points.map((one) => one[0]), ys = points.map((one) => one[1]);
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return { x, y, w: share(Math.max(...xs) - x), h: share(Math.max(...ys) - y) };
};
const placeOf = (mark: FixMark): CoveredPart => (mark.points ? boxOf(mark.points) : { x: mark.x ?? 0, y: mark.y ?? 0, w: mark.w ?? 0, h: mark.h ?? 0 });

interface ViewProps {
  client: ApiClient;
  /** Null while it is being made. */
  picture: string | null;
  facts: FixFacts;
  /** One already kept, opened again. */
  note?: FixNote | null;
  onKept(note: FixNote): void;
  onDeleted?(n: number): void;
  onClose(): void;
}
/** As it was when last asked, so that the buttons stand there from the first moment. */
let lastSetup: FixSendingSetup | null = null;
export function FixNoteView({ client, picture, facts, note = null, onKept, onDeleted, onClose }: ViewProps) {
  useCoversPlay();
  const [sheet, setSheet] = useState<Sheet>({ marks: note?.marks ?? [], covers: [] });
  const [past, setPast] = useState<Sheet[]>([]);
  const [future, setFuture] = useState<Sheet[]>([]);
  const [next, setNext] = useState(note?.markNext ?? 1);
  const [tool, setTool] = useState<Tool>('box');
  const [selected, setSelected] = useState<number | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [cursor, setCursor] = useState<MarkPoint | null>(null);
  const [words, setWords] = useState(note?.words ?? '');
  const [wordsOpen, setWordsOpen] = useState(words !== '');
  const [asking, setAsking] = useState<'leave' | 'delete' | null>(null);
  const [showFacts, setShowFacts] = useState(false);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState<'send' | 'keep' | null>(null);
  const [setup, setSetup] = useState(lastSetup);
  const [from, setFrom] = useState(note?.from || (lastSetup?.from ?? ''));
  /** The once-only explanation before the first one goes out. */
  const [telling, setTelling] = useState(false);
  /** Kept on this computer already, though it did not get to the developer: the same note is sent again, never a second one. */
  const [saved, setSaved] = useState<{ n: number; sheet: Sheet; words: string; from: string } | null>(null);
  const sends = setup?.service === true;
  const [slow, setSlow] = useState(false);
  const [box, setBox] = useState<HTMLElement | null>(null);
  const { rect } = useFitted(box, picture ?? undefined);
  const view = useRef<HTMLElement>(null);
  const layer = useRef<SVGSVGElement>(null);
  const print = useRef<SVGSVGElement>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLDivElement>(null);
  // The keyboard comes here and goes back to exactly where it was, the caret included.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const text = before instanceof HTMLTextAreaElement || (before instanceof HTMLInputElement && /^(text|search|url|tel|password)$/.test(before.type)) ? before : null;
    const caret = text && ([text.selectionStart, text.selectionEnd] as const);
    view.current?.focus();
    return () => {
      fixKeys.view = null;
      if (!before?.isConnected || before === document.body) return;
      before.focus({ preventScroll: true });
      if (text && caret) text.setSelectionRange(caret[0], caret[1]);
    };
  }, []);
  useEffect(() => {
    if (picture) return setSlow(false);
    const timer = setTimeout(() => setSlow(true), 700);
    return () => clearTimeout(timer);
  }, [picture]);
  useEffect(() => {
    if (selected !== null) bubble.current?.querySelector('textarea')?.focus({ preventScroll: true });
  }, [selected]);

  useEffect(() => {
    void client.fixNoteSetup().then(
      (one) => {
        lastSetup = one;
        setSetup(one);
        if (!note?.from) setFrom((was) => was || one.from);
      },
      () => undefined,
    );
  }, [client, note]);
  useEffect(() => {
    if (telling) first.current?.querySelector<HTMLElement>('[data-first]')?.focus();
  }, [telling]);

  const noteOf = (n: number) => note?.marks.find((one) => one.n === n)?.note;
  const changed = saved ? sheet !== saved.sheet || words !== saved.words || from !== saved.from : sheet.marks.length !== (note?.marks.length ?? 0) || sheet.covers.length > 0 || words !== (note?.words ?? '') || sheet.marks.some((mark) => mark.note !== noteOf(mark.n));
  const hasWords = words.trim() !== '' || sheet.marks.some((mark) => mark.note.trim() !== '');
  const change = (to: Sheet) => {
    setPast([...past, sheet]);
    setFuture([]);
    setSheet(to);
    setProblem('');
  };
  /** Notes keep their latest words across undo and redo, as on an art reference. */
  const withNotes = (to: Sheet): Sheet => ({ ...to, marks: to.marks.map((mark) => ({ ...mark, note: sheet.marks.find((one) => one.n === mark.n)?.note ?? mark.note })) });
  const undo = () => {
    const before = past.at(-1);
    if (!before) return;
    setPast(past.slice(0, -1));
    setFuture([sheet, ...future]);
    setSheet(withNotes(before));
    setSelected(null);
  };
  const redo = () => {
    const after = future[0];
    if (!after) return;
    setFuture(future.slice(1));
    setPast([...past, sheet]);
    setSheet(withNotes(after));
    setSelected(null);
  };
  const remove = (n: number) => {
    change({ ...sheet, marks: sheet.marks.filter((mark) => mark.n !== n) });
    setSelected(null);
    view.current?.focus();
  };
  const setNote = (n: number, text: string) => {
    setProblem('');
    setSheet({ ...sheet, marks: sheet.marks.map((mark) => (mark.n === n ? { ...mark, note: text.slice(0, MARK_NOTE_MAX) } : mark)) });
  };
  const untell = () => {
    setTelling(false);
    view.current?.focus();
  };
  const leave = () => (changed ? setAsking('leave') : onClose());

  const shaped = (one: Draft): FixMark => {
    const base = { n: next, colour: 'red' as const, note: '', parts: [] };
    if (one.tool === 'arrow') return { ...base, kind: 'arrow', points: [one.points[0]!, one.points.at(-1)!] };
    if (one.tool === 'brush') return { ...base, kind: 'brush', points: one.points };
    return { ...base, kind: 'box', ...boxOf(one.points) };
  };
  const finish = (one: Draft) => {
    setDraft(null);
    if (!rect) return;
    const size = boxOf(one.points);
    const [w, h] = [size.w * rect.width, size.h * rect.height];
    const slip = one.tool === 'box' || one.tool === 'cover' ? w < SLIP_PX || h < SLIP_PX : Math.hypot(w, h) < SLIP_PX;
    if (slip) return;
    if (one.tool === 'cover') return change({ ...sheet, covers: [...sheet.covers, size] });
    const mark = shaped(one);
    // An arrow says what its point is on; the rest, what they go round. Only the page as it is now can be asked.
    const tip = one.points.at(-1)!;
    mark.parts = note ? [] : partsUnder(one.tool === 'arrow' ? { x: tip[0], y: tip[1], w: 0, h: 0 } : placeOf(mark));
    change({ ...sheet, marks: [...sheet.marks, mark] });
    setNext(next + 1);
    setSelected(mark.n);
  };
  const full = sheet.marks.length >= MARKS_MAX;

  /** 送出, or 只存在這台電腦. Either way it is kept here first. */
  const keep = async (send: boolean, told = setup?.told ?? false) => {
    if (!picture || busy) return;
    if (!hasWords) return setProblem(t('say.fixNote.needsWords'));
    if (send && !told) return setTelling(true);
    setTelling(false);
    setBusy(send ? 'send' : 'keep');
    setProblem('');
    try {
      const { clean, marked, canvas } = await paint(picture, sheet.covers, print.current);
      const covers = [...(note?.covers ?? []), ...sheet.covers];
      const written = { words: words.trim(), marks: withoutCovered(sheet.marks, covers), markNext: next, covers, facts, from: from.trim(), send };
      const beside = packSent({ ...written, at: note?.at ?? new Date().toISOString() }, new Uint8Array()).length;
      const goes = send ? await smallerFor(FEEDBACK_MAX_BYTES - beside, marked, canvas) : new Uint8Array();
      const kept = await client.keepFixNote(saved?.n ?? note?.n ?? null, written, clean, marked, goes);
      if (!send || !kept.stopped || goesByItself(kept.stopped)) return onKept(kept);
      // It will not go by itself: say why while the buttons are still here. It is in the list already.
      setSaved({ n: kept.n, sheet, words, from });
      setProblem(stoppedText(kept.stopped));
      setBusy(null);
    } catch (error) {
      // Nothing is lost: the marks and the words stay here, and either button can be pressed again.
      setProblem(failureText(error));
      setBusy(null);
    }
  };

  const onKey = (event: KeyboardEvent) => {
    const at = event.target as Element;
    const stop = () => event.preventDefault();
    if (event.isComposing) return;
    if (event.key === 'Tab') {
      const all = [...(first.current ?? view.current!).querySelectorAll<HTMLElement>('button:not(:disabled), summary, textarea, input, [tabindex="0"]')].filter((one) => one.getClientRects().length > 0);
      const here = all.indexOf(at as HTMLElement);
      stop();
      return all[(here + (event.shiftKey ? -1 : 1) + all.length) % all.length]?.focus();
    }
    if (event.key === 'Escape') {
      stop();
      if (asking) return setAsking(null);
      if (telling) return untell();
      if (showFacts) return setShowFacts(false);
      if (draft) return setDraft(null);
      if (selected !== null) {
        setSelected(null);
        return view.current?.focus();
      }
      return leave();
    }
    if (asking || telling) return;
    if (event.key === 'Enter' && event.ctrlKey) {
      stop();
      return void keep(sends);
    }
    if (at instanceof HTMLTextAreaElement || at instanceof HTMLInputElement) return;
    const key = event.key.toLowerCase();
    if (event.ctrlKey && key === 'z' && !event.shiftKey) return (stop(), undo());
    if (event.ctrlKey && (key === 'y' || (key === 'z' && event.shiftKey))) return (stop(), redo());
    if (event.key === 'Delete' && selected !== null) return (stop(), remove(selected));
    if (at !== layer.current) return;
    // Drawing without a mouse: the arrows move a cross, Enter sets the first corner and then the last.
    const step = event.shiftKey ? 0.004 : 0.02;
    const move = ({ ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] } as Record<string, [number, number]>)[event.key];
    const from = cursor ?? [0.5, 0.5];
    if (move) {
      stop();
      const to: MarkPoint = [share(from[0] + move[0]), share(from[1] + move[1])];
      setCursor(to);
      if (draft) setDraft({ ...draft, points: draft.tool === 'brush' ? [...draft.points, to] : [draft.points[0]!, to] });
    } else if (event.key === 'Enter' || event.key === ' ') {
      stop();
      setCursor(from);
      if (draft) finish(draft);
      else if (tool === 'cover' || !full) setDraft({ tool, points: [from] });
    }
  };
  useLayoutEffect(() => {
    fixKeys.view = onKey;
  });

  const at = (event: ReactPointerEvent): MarkPoint => {
    const bounds = layer.current!.getBoundingClientRect();
    return [share((event.clientX - bounds.left) / bounds.width), share((event.clientY - bounds.top) / bounds.height)];
  };
  const onDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.button !== 0 || asking || telling || (full && tool !== 'cover')) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setCursor(null);
    setSelected(null);
    setDraft({ tool, points: [at(event)] });
  };
  const onMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!draft || cursor) return;
    const point = at(event);
    if (draft.tool !== 'brush') return setDraft({ ...draft, points: [draft.points[0]!, point] });
    const last = draft.points.at(-1)!;
    if (draft.points.length < BRUSH_POINTS_MAX && Math.hypot(point[0] - last[0], point[1] - last[1]) >= 0.004) setDraft({ ...draft, points: [...draft.points, point] });
  };

  const open = sheet.marks.find((mark) => mark.n === selected);
  // The field stands beside its mark, on the side that has room, and never leaves the picture's area.
  const bubbleAt = (): CSSProperties => {
    if (!open || !rect || !box) return {};
    const { x, y, w, h } = placeOf(open);
    const [left, right, top] = [rect.left + x * rect.width, rect.left + (x + w) * rect.width, rect.top + y * rect.height];
    const wide = 284, high = 140;
    const beside = right + 14 + wide < box.clientWidth ? right + 14 : left - 22 - wide > 0 ? left - 22 - wide : null;
    if (beside !== null) return { left: beside, top: Math.max(4, Math.min(top - 6, box.clientHeight - high)) };
    const below = top + h * rect.height + 14;
    return { left: Math.max(6, Math.min(left, box.clientWidth - wide - 6)), top: below + high < box.clientHeight ? below : Math.max(4, top - high - 8) };
  };
  const preview = draft && draft.tool !== 'cover' && draft.points.length > 1 ? [shaped(draft)] : [];
  const covering = draft?.tool === 'cover' ? [boxOf(draft.points)] : [];
  const question = asking === 'leave' ? t(note ? 'ask.fixNote.leaveEdit' : 'ask.fixNote.leave') : t('ask.fixNote.delete', { n: note?.n ?? 0 });
  const goOn = () => {
    if (asking === 'leave' || !note) return onClose();
    void client.deleteFixNote(note.n).then(
      () => onDeleted?.(note.n),
      (error: unknown) => {
        setAsking(null);
        setProblem(failureText(error));
      },
    );
  };

  return (
    <TopLayer>
      <section className="fixnote" ref={view} tabIndex={-1} role="dialog" aria-modal="true" aria-label={t('name.fixNote')} data-testid="fix-note-view">
        <header className="fixnote__head">
          <h2 className="fixnote__title">{note ? t('name.fixNote.number', { n: note.n }) : t('name.fixNote')}</h2>
          <span className="artmarks__tools">
            {TOOLS.map((one) => (
              <button key={one.tool} type="button" className="artmarks__tool" aria-pressed={tool === one.tool} disabled={one.tool !== 'cover' && full} data-testid="fix-note-tool" data-tool={one.tool} title={one.tool === 'cover' ? t('say.fixNote.cover') : t(one.key)} onClick={() => setTool(one.tool)}>
                <span aria-hidden="true">{one.glyph}</span>
                <span>{t(one.key)}</span>
              </button>
            ))}
          </span>
          <button type="button" className="button" disabled={past.length === 0} data-testid="fix-note-undo" onClick={undo}>
            {t('do.design.undo')}
          </button>
          <button type="button" className="button" disabled={future.length === 0} data-testid="fix-note-redo" onClick={redo}>
            {t('do.art.redo')}
          </button>
          {/* In the bar, never on the picture: what it would cover may be what is to be marked. */}
          <span className="fixnote__space" data-testid="fix-note-hint">
            {picture && !note && sheet.marks.length === 0 && sheet.covers.length === 0 ? t('say.fixNote.start') : ''}
          </span>
          {note && onDeleted && (
            <button type="button" className="button" data-testid="fix-note-delete" onClick={() => setAsking('delete')}>
              {t('do.delete')}
            </button>
          )}
          <span className="fixnote__factsbox">
            <button type="button" className="button" aria-expanded={showFacts} data-testid="fix-note-facts" onClick={() => setShowFacts(!showFacts)}>
              {t('do.fixNote.facts')}
            </button>
            {showFacts && <Facts facts={facts} marks={withoutCovered(sheet.marks, [...(note?.covers ?? []), ...sheet.covers])} words={words.trim()} from={sends ? from.trim() : null} at={note?.at ?? null} {...(sends ? { foot: t('say.fixNote.goes') } : {})} />}
          </span>
          <button type="button" className="button" data-testid="fix-note-cancel" onClick={leave}>
            {note || saved ? t('do.close') : t('do.cancel')}
          </button>
        </header>

        <div className="fixnote__stage" ref={setBox}>
          {!picture && slow && (
            <p className="fixnote__wait" role="status">
              {t('say.fixNote.making')}
            </p>
          )}
          {picture && rect && (
            <span className="artmarked__fit fixnote__fit" style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}>
              <i className="fixnote__tape" aria-hidden="true" />
              <img src={picture} alt="" draggable={false} data-testid="fix-note-picture" />
              <svg ref={layer} tabIndex={0} role="application" aria-label={t('say.fixNote.keys')} width={rect.width} height={rect.height} data-testid="fix-note-layer" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={() => draft && !cursor && finish(draft)} onPointerCancel={() => setDraft(null)}>
                {[...sheet.covers, ...covering].map((one, index) => (
                  <rect key={index} className="fixnote__cover" data-testid="fix-note-cover" x={one.x * rect.width} y={one.y * rect.height} width={one.w * rect.width} height={one.h * rect.height} />
                ))}
                {/* Covering starts anywhere, also right beside a mark's line: a mark is not picked then. */}
                <MarkShapes marks={sheet.marks} width={rect.width} height={rect.height} selected={selected} onPick={tool === 'cover' ? undefined : setSelected} />
                <MarkShapes marks={preview} width={rect.width} height={rect.height} />
                {cursor && <path className="fixnote__cross" d={`M${cursor[0] * rect.width - 12},${cursor[1] * rect.height}h24M${cursor[0] * rect.width},${cursor[1] * rect.height - 12}v24`} />}
              </svg>
            </span>
          )}
          {/* The same marks at the window's own size: this is what is painted into the kept picture. */}
          <div className="fixnote__print" aria-hidden="true">
            <svg ref={print} width={facts.window.width} height={facts.window.height} viewBox={`0 0 ${facts.window.width} ${facts.window.height}`}>
              <MarkShapes marks={sheet.marks} width={facts.window.width} height={facts.window.height} />
            </svg>
          </div>

          {open && (
            <div className="fixnote__bubble" ref={bubble} style={bubbleAt()} data-testid="fix-note-bubble" key={open.n}>
              <div className="fixnote__bubblehead">
                <b className="fixnote__n">{open.n}</b>
                <span>{t(open.kind === 'arrow' ? 'name.art.tool.arrow' : open.kind === 'brush' ? 'name.art.tool.brush' : 'name.art.tool.box')}</span>
                <button type="button" className="artnote__x" title={t('do.art.deleteMark', { n: open.n })} aria-label={t('do.art.deleteMark', { n: open.n })} data-testid="fix-note-mark-delete" onClick={() => remove(open.n)}>
                  ×
                </button>
              </div>
              <textarea className="input" value={open.note} maxLength={MARK_NOTE_MAX} rows={3} placeholder={t('say.fixNote.markPlaceholder')} aria-label={t('name.fixNote.mark', { n: open.n })} data-testid="fix-note-mark-words" onChange={(event) => setNote(open.n, event.target.value)} />
            </div>
          )}

          {telling && (
            <div className="fixnote__firstwall">
              <div className="fixnote__first" ref={first} role="dialog" aria-modal="true" aria-label={t('name.fixNote.first')} data-testid="fix-note-first">
                <h3>{t('name.fixNote.first')}</h3>
                <div className="fixnote__firstbody" tabIndex={0}>
                  <SendingRows rows={['what', 'where', 'kept', 'ai', 'delete']} />
                  <SendingMore />
                </div>
                <p>{t('say.fixNote.first.only')}</p>
                <div className="fixnote__firstacts">
                  <button type="button" className="button" data-testid="fix-note-first-no" onClick={untell}>
                    {t('do.fixNote.notYet')}
                  </button>
                  <button
                    type="button"
                    className="button button--primary"
                    data-first
                    data-testid="fix-note-first-yes"
                    onClick={() => {
                      setSetup((was) => was && { ...was, told: true });
                      void client.fixNoteTold().catch(() => undefined);
                      void keep(true, true);
                    }}
                  >
                    {t('do.fixNote.firstSend')}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        <footer className="fixnote__foot">
          {asking ? (
            <div className="fixnote__ask" role="alertdialog" aria-label={question}>
              <b>{question}</b>
              <button type="button" className="button" autoFocus data-testid="fix-note-stay" onClick={() => setAsking(null)}>
                {t('do.fixNote.stay')}
              </button>
              <button type="button" className="button button--danger" data-testid="fix-note-go" onClick={goOn}>
                {asking === 'leave' ? t('do.fixNote.drop') : t('do.delete')}
              </button>
            </div>
          ) : (
            <>
              {problem && (
                <p className="fixnote__problem" role="alert" data-testid="fix-note-problem">
                  {problem}
                </p>
              )}
              {sends && (
                <p className="fixnote__goes" data-testid="fix-note-goes">
                  {t('say.fixNote.sends')}
                </p>
              )}
              {wordsOpen ? (
                <textarea
                  className="input fixnote__words"
                  rows={2}
                  maxLength={FIX_WORDS_MAX}
                  value={words}
                  autoFocus={words === ''}
                  placeholder={t('say.fixNote.wordsPlaceholder')}
                  aria-label={t('name.fixNote.words')}
                  data-testid="fix-note-words"
                  onChange={(event) => {
                    setProblem('');
                    setWords(event.target.value);
                  }}
                />
              ) : (
                <button type="button" className="fixnote__more" data-testid="fix-note-words-open" onClick={() => setWordsOpen(true)}>
                  {t('do.fixNote.overall')}
                </button>
              )}
              {sends && <input className="input fixnote__from" value={from} maxLength={FROM_MAX} placeholder={t('say.fixNote.fromPlaceholder')} title={t('say.fixNote.from')} aria-label={t('name.fixNote.from')} data-testid="fix-note-from" onChange={(event) => setFrom(event.target.value)} />}
              <button type="button" className={`button fixnote__keep${sends ? '' : ' button--primary'}`} disabled={!picture || busy !== null} data-testid="fix-note-keep" onClick={() => void keep(false)}>
                {t('do.fixNote.keepHere')} {!sends && <kbd>Ctrl+Enter</kbd>}
              </button>
              {sends && (
                <button type="button" className="button button--primary fixnote__keep" disabled={!picture || busy !== null} data-testid="fix-note-send" onClick={() => void keep(true)}>
                  {t(busy === 'send' ? 'say.fixNote.sending' : saved ? 'do.fixNote.sendAgain' : 'do.fixNote.send')} <kbd>Ctrl+Enter</kbd>
                </button>
              )}
            </>
          )}
        </footer>
      </section>
    </TopLayer>
  );
}

// ---- what sending means: the same sentences in the first-time card and under 設定 › LUDYN › 關於 ------------------------------
type SendingRow = 'what' | 'where' | 'kept' | 'ai' | 'delete' | 'long' | 'address' | 'remove' | 'itself';
export function SendingRows({ rows }: { rows: SendingRow[] }) {
  return (
    <dl className="sending">
      {rows.map((one) => (
        <div key={one} data-testid={`sending-${one}`}>
          <dt>{t(`name.fixNote.first.${one}`)}</dt>
          <dd>{t(`say.fixNote.first.${one}`)}</dd>
        </div>
      ))}
    </dl>
  );
}
function SendingMore() {
  return (
    <details className="sending__more" data-testid="sending-more">
      <summary>{t('name.fixNote.first.more')}</summary>
      <SendingRows rows={['long', 'address', 'remove', 'itself']} />
    </details>
  );
}

/** 會附上什麼: what this very note takes along, the marks first. The same list is shown of one that came in. `from` is null where nothing is sent. */
export function Facts({ facts, marks, words, from, at, foot }: { facts: FixFacts; marks: SentMark[]; words: string; from: string | null; at: string | null; foot?: string }) {
  const rows: Array<[string, string]> = [
    ...marks.map((mark): [string, string] => [t('name.fixNote.mark', { n: mark.n }), [mark.note.trim(), mark.parts.map((one) => one.code).join(' › ')].filter(Boolean).join('\n') || '—']),
    ...(words ? [[t('name.fixNote.words'), words] as [string, string]] : []),
    ...(from === null ? [] : [[t('name.fixNote.from'), from || t('say.fixNote.noFrom')] as [string, string]]),
    [t('name.fixNote.fact.time'), at ? formatDateTime(at) : t('say.fixNote.timeNow')],
    [t('name.fixNote.fact.page'), facts.place],
    [t('name.fixNote.fact.errors'), facts.errors.join(' ') || t('say.fixNote.noErrors')],
    [t('name.fixNote.fact.version'), [facts.version, facts.commit].filter(Boolean).join('・')],
    [t('name.fixNote.fact.window'), `${facts.window.width} × ${facts.window.height}・${Math.round(facts.scale * 100)}%・${facts.language}`],
  ];
  return (
    <div className="fixnote__facts" data-testid="fix-note-facts-list">
      <dl>
        {rows.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {foot && <p>{foot}</p>}
    </div>
  );
}
