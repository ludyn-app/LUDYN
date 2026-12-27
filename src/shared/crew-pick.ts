// The crew pick on a request slip: a member marks the option it recommends by ending its label with "（建議）" or
// "(Recommended)". Only those two endings count, and a question has a crew pick only when exactly one of its options
// carries one; with more than one the question has none (it is not sent back). The screen shows the label without the
// ending, with a "Crew pick" tag; the answer that goes back to the CLI is the option's own label, ending and all.

import type { SheetQuestion } from './api-types.ts';

const ENDINGS = ['（建議）', '(Recommended)'];

function endingOf(label: string): string | null {
  const trimmed = label.trimEnd();
  return ENDINGS.find((ending) => trimmed.endsWith(ending)) ?? null;
}

/** The label as the screen shows it: the crew pick ending taken off (and the space before it). */
export function shownLabel(label: string): string {
  const ending = endingOf(label);
  if (!ending) return label;
  const bare = label.trimEnd().slice(0, -ending.length).trimEnd();
  return bare === '' ? label : bare;
}

/** The index of the question's crew pick, or null when no option or more than one carries the ending. */
export function crewPickOf(question: Pick<SheetQuestion, 'options'>): number | null {
  const marked = question.options.flatMap((option, index) => (endingOf(option.label) && shownLabel(option.label) !== option.label ? [index] : []));
  return marked.length === 1 ? marked[0]! : null;
}

/** An answer as the screen shows it: each chosen label without its crew pick ending (answers join labels with ", "). */
export function shownAnswer(answer: string): string {
  return answer.replace(/\s*(?:（建議）|\(Recommended\))(?=, |$)/g, '');
}
