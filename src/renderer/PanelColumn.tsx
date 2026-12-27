import { useCallback, useEffect, useLayoutEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { usePanel } from './PanelsContext.tsx';
import { clamp, innerWidths, type PanelId, type PanelSpec } from './panels.ts';
import { Splitter } from './Splitter.tsx';

// A page's side column beside its filling column (resizable panels, batch 2): the container is measured, the column
// drawn at the width asked for on this page (given back toward its default, then its minimum, when the filling column
// would be left under its own minimum), and one splitter laid over the gap between the two. The page's CSS takes the
// width from --panel-w; its existing narrow rules (one column under a window width) stay, and the splitter is not shown
// while the page shows one column.

export interface PanelColumnOptions {
  page: string;
  panel: PanelId;
  /** Which side the column is on. */
  side: 'left' | 'right';
  /** The column's name as the page calls it (the splitter's label). */
  name: string;
  /** The filling column's narrowest (px). */
  fillMin: number;
  /** The gap between the two columns (px), and the container's own padding left and right (px). */
  gap: number;
  padding?: number;
  /** Under this window width the page already shows one column (its existing rule): no splitter then. */
  oneColumnUnder?: number;
  /** The default when it depends on the room (e.g. two columns half and half). */
  defaultWidth?: (inner: number) => number;
  /** Whether to show it at all (a column that is not on screen). */
  shown?: boolean;
}

export function usePanelColumn({ page, panel, side, name, fillMin, gap, padding = 0, oneColumnUnder, defaultWidth, shown = true }: PanelColumnOptions): { ref(element: HTMLElement | null): void; style: CSSProperties; width: number; oneColumn: boolean; stacked: '' | undefined; splitter: ReactNode } {
  const state = usePanel(page, panel);
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [box, setBox] = useState({ width: 0, window: window.innerWidth });
  useEffect(() => {
    if (!element) return;
    const measure = () => setBox({ width: element.getBoundingClientRect().width, window: window.innerWidth });
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, [element]);
  const ref = useCallback((next: HTMLElement | null) => setElement(next), []);
  const inner = box.width - padding * 2 - gap;
  const spec = defaultWidth ? { ...state.spec, def: Math.min(state.spec.max, Math.max(state.spec.min, Math.round(defaultWidth(inner)))) } : state.spec;
  const fitted = innerWidths(inner, [{ id: 'side', spec, wish: state.draft ?? state.wish?.w }], fillMin);
  const width = fitted.widths['side']!;
  const max = innerWidths(inner, [{ id: 'side', spec, wish: spec.max }], fillMin).widths['side']!;
  // There is no room for both columns: the page's CSS reads data-stacked and shows one (the column's own width
  // decides, not the window's).
  const stacked = box.width > 0 && fitted.turns ? ('' as const) : undefined;
  const oneColumn = !shown || box.width === 0 || fitted.turns || (oneColumnUnder !== undefined && box.window < oneColumnUnder);
  const at = side === 'left' ? padding + width + gap / 2 : box.width - padding - width - gap / 2;
  const splitter = oneColumn ? null : (
    <div className="panelcol__split" style={{ left: at }}>
      <Splitter panel={panel} name={name} spec={spec} width={width} max={max} grows={side === 'left' ? 'right' : 'left'} reach="middle" onDraft={state.setDraft} onChoose={state.choose} />
    </div>
  );
  return { ref, style: { position: 'relative', ['--panel-w' as string]: `${width}px` } as CSSProperties, width, oneColumn, stacked, splitter };
}

/** How much of its row a side panel may take (px), leaving the filling part of the row `fillMin`; null before measured. */
function useRoom(edge: HTMLElement | null, side: 'left' | 'right', fillMin: number | undefined): number | null {
  const [room, setRoom] = useState<number | null>(null);
  useLayoutEffect(() => {
    const row = edge?.parentElement;
    if (!edge || !row || fillMin === undefined) return;
    const measure = () => {
      const panel = side === 'right' ? edge.nextElementSibling : edge.previousElementSibling;
      const style = getComputedStyle(row);
      const px = (value: string) => parseFloat(value) || 0;
      let left = row.clientWidth - px(style.paddingLeft) - px(style.paddingRight) - fillMin;
      const parts = [...row.children].filter((one) => !one.classList.contains('sideedge') && getComputedStyle(one).display !== 'none');
      left -= px(style.columnGap) * Math.max(0, parts.length - 1);
      for (const one of parts) {
        const its = getComputedStyle(one);
        left -= px(its.marginLeft) + px(its.marginRight);
        if (one !== panel && px(its.flexGrow) === 0) left -= one.getBoundingClientRect().width;
      }
      setRoom(Math.floor(left));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    for (const one of row.children) if (one !== edge) observer.observe(one);
    measure();
    return () => observer.disconnect();
  }, [edge, side, fillMin]);
  return room;
}

/**
 * A side panel that sits in a flex row beside the page and scrolls on its own (art references' columns, the play
 * window's columns): its width asked for on this page, and its splitter in a zero-width box beside it (inside the
 * panel it would be clipped by the panel's own scrolling). The box takes back the row's gap, so nothing moves.
 */
export function useSidePanel(page: string, panel: PanelId, name: string, side: 'left' | 'right' = 'right', fillMin?: number) {
  const state = usePanel(page, panel);
  const [element, setElement] = useState<HTMLElement | null>(null);
  // Given back when the rest of the row would be left under `fillMin`; never under its minimum.
  const room = useRoom(element, side, fillMin);
  const max = room === null ? state.spec.max : clamp(room, state.spec.min, state.spec.max);
  const width = Math.min(state.draft ?? state.wanted, max);
  const edge = <SideEdge panel={panel} name={name} side={side} width={width} max={max} state={state} onElement={setElement} />;
  /** Whether the user asked for a width (else the page may use its own default for the moment). */
  const wished = state.draft !== null || state.wish?.w !== undefined;
  return { width, edge, wished, state };
}

export function SideEdge({ panel, name, side, width, max, spec, untabbed, state, onElement }: { panel: PanelId; name: string; side: 'left' | 'right'; width: number; max?: number; spec?: PanelSpec; untabbed?: boolean; state: ReturnType<typeof usePanel>; onElement?(element: HTMLElement | null): void }) {
  const [gap, setGap] = useState(0);
  const ref = useCallback((element: HTMLDivElement | null) => {
    const parent = element?.parentElement;
    if (parent) setGap(parseFloat(getComputedStyle(parent).columnGap) || 0);
    onElement?.(element);
  }, []);
  return (
    <div ref={ref} className="sideedge" style={side === 'right' ? { marginRight: -gap } : { marginLeft: -gap }}>
      <Splitter panel={panel} name={name} spec={spec ?? state.spec} width={width} max={max} untabbed={untabbed} grows={side === 'right' ? 'left' : 'right'} reach="panel" onDraft={state.setDraft} onChoose={state.choose} />
    </div>
  );
}
