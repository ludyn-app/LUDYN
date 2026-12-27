// How far a project is, and what to do next. Core gives codes and facts; the window writes the sentences from its
// locale files.

export type QuestStanding = 'accepted' | 'unclaimed' | 'waits_for_you' | 'sent_back' | 'in_progress';

export const STANDINGS: readonly QuestStanding[] = ['accepted', 'waits_for_you', 'sent_back', 'unclaimed', 'in_progress'];

export interface ProgressPerson {
  /** null: a service member, or one who left. */
  memberId: string | null;
  name: string;
}

export interface ProgressQuest {
  questId: string;
  title: string;
  standing: QuestStanding;
  /** Who has it now; a service member has a name and no memberId. Null: nobody but the user. */
  holder: ProgressPerson | null;
  /** waits_for_you: what the user is asked to do; null for every other standing. */
  waitsFor: 'accept' | 'let_through' | 'reply' | null;
  /** The member it came to the user's desk from (also one who left). */
  from: ProgressPerson | null;
  /** Its open item on the user's desk. */
  deskItemId: string | null;
  /** When it came to stand like this. */
  since: string;
  /** Why it was sent back, until it is handed in again: also while it is being done again (`in_progress`). */
  sentBackNote: string | null;
  parts: { out: number; back: number };
  /** Only for a part (listed only among the stuck ones): the title of the quest it belongs to. */
  partOf: string | null;
  /** Getting ready for the work (questions on the doc, a style book, shop text): not in the count. */
  preparing: boolean;
}

export type ProgressChapterState = 'not_written' | 'draft' | 'questions_open' | 'ready' | 'deleted';

export interface ProgressChapter {
  chapterId: string;
  title: string;
  state: ProgressChapterState;
  openItems: number;
  redraftWaiting: boolean;
  quests: ProgressQuest[];
  /** Notes from this chapter still in a drawer: not quests yet. */
  inDrawer: number;
  /** Notes from this chapter that were put on the work board and not handed out yet. */
  onBoard: number;
  /** Quests from it the user decided not to do: in no other number here. */
  dropped: number;
  /** The user said this chapter needs no quest of its own. */
  noQuestNeeded: boolean;
}

export interface ProjectMilestone {
  id: string;
  name: string;
  /** What the user picked: a chapter stands for every quest opened from it, now and later. */
  chapterIds: string[];
  questIds: string[];
  /** When the last of it was taken in; null while something is left. */
  reachedAt: string | null;
  /** Quests not taken in yet, and chapters nothing was opened from. */
  questsLeft: string[];
  chaptersLeft: string[];
}

export interface ProjectProgress {
  counted: {
    total: number;
    byStanding: Record<QuestStanding, number>;
    /** Rounded down, so 100 means all of them; null with nothing to count. */
    percent: number | null;
  };
  /** Quests that only get the work ready: left out of the count, said as a number. */
  preparing: number;
  /** Whether there is a design doc. */
  hasDoc: boolean;
  /** The doc's folder cannot be read now; the chapters are then as LUDYN last kept them. */
  docProblem: 'unreadable' | null;
  chapters: ProgressChapter[];
  unlinked: ProgressQuest[];
  stuck: ProgressQuest[];
  /** In the user's order; the next one is the first not reached. */
  milestones: ProjectMilestone[];
  /** Members stopped on a question right now. */
  membersAsking: number;
  /** Connected to teammates: quests are not shared, so this is this computer's part. */
  thisComputerOnly: boolean;
}

/** The rules of "what to do next", in the order they are listed. */
export const NEXT_RULES = [
  'desk_item',
  'member_asks',
  'open_design_doc',
  'write_first_chapter',
  'set_art_style',
  'invite_member',
  'doc_changed',
  'unclaimed_quest',
  'work_freed',
  'chapter_without_quest',
  'chapter_questions',
  'chapter_not_ready',
  'try_the_game',
  'build_game',
  'commit_work',
  'store_items',
  'keep_lessons',
] as const;
export type NextRule = (typeof NEXT_RULES)[number];

/** Steps not every game needs: the user may put them away for a project. Besides these only a single chapter can be put away. */
export const SKIPPABLE_RULES: readonly NextRule[] = ['set_art_style', 'try_the_game', 'build_game', 'store_items'];

/** Where a step is dealt with. Every page here is one the window can go to. */
export type NextTarget =
  | { page: 'desk'; itemId: string | null }
  | { page: 'quests'; questId: string }
  | { page: 'progress'; workId: string }
  | { page: 'planning'; tab: 'doc'; chapterId: string | null }
  | { page: 'planning'; tab: 'art'; boardId: string | null }
  | { page: 'planning'; tab: 'store' }
  | { page: 'invite' }
  | { page: 'play' }
  | { page: 'runSheet'; entryId: string | null }
  | { page: 'git' }
  | { page: 'shelf' };

export interface NextStep {
  rule: NextRule;
  /** Which sentence of the rule, where it has several (the kind of desk item, how far the art style is). */
  variant: string;
  /** What the sentence is filled with: names, titles, numbers, and `at` (a time). */
  facts: Record<string, string | number>;
  target: NextTarget;
  inNextMilestone: boolean;
  /** Can be put away: the rule for this project, or with chapter_without_quest the one chapter. */
  skippable: boolean;
}

export interface NextSteps {
  items: NextStep[];
  /** Steps the user put away for this project. */
  skipped: NextRule[];
  /** Chapters the user said need no quest, while nothing was opened from them. */
  chaptersWithoutWork: Array<{ chapterId: string; title: string }>;
  /** Quests being worked on now, for when there is nothing to do. */
  inProgress: number;
}
