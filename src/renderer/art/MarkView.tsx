import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { bigEnough, BRUSH_POINTS_MAX, MARK_COLOURS, MARK_NOTE_MAX, MARKS_MAX, share, type ArtMark, type MarkColour, type MarkKind, type MarkPoint } from '../../shared/art-marks.ts';
import type { ApiClient } from '../api.ts';
import { failureText } from '../failure.tsx';
import { t, type MessageKey } from '../i18n.ts';
import type { ArtRef } from './types.ts';

// Marks on a reference's picture (LUDYN's own SVG layer, no drawing package holding the picture as a base, no "send
// somewhere" button, numbers never renumbered). The picture file is never touched: marks are saved with the reference,
// in shares of the picture, after each change. Undo and redo live while the view is open.

const COLOUR_VAR: Record<MarkColour, string> = { red: 'var(--vermilion)', gold: 'var(--gold)', white: 'var(--ivory)' };
const TOOLS: Array<{ tool: 'select' | MarkKind; glyph: string; key: MessageKey }> = [
  { tool: 'select', glyph: '➚', key: 'name.art.tool.select' },
  { tool: 'box', glyph: '▭', key: 'name.art.tool.box' },
  { tool: 'circle', glyph: '◯', key: 'name.art.tool.circle' },
  { tool: 'arrow', glyph: '↗', key: 'name.art.tool.arrow' },
  { tool: 'brush', glyph: '〰', key: 'name.art.tool.brush' },
  { tool: 'pin', glyph: '⚲', key: 'name.art.tool.pin' },
];
const KIND_KEY: Record<MarkKind, MessageKey> = { box: 'name.art.tool.box', circle: 'name.art.tool.circle', arrow: 'name.art.tool.arrow', brush: 'name.art.tool.brush', pin: 'name.art.tool.pin' };
const COLOUR_KEY: Record<MarkColour, MessageKey> = { red: 'name.art.colour.red', gold: 'name.art.colour.gold', white: 'name.art.colour.white' };
/** Under this width the picture is above the notes and the tools show their glyphs only. */
const STACK_UNDER = 900;

