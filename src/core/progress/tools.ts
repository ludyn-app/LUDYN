import english from '../../renderer/locales/en.json' with { type: 'json' };
import chinese from '../../renderer/locales/zh-TW.json' with { type: 'json' };
import { fill } from '../../renderer/fill.ts';
import { wordsOfStep } from '../../shared/next-words.ts';
import type { NextStep, NextSteps, ProgressQuest, ProjectProgress } from '../../shared/progress.ts';
import { whenIn } from '../../shared/when.ts';
import { notFound } from '../errors.ts';

// The producer's two tools (names, texts and answers): how far the member's own project is and what the user should
// do next. Both only read; nothing here opens, hands over or skips.

export const PRODUCER_TOOLS: readonly string[] = ['project_progress', 'next_steps'];
/** The role whose members have them, and custom roles adjusted from it. */
export const PRODUCER_ROLE = 'producer';

type Language = 'zh-TW' | 'en';
const LOCALES: Record<Language, Record<string, string>> = { 'zh-TW': chinese, en: english };

export interface ProducerToolDeps {
  projectOf(memberId: string): string | undefined;
  languageOf(memberId: string): Language;
  progress(projectId: string): ProjectProgress;
  next(projectId: string): Promise<NextSteps>;
  now?(): number;
}

const questView = (quest: ProgressQuest) => ({
  quest_id: quest.questId,
  title: quest.title,
  standing: quest.standing,
  holder: quest.holder?.name ?? null,
  waits_for: quest.waitsFor,
  since: quest.since,
  sent_back_note: quest.sentBackNote,
  parts: quest.parts,
  ...(quest.partOf === null ? {} : { part_of: quest.partOf }),
});
/** Quests taken in are a number only: their titles would make the answer long. */
const questsView = (quests: readonly ProgressQuest[]) => {
  const open = quests.filter((quest) => quest.standing !== 'accepted');
  return { accepted: quests.length - open.length, open: open.map(questView) };
};

export function progressView(view: ProjectProgress) {
  return {
    counted: { total: view.counted.total, by_standing: view.counted.byStanding, percent: view.counted.percent },
    preparing: view.preparing,
    has_design_doc: view.hasDoc,
    design_doc_problem: view.docProblem,
    chapters: view.chapters.map((chapter) => ({
      chapter_id: chapter.chapterId,
      title: chapter.title,
      state: chapter.state,
      open_items: chapter.openItems,
      redraft_waiting: chapter.redraftWaiting,
      notes_in_drawer: chapter.inDrawer,
      on_work_board: chapter.onBoard,
      quests_dropped: chapter.dropped,
      no_quest_needed: chapter.noQuestNeeded,
      quests: questsView(chapter.quests),
    })),
    without_chapter: questsView(view.unlinked),
    stuck: view.stuck.map(questView),
    members_asking: view.membersAsking,
    milestones: view.milestones.map((one) => ({ name: one.name, reached_at: one.reachedAt, quests_left: one.questsLeft, chapters_left: one.chaptersLeft })),
    this_computer_only: view.thisComputerOnly,
  };
}

/** One step with the sentences the progress page shows for it. */
export function stepView(step: NextStep, language: Language, now: number) {
  const [what, why] = wordsOfStep(step);
  const at = step.facts['at'];
  const facts = typeof at === 'string' ? { ...step.facts, when: whenIn(new Date(at), new Date(now), language) } : step.facts;
  const say = (key: string) => fill(LOCALES[language][key] ?? key, facts);
  return { rule: step.rule, text: say(what), why: say(why), in_next_milestone: step.inNextMilestone };
}

export function producerTools(deps: ProducerToolDeps) {
  const own = (memberId: string): string => {
    const projectId = deps.projectOf(memberId);
    if (projectId === undefined) throw notFound('project_not_found', 'You are not in a project.');
    return projectId;
  };
  const inputSchema = { type: 'object', properties: {} };
  return [
    {
      name: 'project_progress',
      description:
        'See how far this project is: the quests opened from each chapter of the design doc, whose hands they are in, which ⟦user⟧ has accepted and where things are stuck. LUDYN works the numbers out from its quest records: report them as they are, do not estimate your own.',
      inputSchema,
      run: (memberId: string) => progressView(deps.progress(own(memberId))),
    },
    {
      name: 'next_steps',
      description:
        'See what ⟦user⟧ should do now, in order; the first is the one to do first. This is ⟦user⟧\'s list: you may explain it to ⟦user⟧, but do not decide for them and do not hand out work because of it.',
      inputSchema,
      run: async (memberId: string) => {
        const { items, skipped, chaptersWithoutWork, inProgress } = await deps.next(own(memberId));
        const now = (deps.now ?? Date.now)();
        return { steps: items.map((step) => stepView(step, deps.languageOf(memberId), now)), skipped_by_boss: skipped, chapters_without_work: chaptersWithoutWork.map((chapter) => chapter.title), in_progress: inProgress };
      },
    },
  ];
}
