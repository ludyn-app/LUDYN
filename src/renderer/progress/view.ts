import { STANDINGS, type NextRule, type NextStep, type ProjectProgress, type QuestStanding } from '../../shared/progress.ts';

// How the progress page folds what core gave it. No words here.

/** How many lines of "what to do next" are shown before 還有 N 項. */
export const STEPS_SHOWN = 5;
/** More than this many steps of one rule become one line that opens. */
const SAME_RULE = 3;
/** Up to this many quests, a stamp card of large cells; then small ones; then only the numbers. */
const LARGE_CELLS = 12;
const MOST_CELLS = 120;

export type StepLine = { rule: NextRule; steps: NextStep[] };

/**
 * The first step by itself, then one line per step; many of one rule are one line. Each thing on the desk is dealt with
 * in its own way, so those stay apart.
 */
export function stepLines(items: readonly NextStep[]): { first: NextStep | null; rest: StepLine[] } {
  const [first, ...others] = items;
  const rest: StepLine[] = [];
  for (const step of others) {
    const same = others.filter((one) => one.rule === step.rule);
    if (step.rule === 'desk_item' || same.length <= SAME_RULE) rest.push({ rule: step.rule, steps: [step] });
    else if (same[0] === step) rest.push({ rule: step.rule, steps: same });
  }
  return { first: first ?? null, rest };
}

/** The stamp card: one cell for each quest, the accepted ones first. */
export function stampCard(counted: ProjectProgress['counted']): { size: 'large' | 'small'; cells: QuestStanding[] } | null {
  if (counted.total === 0 || counted.total > MOST_CELLS) return null;
  return { size: counted.total > LARGE_CELLS ? 'small' : 'large', cells: STANDINGS.flatMap((standing) => Array<QuestStanding>(counted.byStanding[standing]).fill(standing)) };
}
