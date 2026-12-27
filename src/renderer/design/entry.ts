// The way into the game design doc and the art references: 企劃室 on the rail, with the two tabs 企劃書 and 美術參考. The
// bench's bar (A) and the top-bar sticker (B) are gone, and so is the switch between them (build 企劃室 directly).

export type PlanningTab = 'doc' | 'numbers' | 'art' | 'text' | 'store' | 'gdd';
/** What the 企劃書 tab shows: the doc's page, the start form, the first-open page, or the card when there is no doc. */
export type DocView = 'page' | 'start' | 'first' | 'empty';

/**
 * What the 企劃書 tab shows by itself: the page when the doc is there and confirmed on this computer, otherwise the card
 * (no doc yet: 開一份企劃書; a doc in the folder not confirmed here: 用它, which opens the first-open page).
 */
export function docViewOf(overview: { exists: boolean; confirmed?: boolean } | null): 'page' | 'empty' {
  return overview?.exists && overview.confirmed ? 'page' : 'empty';
}

/**
 * The design doc's page and forms take the whole width, no crew column (unchanged). The card and the art references
 * keep the crew column, as the art references did on the bench.
 */
export function planningWide(tab: PlanningTab, view: DocView): boolean {
  return (tab === 'doc' && view !== 'empty') || tab === 'numbers' || tab === 'text' || tab === 'gdd';
}

/** The open questions on 企劃室's rail item and the 企劃書 tab: 0 without a confirmed doc. */
export function openQuestions(overview: { exists: boolean; confirmed?: boolean; chapters?: ReadonlyArray<{ state: string; openItems: number }> } | null): number {
  return overview?.exists && overview.confirmed ? barCounts(overview.chapters ?? []).q : 0;
}

/** The bar's summary numbers: chapters, chapters ready to build, open questions. */
export function barCounts(chapters: ReadonlyArray<{ state: string; openItems: number }>): { n: number; r: number; q: number } {
  return { n: chapters.length, r: chapters.filter((chapter) => chapter.state === 'ready').length, q: chapters.reduce((sum, chapter) => sum + chapter.openItems, 0) };
}

/** The folder relative to the project folder, as core takes it; null when it is not inside the project. */
export function folderInside(projectFolder: string, picked: string): string | null {
  const norm = (value: string) => value.replace(/[\\/]+/g, '/').replace(/\/$/, '');
  const base = norm(projectFolder);
  const chosen = norm(picked);
  if (chosen.toLowerCase() === base.toLowerCase()) return null;
  if (!chosen.toLowerCase().startsWith(`${base.toLowerCase()}/`)) return null;
  const rest = chosen.slice(base.length + 1);
  return rest === '' || rest.split('/').some((part) => part === '..') ? null : rest;
}

/** The files Create makes: the ticked chapters and README.md. */
export const filesToCreate = (ticked: number) => ticked + 1;
