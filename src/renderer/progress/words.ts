import { wordsOfStep } from '../../shared/next-words.ts';
import type { NextRule, NextStep, ProgressQuest, QuestStanding } from '../../shared/progress.ts';
import { whenOf } from '../design/ChapterHistory.tsx';
import { t, type MessageKey } from '../i18n.ts';

// The sentences of the progress page: core gives a rule, a variant and facts.

export function stepWords(step: NextStep, now: number): { what: string; why: string; go: string } {
  const [what, why, go] = wordsOfStep(step);
  const at = step.facts['at'];
  const facts = typeof at === 'string' ? { ...step.facts, when: whenOf(new Date(at), new Date(now)) } : step.facts;
  return { what: t(what, facts), why: t(why, facts), go: t(go) };
}

/** The rules that can have many steps at once, as one line. */
const MANY: Partial<Record<NextRule, MessageKey>> = {
  member_asks: 'name.next.many.memberAsks',
  doc_changed: 'name.next.many.docChanged',
  unclaimed_quest: 'name.next.many.unclaimed',
  work_freed: 'name.next.many.workFreed',
  chapter_without_quest: 'name.next.many.noQuest',
  chapter_questions: 'name.next.many.questions',
  chapter_not_ready: 'name.next.many.notReady',
};
export const manyWords = (rule: NextRule, steps: readonly NextStep[]): { what: string; why: string } => ({
  what: t(MANY[rule] ?? 'name.next.many.other', { n: steps.length }),
  why: steps.map((step) => String(step.facts[rule.startsWith('chapter_') ? 'chapter' : rule === 'member_asks' ? 'name' : 'title'] ?? '')).join(t('say.listSeparator')),
});

/** The name of a step that was put away: the rule's, not one of its sentences. */
export const skippedName = (rule: NextRule): string => t(rule === 'set_art_style' ? 'name.next.skipped.art' : rule === 'store_items' ? 'name.next.skipped.store' : rule === 'build_game' ? 'name.next.skipped.build' : 'do.next.tryGame');

/** Each standing's own sign, so it is never told by colour alone. */
export const SIGN: Record<QuestStanding, string> = { accepted: '✓', waits_for_you: '！', sent_back: '↩', unclaimed: '？', in_progress: '' };
export const STANDING_NAME: Record<QuestStanding, MessageKey> = {
  accepted: 'state.progress.accepted',
  waits_for_you: 'state.progress.waits',
  sent_back: 'state.progress.sentBack',
  unclaimed: 'state.progress.unclaimed',
  in_progress: 'state.progress.inProgress',
};
const WAITS_NAME: Record<NonNullable<ProgressQuest['waitsFor']>, MessageKey> = {
  accept: 'state.progress.waitsAccept',
  let_through: 'state.progress.waitsLetThrough',
  reply: 'state.progress.waitsReply',
};
/** The words on a quest's own line: waiting says for what. */
export const standingWords = (quest: ProgressQuest): string => t(quest.waitsFor ? WAITS_NAME[quest.waitsFor] : STANDING_NAME[quest.standing]);
