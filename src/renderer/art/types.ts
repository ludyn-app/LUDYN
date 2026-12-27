// What core gives for art references (src/core/art/art.ts).

export type ArtLicense = 'unknown' | 'own' | 'cc0' | 'ccby' | 'ccbysa' | 'ccbync' | 'bought' | 'custom';
export const ART_LICENSES: readonly ArtLicense[] = ['unknown', 'own', 'cc0', 'ccby', 'ccbysa', 'ccbync', 'bought', 'custom'];

export interface ArtBoard {
  id: string;
  projectId: string;
  name: string;
  chosen: string | null;
  position: number;
  /** Fourth version, part two (choice 5): the view last used on this board. */
  view: 'cards' | 'board';
  boardIntroSeen: boolean;
}

/** A member's suggestion beside one thing on the whiteboard. */
export interface BoardNote {
  id: string;
  boardId: string;
  memberId: string;
  memberName: string;
  anchor: string;
  text: string;
  createdAt: string;
}

/** The whiteboard as core keeps it: the drawing's elements only (no picture data), the view, members' open notes. */
export interface BoardScene {
  boardId: string;
  revision: number;
  elements: Array<Record<string, unknown>>;
  appState: { scrollX?: number; scrollY?: number; zoom?: { value: number } };
  fresh: boolean;
  notes: BoardNote[];
}

export interface ArtRef {
  id: string;
  boardId: string;
  directionId: string | null;
  kind: 'image' | 'link' | 'model';
  file: string | null;
  origin: 'computer' | 'web';
  url: string;
  site: string;
  author: string;
  license: ArtLicense;
  licenseNote: string;
  usable: boolean;
  take: string;
  addedAt: string;
  addedBy: string;
  /** A 3D reference's saved angle, or null. */
  angleFile: string | null;
  /** A Sketchfab work's ID when this link is shown with Sketchfab's own embed viewer (batch 3), else null. */
  embedUid: string | null;
  /** The site is treated as not agreeing to AI use (ArtStation, DeviantArt). */
  noAi: boolean;
  /** The page itself said no AI use when the user pinned it (second version): the card says 不同意 AI 使用. */
  noAiPage: boolean;
  /** Fourth version: 'clipboard' for a pasted one, else ''. */
  via: '' | 'clipboard' | 'browser';
  /** Which browser's extension sent it, else ''. */
  viaBrowser: '' | 'Chrome' | 'Edge';
  /** The picture's own address when the clipboard carried it beside the page's. */
  pictureUrl: string;
  /** The page title when the clipboard carried it. */
  pageTitle: string;
  /** Pasted with no address: 來源不明 and a reminder until one is added. */
  sourceUnknown: boolean;
  /** Marks on the picture (2.3). */
  marks: import('../../shared/art-marks.ts').ArtMark[];
  /** The number the next mark gets (never reused). */
  markNext: number;
  marksRevision: number;
}

/** A member's suggestion waiting beside a board (second version; core src/core/art/art.ts). */
export interface ArtSuggestion {
  id: string;
  boardId: string;
  memberId: string;
  memberName: string;
  questId: string | null;
  questTitle: string | null;
  url: string;
  site: string;
  author: string;
  license: ArtLicense;
  why: string;
  readSites: string[];
  state: 'waiting' | 'taken' | 'refused';
  createdAt: string;
  decidedAt: string | null;
  refId: string | null;
}

export interface ArtBoardView {
  board: ArtBoard;
  directions: Array<{ id: string; letter: string }>;
  refs: ArtRef[];
}

// ---- the style book (third version; src/core/art/style-book.ts and style-content.ts) ----

export type StyleMark = 'same' | 'changed' | 'added' | 'removed';
export interface StyleContent {
  colours: Array<{ hex: string; label: string }>;
  keywords: string[];
  dos: Array<{ text: string; refId: string | null }>;
  donts: Array<{ text: string; refId: string | null }>;
  takes: Array<{ refId: string; text: string }>;
}
export interface StyleDiff {
  colours: Array<{ hex: string; label: string; mark: StyleMark; was?: string }>;
  keywords: Array<{ text: string; mark: StyleMark }>;
  dos: Array<{ text: string; refId: string | null; mark: StyleMark }>;
  donts: Array<{ text: string; refId: string | null; mark: StyleMark }>;
  takes: Array<{ refId: string; text: string; mark: StyleMark; was?: string }>;
  counts: { changed: number; added: number; removed: number };
}
export interface StyleVersion {
  id: string;
  number: number;
  state: 'drafting' | 'draft' | 'live' | 'old' | 'sent_back';
  memberId: string | null;
  memberName: string;
  questId: string | null;
  takenAt: string | null;
  given: { direction: string; refs: Array<{ id: string; name: string; take: string }>; noAi: number; colours: string[] };
  content: StyleContent | null;
  counts: StyleDiff['counts'] | null;
  /** Fourth version: which mark a do or don't's reference is cited at, keyed "do:0"; absent: the whole picture. */
  citeMarks: Record<string, number>;
}
export interface StyleBookView {
  boardId: string;
  live: StyleVersion | null;
  draft: (StyleVersion & { diff: StyleDiff; against: number | null; flagged: string[]; citing: number }) | null;
  drafting: StyleVersion | null;
  versions: StyleVersion[];
  lessonId: string | null;
}
/** An open quest citing an older version than the one in effect. */
export interface StyleCitation {
  questId: string;
  boardId: string;
  boardName: string;
  cited: number;
  live: number;
  changed: Array<'colours' | 'keywords' | 'dos' | 'donts' | 'takes'>;
}
export interface StyleBookAsk {
  direction: string | null;
  given: { direction: string; refs: Array<{ id: string; name: string; take: string }>; noAi: number };
  members: Array<{ id: string; name: string; usable: boolean }>;
  defaultMemberId: string | null;
  busy: boolean;
}
