import type { HandoverPicture, QuestWithTrail } from '../shared/api-types.ts';

// The pictures a quest was turned in with: the rules the screens follow, kept apart from the components so they can
// be checked without a window.

/** Thumbnails per row on the turn-in card and the trail: two rows of four show all eight without scrolling. */
export const THUMBS_PER_ROW = 4;

/** The pictures of one turn-in (the stamp they came with). */
export function picturesOfStamp(pictures: HandoverPicture[], stampNumber: number): HandoverPicture[] {
  return pictures.filter((picture) => picture.stampNumber === stampNumber).sort((a, b) => a.number - b.number);
}

/** The pictures of the latest turn-in: what the turn-in card on 我的桌面 shows. */
export function picturesOfLatestTurnIn(pictures: HandoverPicture[]): HandoverPicture[] {
  if (pictures.length === 0) return [];
  const latest = Math.max(...pictures.map((picture) => picture.stampNumber));
  return picturesOfStamp(pictures, latest);
}

/**
 * The files of a turn-in as a list says them. A picture LUDYN took itself lies in its own folder, so its path tells the
 * user nothing: it is 1, 2, … in the order listed. Only what LUDYN knows it took (`engine.by`) counts, never a path that
 * looks like it.
 */
export function listedFiles(files: readonly string[], pictures: readonly HandoverPicture[]): Array<{ file: string; shot: number | null }> {
  const taken = new Set(pictures.filter((picture) => picture.engine?.by === 'ludyn').map((picture) => picture.source));
  let shots = 0;
  return files.map((file) => ({ file, shot: taken.has(file) ? ++shots : null }));
}

/**
 * The waiver is offered only in the quest's detail in 差事簿 (never on a member's pane), while the quest is open,
 * once. It reads the state LUDYN keeps, never a sentence on the trail.
 */
export function canWaivePicture(quest: Pick<QuestWithTrail, 'acceptedAt' | 'picture'>): boolean {
  return quest.acceptedAt === null && !quest.picture.waived;
}

/** After a refusal for a missing picture the waiver is shown open at once; otherwise it waits in the detail's "⋯". */
export const waiverShownOpen = (quest: Pick<QuestWithTrail, 'picture'>): boolean => quest.picture.refusedForPicture;

/** The large view only closes and changes picture: Esc closes; the arrow keys go to the previous or next one. */
export function viewerKey(key: string, index: number, count: number): { close: true } | { index: number } | null {
  if (key === 'Escape') return { close: true };
  if (count <= 1) return null;
  if (key === 'ArrowRight') return { index: (index + 1) % count };
  if (key === 'ArrowLeft') return { index: (index - 1 + count) % count };
  return null;
}

/** The margin the large view keeps around the picture, on each side (the viewer's padding). */
export const VIEWER_MARGIN = 24;

/**
 * The size of a picture in the large view: its own proportions, made as large as the space allows, never cut and never
 * stretched; a small picture is enlarged, a larger one shrunk.
 */
export function fitInto(width: number, height: number, spaceWidth: number, spaceHeight: number): { width: number; height: number } {
  if (!(width > 0 && height > 0 && spaceWidth > 0 && spaceHeight > 0)) return { width: 0, height: 0 };
  const scale = Math.min(spaceWidth / width, spaceHeight / height);
  return { width: Math.min(Math.round(width * scale), Math.floor(spaceWidth)), height: Math.min(Math.round(height * scale), Math.floor(spaceHeight)) };
}
