// Resizable and collapsible panels. Data and arithmetic only, so it can be tested without a window:
//   - each panel's minimum, default and maximum (the defaults are the product's own widths);
//   - the layout record kept in LUDYN's own settings (one record, per page and panel, with a version), read with each
//     wish clamped to today's minimum and maximum, and a broken or older record read as nothing adjusted;
//   - wishes kept apart from what is drawn, and the order in which panels give width back when the window is narrow:
//     the automatic steps never change a wish, so a wish comes back when there is room.

/** One panel that can be dragged: px. */
export interface PanelSpec {
  min: number;
  def: number;
  max: number;
  /** Whether it folds (the crew column only; 霧莉's column closes instead). */
  folds?: boolean;
}

export const SPLIT_STEP = 16;
export const SPLIT_BIG = 64;
/** Dragging this far past the minimum and letting go folds a panel that folds. */
export const COLLAPSE_PAST = 48;
/** The folded crew column: a strip with the faces (not called a rail). */
export const STRIP_WIDTH = 44;
export const RAIL_WIDTH = 80;

/** The panels, per page. Page ids are the rail's pages; a panel used on every page sits under "crew". */
export const PANELS = {
  crew: { min: 180, def: 240, max: 360, folds: true },
  'store.list': { min: 280, def: 380, max: 520 },
  'doc.chapters': { min: 160, def: 210, max: 320 },
  'doc.todo': { min: 260, def: 320, max: 440 },
  'doc.history': { min: 240, def: 300, max: 420 },
  'doc.why': { min: 240, def: 300, max: 420 },
  'shelf.lesson': { min: 360, def: 440, max: 560 },
  // Batch 2 (the rest of the pages).
  'art.open': { min: 280, def: 360, max: 480 },
  'art.suggest': { min: 280, def: 320, max: 480 },
  'art.styleSide': { min: 280, def: 320, max: 480 },
  'git.list': { min: 280, def: 380, max: 520 },
  'tree.branches': { min: 240, def: 320, max: 440 },
  'runsheet.list': { min: 280, def: 400, max: 520 },
  'quests.detail': { min: 300, def: 360, max: 520 },
  'wiki.pages': { min: 180, def: 240, max: 360 },
  'graph.detail': { min: 240, def: 300, max: 440 },
  'play.side': { min: 260, def: 300, max: 440 },
  'play.pin': { min: 300, def: 340, max: 480 },
  // Nothing draws it since My Desk is a page (2026-12-19); it stays so that a width kept earlier is not dropped from the record.
  'desk.drawer': { min: 360, def: 460, max: 640 },
  'bench.pile': { min: 240, def: 280, max: 400 },
  'intake.left': { min: 280, def: 400, max: 2000 },
  'settings.nav': { min: 160, def: 180, max: 280 },
  // The column of the member outside every project, beside every page: kept once, not per page.
  outside: { min: 320, def: 400, max: 560 },
} as const satisfies Record<string, PanelSpec>;
export type PanelId = keyof typeof PANELS;

/** The narrowest the page in front may be, in its narrow form (its filling column at its minimum, with padding). */
export const PAGE_NARROW = 380;

// ---- the record ---------------------------------------------------------------------------------------------

export const LAYOUT_VERSION = 1;
export interface PanelWish {
  /** The width the user asked for (px); none: the default. */
  w?: number;
  /** Folded by the user (the crew column). */
  folded?: boolean;
}
export interface LayoutRecord {
  v: number;
  /** page → panel → wish. */
  pages: Record<string, Partial<Record<PanelId, PanelWish>>>;
}

export const emptyLayout = (): LayoutRecord => ({ v: LAYOUT_VERSION, pages: {} });

/** Reads the setting's text: a broken record, or one of another version, is nothing adjusted; every width is clamped. */
export function readLayout(text: string): LayoutRecord {
  let raw: unknown;
  try {
    raw = text ? JSON.parse(text) : null;
  } catch {
    return emptyLayout();
  }
  if (!raw || typeof raw !== 'object' || (raw as { v?: unknown }).v !== LAYOUT_VERSION) return emptyLayout();
  const pages = (raw as { pages?: unknown }).pages;
  const out = emptyLayout();
  if (!pages || typeof pages !== 'object') return out;
  for (const [page, panels] of Object.entries(pages as Record<string, unknown>)) {
    if (!panels || typeof panels !== 'object') continue;
    for (const [panel, wish] of Object.entries(panels as Record<string, unknown>)) {
      if (!(panel in PANELS) || !wish || typeof wish !== 'object') continue;
      const spec: PanelSpec = PANELS[panel as PanelId];
      const kept: PanelWish = {};
      const w = (wish as PanelWish).w;
      if (typeof w === 'number' && Number.isFinite(w)) kept.w = clamp(Math.round(w), spec.min, spec.max);
      if (spec.folds && (wish as PanelWish).folded === true) kept.folded = true;
      if (kept.w !== undefined || kept.folded) (out.pages[page] ??= {})[panel as PanelId] = kept;
    }
  }
  return out;
}

export const writeLayout = (record: LayoutRecord): string => JSON.stringify(record);

