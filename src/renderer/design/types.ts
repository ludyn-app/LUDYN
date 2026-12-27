// What the window reads of the game design doc (docs/api/design-doc.md).

export type ChapterState = 'not_written' | 'draft' | 'questions_open' | 'ready';

export interface DesignChapterRow {
  chapterId: string;
  file: string;
  title: string;
  revision: number;
  state: ChapterState;
  openItems: number;
  numbers: boolean;
  /** A chapter for market data; left out when it is not. */
  market?: boolean;
  disk:'same' | 'changed' | 'missing';
  conflict?: boolean;
  /** A member's redraft waits for the user on this chapter. */
  redraftWaiting?: boolean;
  /** Which one waits: written again, it is another. */
  redraftId?: string;
}

/** What GET /design-redrafts/:redraftId gives. */
export interface RedraftRead {
  text: string;
  instructionLike: string[];
  threeWay: { baseRevision: number; currentRevision: number; base: string; current: string; redraft: string } | null;
  redoSentForCurrent: boolean;
  reopenBlocked: 'not_reopenable' | 'chapter_not_found' | 'chapter_changed_since' | 'another_redraft_waiting' | null;
  chapterId: string;
  memberId: string;
  memberName: string;
  state: 'waiting' | 'accepted' | 'edited_then_accepted' | 'not_taken' | 'replaced' | string;
  why: string;
  math: { target?: string; formula?: string; simulation?: { command: string; result: string; files: string[]; run?: string } } | null;
  basedOn: Array<{ questionId: string; number: number; question: string; state: string; answer: string | null }>;
  changes: Array<{ kind: 'replace' | 'add'; heading: string | null }>;
  diff: Array<{ op: 'same' | 'add' | 'del'; line: string }> | null;
  threeWayShown: { base: string; current: string; redraft: string; changedInCurrent: number[]; changedInRedraft: number[] } | null;
}

export type DesignOverview =
  | { exists: false }
  | {
      exists: true;
      folder: string;
      confirmed: boolean;
      title?: string;
      targetPlayTime?: string | null;
      order?: string[];
      notListed?: string[];
      chapters: DesignChapterRow[];
      files?: Array<{ file: string; conflict: boolean }>;
      earlierFolders?: Array<{ folder: string; frontMatterAdded: string[] }>;
    };

export interface TemplateChapter {
  title: string;
  numbers: boolean;
  market?: boolean;
  hint?: string;
}

export interface DesignTemplate {
  id: string;
  name: string;
  chapters: TemplateChapter[];
  updatedAt: string;
}

export interface StartingChapter {
  title: { 'zh-TW': string; en: string };
  ticked: boolean;
  numbers: boolean;
  market?: boolean;
  hint: { 'zh-TW': string; en?: string };
}

export interface DesignTemplates {
  mine: DesignTemplate[];
  starting: StartingChapter[];
}

export interface FolderState {
  folder: string;
  state: 'free' | 'readme' | 'doc';
  chapters: number;
}