/** The picture's own size once loaded, and where it is drawn inside a box (contain, centred). */
export function useFitted(box: HTMLElement | null, src: string | undefined): { natural: { w: number; h: number } | null; rect: { left: number; top: number; width: number; height: number } | null } {
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [size, setSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  useEffect(() => {
    setNatural(null);
    if (!src) return;
    const image = new Image();
    image.onload = () => setNatural({ w: image.naturalWidth, h: image.naturalHeight });
    image.src = src;
  }, [src]);
  useLayoutEffect(() => {
    if (!box) return;
    const measure = () => setSize({ w: box.clientWidth, h: box.clientHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    measure();
    return () => observer.disconnect();
  }, [box]);
  if (!natural || size.w === 0 || size.h === 0) return { natural, rect: null };
  // As large as the box allows, in the picture's own proportions.
  const scale = Math.min(size.w / natural.w, size.h / natural.h);
  const width = natural.w * scale;
  const height = natural.h * scale;
  return { natural, rect: { left: (size.w - width) / 2, top: (size.h - height) / 2, width, height } };
}

/** The marks drawn in a box of width × height pixels: an ink edge under each, its colour on top, its number in a badge. */
export function MarkShapes({ marks, width, height, selected = null, onPick, small = false }: { marks: readonly ArtMark[]; width: number; height: number; selected?: number | null; onPick?: (n: number) => void; small?: boolean }) {
  const line = small ? 1.5 : 3;
  const edge = line + (small ? 1.5 : 3);
  const badge = small ? 0 : 11;
  return (
    <>
      {marks.map((mark) => {
        const faded = selected !== null && selected !== mark.n;
        const colour = COLOUR_VAR[mark.colour];
        const px = (point: MarkPoint) => [point[0] * width, point[1] * height] as const;
        const shape = (stroke: string, strokeWidth: number) => {
          const common = { fill: 'none', stroke, strokeWidth, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
          if (mark.kind === 'box') return <rect x={(mark.x ?? 0) * width} y={(mark.y ?? 0) * height} width={(mark.w ?? 0) * width} height={(mark.h ?? 0) * height} {...common} />;
          if (mark.kind === 'circle') return <ellipse cx={((mark.x ?? 0) + (mark.w ?? 0) / 2) * width} cy={((mark.y ?? 0) + (mark.h ?? 0) / 2) * height} rx={((mark.w ?? 0) / 2) * width} ry={((mark.h ?? 0) / 2) * height} {...common} />;
          if (mark.kind === 'arrow') {
            const [a, b] = (mark.points ?? []).map(px) as [readonly [number, number], readonly [number, number]];
            const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
            const head = small ? 5 : 14;
            const wing = (turn: number) => `${b[0] - head * Math.cos(angle + turn)},${b[1] - head * Math.sin(angle + turn)}`;
            return <path d={`M${a[0]},${a[1]} L${b[0]},${b[1]} M${wing(0.5)} L${b[0]},${b[1]} L${wing(-0.5)}`} {...common} />;
          }
          if (mark.kind === 'brush') return <polyline points={(mark.points ?? []).map((point) => px(point).join(',')).join(' ')} {...common} />;
          return null;
        };
        const anchor = mark.kind === 'box' || mark.kind === 'circle' ? [(mark.x ?? 0) * width, (mark.y ?? 0) * height] : px((mark.points ?? [[0, 0]])[0]!);
        return (
          <g key={mark.n} data-testid="art-mark" data-n={mark.n} data-kind={mark.kind} data-selected={selected === mark.n || undefined} opacity={faded ? 0.4 : 1} style={onPick ? { cursor: 'pointer' } : undefined} onPointerDown={onPick ? (event) => (event.stopPropagation(), onPick(mark.n)) : undefined}>
            {selected === mark.n && shape('var(--gold)', edge + 6)}
            {shape('var(--ink)', edge)}
            {shape(colour, line)}
            {/* Wide and invisible: easier to pick a thin line. */}
            {onPick && shape('transparent', 14)}
            {mark.kind === 'pin' && small && <circle cx={anchor[0]} cy={anchor[1]} r={3} fill={colour} stroke="var(--ink)" strokeWidth={1} />}
            {badge > 0 && (
              <g transform={`translate(${anchor[0]},${anchor[1]})`}>
                <circle r={badge} fill={colour} stroke="var(--ink)" strokeWidth={2} />
                <text textAnchor="middle" dominantBaseline="central" fontSize={12} fontWeight={900} fill="var(--ink)">
                  {mark.n}
                </text>
              </g>
            )}
          </g>
        );
      })}
    </>
  );
}

/**
 * A picture with its marks on it, read only (the opened reference, a card's thumbnail): drawn whole (contain) inside its
 * box, the marks in the same place whatever the box's size, since they are shares of the picture.
 */
export function MarkedPicture({ src, marks, className, testId, small = false }: { src: string | undefined; marks: readonly ArtMark[]; className: string; testId?: string; small?: boolean }) {
  const [box, setBox] = useState<HTMLElement | null>(null);
  const { rect } = useFitted(box, src);
  return (
    <span ref={setBox} className={`${className} artmarked`} data-testid={testId}>
      {src && rect && (
        <span className="artmarked__fit" style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}>
          <img src={src} alt="" draggable={false} />
          <svg width={rect.width} height={rect.height} aria-hidden="true">
            <MarkShapes marks={marks} width={rect.width} height={rect.height} small={small} />
          </svg>
        </span>
      )}
    </span>
  );
}

type Draft = { kind: MarkKind; start: MarkPoint; points: MarkPoint[] };

/** The mark view: over the art page, the tools on top, the picture left (or above), the numbered notes right. */
export function MarkView({ client, refOf, src, name, focus = null, floating = false, onClose, onSaved, onFail }: { client: ApiClient; refOf: ArtRef; src: string | undefined; name: string; focus?: number | null; /** Over the whole window (opened from the style book), not over the art page. */ floating?: boolean; onClose: () => void; onSaved: (ref: ArtRef) => void; onFail: (text: string) => void }) {
  const [marks, setMarks] = useState<ArtMark[]>(refOf.marks);
  const [past, setPast] = useState<ArtMark[][]>([]);
  const [future, setFuture] = useState<ArtMark[][]>([]);
  const [next, setNext] = useState(refOf.markNext);
  const [tool, setTool] = useState<'select' | MarkKind>(refOf.marks.length === 0 ? 'box' : 'select');
  const [colour, setColour] = useState<MarkColour>('red');
  const [selected, setSelected] = useState<number | null>(focus);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [toast, setToast] = useState<{ text: string; undo: () => void } | null>(null);
  const [stacked, setStacked] = useState(() => window.innerWidth < STACK_UNDER);
  const [box, setBox] = useState<HTMLElement | null>(null);
  const { rect } = useFitted(box, src);
  const view = useRef<HTMLDivElement>(null);
  const notes = useRef<HTMLDivElement>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const onResize = () => setStacked(window.innerWidth < STACK_UNDER);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  useEffect(() => () => void (toastTimer.current && clearTimeout(toastTimer.current)), []);
  // Lighting a mark up brings its note into view; the keyboard stays where it is (亮出不搬焦點).
  useEffect(() => {
    if (selected === null) return;
    notes.current?.querySelector(`[data-n="${selected}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  // Saves go one after another, each from the revision the last one returned; core refuses a save from an older
  // revision instead of writing over marks it never saw.
  const revision = useRef(refOf.marksRevision);
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const save = useCallback(
    (list: ArtMark[]) => {
      saving.current = saving.current.then(() =>
        client.setArtMarks(refOf.id, list, revision.current).then(
          (saved) => {
            revision.current = saved.marksRevision;
            onSaved(saved);
          },
          (error: unknown) => onFail(failureText(error)),
        ),
      );
    },
    [client, refOf.id, onSaved, onFail],
  );
  /** A change that undo can take back: drawing or deleting. */
  const change = (list: ArtMark[]) => {
    setPast((was) => [...was, marks]);
    setFuture([]);
    setMarks(list);
    save(list);
  };
  /** Notes keep their latest words across undo and redo (the note field has its own undo for its text). */
  const withNotes = (list: ArtMark[]) => list.map((mark) => ({ ...mark, note: marks.find((one) => one.n === mark.n)?.note ?? mark.note }));
  const undo = () => {
    const before = past.at(-1);
    if (!before) return;
    setPast(past.slice(0, -1));
    setFuture([marks, ...future]);
    const list = withNotes(before);
    setMarks(list);
    save(list);
  };
  const redo = () => {
    const after = future[0];
    if (!after) return;
    setFuture(future.slice(1));
    setPast([...past, marks]);
    const list = withNotes(after);
    setMarks(list);
    save(list);
  };
  const remove = (n: number) => {
    const list = marks.filter((mark) => mark.n !== n);
    change(list);
    if (selected === n) setSelected(null);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ text: t('say.art.markDeleted', { n }), undo: () => (setToast(null), undoRef.current()) });
    toastTimer.current = setTimeout(() => setToast(null), 6000);
  };
  // The toast's undo must see the state after the delete: kept fresh every draw.
  const undoRef = useRef(undo);
  undoRef.current = undo;
  const setNote = (n: number, note: string) => {
    const list = marks.map((mark) => (mark.n === n ? { ...mark, note: note.slice(0, MARK_NOTE_MAX) } : mark));
    setMarks(list);
    return list;
  };

  // Keys only in this view, and only when the keyboard is not in a note: no single letters.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const inNote = event.target instanceof HTMLTextAreaElement;
      if (event.key === 'Escape') {
        event.preventDefault();
        if (inNote) return (event.target as HTMLElement).blur();
        if (selected !== null) return setSelected(null);
        return onClose();
      }
      if (inNote) return;
      const key = event.key.toLowerCase();
      if (event.ctrlKey && key === 'z' && !event.shiftKey) return (event.preventDefault(), undoRef.current());
      if (event.ctrlKey && (key === 'y' || (key === 'z' && event.shiftKey))) return (event.preventDefault(), redo());
      if (event.key === 'Delete' && selected !== null) return (event.preventDefault(), remove(selected));
      if (event.key === 'Enter' && selected !== null && !(event.target instanceof HTMLButtonElement)) {
        event.preventDefault();
        notes.current?.querySelector<HTMLTextAreaElement>(`[data-n="${selected}"] textarea`)?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const at = (event: ReactPointerEvent): MarkPoint | null => {
    if (!rect) return null;
    const bounds = (event.currentTarget as SVGSVGElement).getBoundingClientRect();
    return [share((event.clientX - bounds.left) / bounds.width), share((event.clientY - bounds.top) / bounds.height)];
  };
  const full = marks.length >= MARKS_MAX;
  const onDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (tool === 'select') return setSelected(null);
    if (full) return;
    const point = at(event);
    if (!point) return;
    (event.currentTarget as SVGSVGElement).setPointerCapture(event.pointerId);
    setDraft({ kind: tool, start: point, points: [point] });
  };
  const onMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!draft) return;
    const point = at(event);
    if (!point) return;
    if (draft.kind === 'brush') {
      const last = draft.points.at(-1)!;
      if (draft.points.length >= BRUSH_POINTS_MAX || Math.hypot(point[0] - last[0], point[1] - last[1]) < 0.004) return;
      setDraft({ ...draft, points: [...draft.points, point] });
    } else setDraft({ ...draft, points: [draft.start, point] });
  };
  const shaped = (one: Draft, n: number): ArtMark | null => {
    const [a, b] = [one.start, one.points.at(-1)!];
    const base = { n, kind: one.kind, colour, note: '' };
    if (one.kind === 'box' || one.kind === 'circle') return { ...base, x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: share(Math.abs(b[0] - a[0])), h: share(Math.abs(b[1] - a[1])) };
    if (one.kind === 'arrow') return { ...base, points: [a, b] };
    if (one.kind === 'brush') return { ...base, points: one.points };
    return { ...base, points: [a] };
  };
  const onUp = () => {
    if (!draft) return;
    const mark = shaped(draft, next);
    setDraft(null);
    // Too small is a slip (2% for a box or circle, 3% for an arrow): not kept.
    if (!mark || !bigEnough(mark)) return;
    setNext(next + 1);
    change([...marks, mark]);
    setSelected(mark.n);
  };
  const preview = draft ? shaped(draft, next) : null;

  return (
    <section ref={view} className={floating ? 'artmarks artmarks--floating' : 'artmarks'} data-stacked={stacked || undefined} role="dialog" aria-label={t('name.art.marksTitle', { name })} data-testid="art-marks">
      <header className="artmarks__head">
        <b className="artmarks__title">{t('name.art.marksTitle', { name })}</b>
        <span className="artmarks__tools">
          {TOOLS.map((one) => (
            <button key={one.tool} type="button" aria-pressed={tool === one.tool} className="artmarks__tool" title={t(one.key)} aria-label={t(one.key)} disabled={one.tool !== 'select' && full} data-testid="art-mark-tool" data-tool={one.tool} onClick={() => setTool(one.tool)}>
              <span aria-hidden="true">{one.glyph}</span>
              {!stacked && <span>{t(one.key)}</span>}
            </button>
          ))}
        </span>
        <span className="artmarks__colours" role="group" aria-label={t('name.art.markColour')}>
          {MARK_COLOURS.map((one) => (
            <button key={one} type="button" aria-pressed={colour === one} className="artmarks__colour" title={t(COLOUR_KEY[one])} aria-label={t(COLOUR_KEY[one])} data-testid="art-mark-colour" data-colour={one} onClick={() => setColour(one)}>
              <i style={{ background: COLOUR_VAR[one] }} />
            </button>
          ))}
        </span>
        <button type="button" className="button" disabled={past.length === 0} data-testid="art-mark-undo" onClick={undo}>
          {t('do.design.undo')}
        </button>
        <button type="button" className="button" disabled={future.length === 0} data-testid="art-mark-redo" onClick={redo}>
          {t('do.art.redo')}
        </button>
        <span className="dsp" />
        <button type="button" className="button" data-testid="art-marks-close" onClick={onClose}>
          {t('do.close')}
        </button>
      </header>
      <div className="artmarks__body">
        <div ref={setBox} className="artmarks__picture">
          {src && rect && (
            <span className="artmarked__fit" style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}>
              <img src={src} alt="" draggable={false} data-testid="art-marks-image" />
              <svg width={rect.width} height={rect.height} data-testid="art-marks-layer" data-tool={tool} style={{ cursor: tool === 'select' ? 'default' : 'crosshair', touchAction: 'none' }} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => setDraft(null)}>
                <MarkShapes marks={marks} width={rect.width} height={rect.height} selected={selected} onPick={tool === 'select' ? setSelected : undefined} />
                {preview && <MarkShapes marks={[preview]} width={rect.width} height={rect.height} />}
              </svg>
            </span>
          )}
        </div>
        <div ref={notes} className="artmarks__notes" aria-label={t('name.art.notes')} data-testid="art-mark-notes">
          <b className="artlbl">{t('name.art.notes')}</b>
          {marks.length === 0 && <p className="dsay">{t('say.art.marksEmpty')}</p>}
          {[...marks]
            .sort((a, b) => a.n - b.n)
            .map((mark) => (
              <div key={mark.n} className="artnote" data-n={mark.n} data-selected={selected === mark.n || undefined} data-testid="art-mark-note">
                <div className="artrow">
                  <button type="button" className="artnote__n" style={{ background: COLOUR_VAR[mark.colour] }} data-testid="art-mark-note-number" onClick={() => setSelected(mark.n)}>
                    {mark.n}
                  </button>
                  <b>{t(KIND_KEY[mark.kind])}</b>
                  <span className="dsp" />
                  <button type="button" className="artnote__x" title={t('do.art.deleteMark', { n: mark.n })} aria-label={t('do.art.deleteMark', { n: mark.n })} data-testid="art-mark-delete" onClick={() => remove(mark.n)}>
                    ×
                  </button>
                </div>
                <textarea
                  className="artta"
                  value={mark.note}
                  maxLength={MARK_NOTE_MAX}
                  placeholder={t('say.art.notePlaceholder')}
                  aria-label={`${mark.n} ${t(KIND_KEY[mark.kind])}`}
                  data-testid="art-mark-note-text"
                  onFocus={() => setSelected(mark.n)}
                  onChange={(event) => setNote(mark.n, event.target.value)}
                  onBlur={(event) => save(setNote(mark.n, event.target.value))}
                />
              </div>
            ))}
          <p className="dsay">{t('say.art.enterToNote')}</p>
          <p className="dsay" data-testid="art-marks-apart">
            {t('say.art.marksApart')}
          </p>
        </div>
      </div>
      {toast && (
        <div className="dpage__toast" role="status" data-testid="art-mark-toast">
          <span>{toast.text}</span>
          <button type="button" data-testid="art-mark-toast-undo" onClick={() => toast.undo()}>
            {t('do.design.undo')}
          </button>
        </div>
      )}
    </section>
  );
}