/** The record with one panel's wish on one page changed (undefined removes it: back to the default). */
export function withWish(record: LayoutRecord, page: string, panel: PanelId, wish: PanelWish | undefined): LayoutRecord {
  const pages = { ...record.pages, [page]: { ...(record.pages[page] ?? {}) } };
  if (wish && (wish.w !== undefined || wish.folded)) pages[page]![panel] = wish;
  else delete pages[page]![panel];
  if (Object.keys(pages[page]!).length === 0) delete pages[page];
  return { v: LAYOUT_VERSION, pages };
}

/**
 * The setting arrived with this text: whether it is one this window wrote, and the writes still not heard back. Hearing a
 * later one also settles those before it (the settings may arrive gathered).
 */
export function heardBack(waiting: string[], text: string): { own: boolean; waiting: string[] } {
  const at = waiting.lastIndexOf(text);
  return at < 0 ? { own: false, waiting } : { own: true, waiting: waiting.slice(at + 1) };
}

export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

// ---- what is drawn -----------------------------------------------------------------------------------

export interface SideInput {
  /** What is left of the window beside the rail (px). */
  avail: number;
  crew: PanelWish | undefined;
  /** There is no crew column on this page (the project list, a page that is wide). */
  noCrew?: boolean;
  /** The user opened the crew column again after it folded by itself: it stays open. */
  keepCrew?: boolean;
  /** 霧莉's column: its width when open, else null. */
  wuli?: { wish: number | undefined; spec: PanelSpec } | null;
  /** The page in front's narrow form (px). */
  pageNarrow?: number;
  /** A page that wants more than its narrow form (the work board's five columns): the crew column folds by itself for it. */
  pageWide?: number;
}
export interface SideOutput {
  crew: number;
  crewFolded: boolean;
  /** Folded by the automatic step, not by the user: not a wish, never written. */
  crewAuto: boolean;
  wuli: number;
}

/** The side panels' drawn widths: wishes first, then these steps, in their order. */
export function sideWidths({ avail, crew: crewWish, noCrew = false, keepCrew = false, wuli: wuliIn = null, pageNarrow = PAGE_NARROW, pageWide = 0 }: SideInput): SideOutput {
  if (noCrew) {
    const wanted = wuliIn ? (wuliIn.wish ?? wuliIn.spec.def) : 0;
    return { crew: 0, crewFolded: false, crewAuto: false, wuli: wuliIn ? Math.max(Math.min(wanted, wuliIn.spec.min), Math.min(wanted, avail - pageNarrow)) : 0 };
  }
  const spec = PANELS.crew;
  let crew = crewWish?.folded ? STRIP_WIDTH : (crewWish?.w ?? spec.def);
  let wuli = wuliIn ? (wuliIn.wish ?? wuliIn.spec.def) : 0;
  let crewAuto = false;
  const page = () => avail - crew - wuli;
  // 1. 霧莉 open and the page left under 600 px: the crew column folds by itself.
  if (wuliIn && !keepCrew && crew !== STRIP_WIDTH && page() < 600) {
    crew = STRIP_WIDTH;
    crewAuto = true;
  }
  if (!keepCrew && crew !== STRIP_WIDTH && page() < pageWide) {
    crew = STRIP_WIDTH;
    crewAuto = true;
  }
  // 2. Under the page's narrow form: widened side panels go back toward their default (霧莉 first, then the crew).
  if (wuliIn && page() < pageNarrow && wuli > wuliIn.spec.def) wuli = Math.max(wuliIn.spec.def, avail - crew - pageNarrow);
  if (page() < pageNarrow && crew !== STRIP_WIDTH && crew > spec.def) crew = Math.max(spec.def, avail - wuli - pageNarrow);
  // 3. Still too narrow: down toward their minimum.
  if (page() < pageNarrow && crew !== STRIP_WIDTH) crew = Math.max(spec.min, avail - wuli - pageNarrow);
  if (wuliIn && page() < pageNarrow) wuli = Math.max(wuliIn.spec.min, avail - crew - pageNarrow);
  return { crew, crewFolded: crew === STRIP_WIDTH, crewAuto, wuli };
}

/** 霧莉's column in a window this wide: its default is narrower under 1000 px. */
export const outsideSpec = (viewWidth: number): PanelSpec => ({ ...PANELS.outside, def: viewWidth < 1000 ? 360 : PANELS.outside.def });

export interface InnerColumn {
  id: string;
  spec: PanelSpec;
  wish: number | undefined;
}
/** A page's own columns: wishes, then back to default, then toward minimum; else the page takes turns. */
export function innerWidths(inner: number, columns: InnerColumn[], fillMin: number): { widths: Record<string, number>; fill: number; turns: boolean } {
  const widths: Record<string, number> = {};
  for (const one of columns) widths[one.id] = one.wish ?? one.spec.def;
  const left = () => inner - columns.reduce((sum, one) => sum + widths[one.id]!, 0);
  for (const one of columns) if (left() < fillMin && widths[one.id]! > one.spec.def) widths[one.id] = Math.max(one.spec.def, widths[one.id]! - (fillMin - left()));
  for (const one of columns) if (left() < fillMin) widths[one.id] = Math.max(one.spec.min, widths[one.id]! - (fillMin - left()));
  const turns = left() < fillMin;
  return { widths, fill: Math.max(0, left()), turns };
}
