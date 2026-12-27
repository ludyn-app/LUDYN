import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { t } from './i18n.ts';
import { clamp, COLLAPSE_PAST, SPLIT_BIG, SPLIT_STEP, type PanelSpec } from './panels.ts';
import './splitter.css';

// One splitter for every panel: a 2px line in a 24px transparent hit area; hovered, focused or dragged, a 4px gold bar
// with a grip; while dragging, a label with the width (・預設 at the default, ・最小 at the minimum, where the line turns
// red); dragging 48px past the minimum and letting go folds a panel that folds; Esc or a cancelled pointer gives the
// drag up; a double click goes back to the default (never folds); the keyboard as a separator: ←/→ 16px, Shift 64px,
// Home the minimum, End the maximum, Enter folds where it can, Esc hides the label. No global shortcut.

export interface SplitterProps {
  /** For tests and smokes: which panel. */
  panel: string;
  /** The column's name as the page calls it. */
  name: string;
  spec: PanelSpec;
  /** The width drawn now (while dragging too: what the page could give, not what the pointer asked for). */
  width: number;
  /** The widest there is room for now; without it, the panel's own maximum. */
  max?: number;
  /** Left out of the Tab order (the same splitter repeated: the Bench's piles). */
  untabbed?: boolean;
  /** Which way the panel grows when the splitter moves right ("right": a panel on the left of what it borders). */
  grows: 'right' | 'left';
  /** Where the 24px reach: "panel" side panels reach 4px into themselves and 20px onto the page; "middle" between two. */
  reach: 'panel' | 'middle';
  /** On a dark ground (the crew column) or on the page. */
  onDark?: boolean;
  /** A width while dragging (not kept). */
  onDraft(width: number | null): void;
  /** A width the user chose (kept), or undefined: back to the default. */
  onChoose(width: number | undefined): void;
  /** Folds the panel (only a panel that folds). */
  onFold?(): void;
}

export function Splitter({ panel, name, spec, width, max: room, untabbed = false, grows, reach, onDark = false, onDraft, onChoose, onFold }: SplitterProps) {
  const [drag, setDrag] = useState<{ x: number; width: number; folding: boolean } | null>(null);
  const [tip, setTip] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const sign = grows === 'right' ? 1 : -1;
  const max = Math.max(spec.min, Math.min(spec.max, room ?? spec.max));
  const atMin = Math.round(width) <= spec.min;
  const label = drag?.folding
    ? t('say.panel.letGo')
    : `${t('say.panel.width', { name, n: Math.round(width) })}${Math.round(width) === spec.def ? `・${t('name.panel.default')}` : ''}${atMin ? `・${t('name.panel.minimum')}` : ''}`;

  // A drag given up (Esc, a cancelled pointer, the splitter taken off the page): the width from before, nothing kept.
  const stop = () => {
    delete document.documentElement.dataset['dragging'];
    setDrag(null);
    onDraft(null);
  };
  const latest = useRef(stop);
  latest.current = stop;
  const dragging = drag !== null;
  useEffect(() => {
    if (!dragging) return;
    const esc = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      latest.current();
    };
    window.addEventListener('keydown', esc, true);
    return () => window.removeEventListener('keydown', esc, true);
  }, [dragging]);
  const held = useRef(false);
  held.current = dragging;
  useEffect(() => () => void (held.current && latest.current()), []);

  const down = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({ x: event.clientX, width, folding: false });
    document.documentElement.dataset['dragging'] = 'panel';
  };
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    if (!drag) return;
    const raw = drag.width + sign * (event.clientX - drag.x);
    const folding = !!spec.folds && !!onFold && raw < spec.min - COLLAPSE_PAST;
    setDrag({ ...drag, folding });
    onDraft(clamp(raw, spec.min, max));
  };
  const up = () => {
    if (!drag) return;
    stop();
    if (drag.folding && onFold) onFold();
    else if (Math.round(width) !== Math.round(drag.width)) onChoose(Math.round(width));
  };
  const key = (event: KeyboardEvent<HTMLButtonElement>) => {
    const step = event.shiftKey ? SPLIT_BIG : SPLIT_STEP;
    let next: number | null = null;
    if (event.key === 'ArrowRight') next = width + sign * step;
    else if (event.key === 'ArrowLeft') next = width - sign * step;
    else if (event.key === 'Home') next = spec.min;
    else if (event.key === 'End') next = max;
    else if (event.key === 'Enter' && spec.folds && onFold) {
      event.preventDefault();
      onFold();
      return;
    } else if (event.key === 'Escape') {
      setTip(false);
      return;
    }
    if (next === null) return;
    event.preventDefault();
    setTip(true);
    onChoose(clamp(next, spec.min, max));
  };

  return (
    <div
      className={`splitter splitter--${reach}${grows === 'left' ? ' splitter--toleft' : ''}${onDark ? ' splitter--dark' : ''}`}
      data-testid="splitter"
      data-panel={panel}
      data-drag={drag ? 'true' : undefined}
      data-stop={atMin && (drag || tip) ? 'true' : undefined}
      data-tip={tip && !drag ? 'true' : undefined}
    >
      <button
        ref={button}
        type="button"
        className="splitter__hit"
        role="separator"
        aria-orientation="vertical"
        aria-label={t('name.panel.resize', { name })}
        aria-valuemin={spec.min}
        aria-valuemax={Math.round(max)}
        aria-valuenow={Math.round(width)}
        tabIndex={untabbed ? -1 : undefined}
        title={t('say.panel.doubleClick')}
        data-testid="splitter-hit"
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={() => drag && stop()}
        onDoubleClick={() => onChoose(undefined)}
        onKeyDown={key}
        onBlur={() => setTip(false)}
      />
      <span className="splitter__grip" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      <span className="splitter__tip" role="status" data-testid="splitter-tip">
        {drag || tip ? label : ''}
      </span>
    </div>
  );
}
