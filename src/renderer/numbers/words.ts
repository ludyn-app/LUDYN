import { offBy, percentText, tidyNumber, verdictOf, type GoalEstimate, type SimChange, type SimGoal, type SimProblem, type SimSummary } from '../../shared/simulation.ts';
import { getLocale, t, type MessageKey } from '../i18n.ts';

// Sentences about numbers, the same on the numbers page, the desk and a quest's page.

export const listed = (parts: string[]) => parts.join(getLocale() === 'en' ? ', ' : '、');
export const amount = (value: number, unit: string) => `${tidyNumber(value)} ${unit}`.trim();

/** "5 (4 to 6)": a goal as the user typed it. */
export function goalText(goal: Pick<SimGoal, 'value' | 'low' | 'high'>): string {
  const { value, low, high } = goal;
  if (low !== null && high !== null) return t('say.numbers.goalBetween', { value, low, high });
  if (low !== null) return t('say.numbers.goalAtLeast', { value, low });
  if (high !== null) return t('say.numbers.goalAtMost', { value, high });
  return String(value);
}

/** "✓ Within range": always words and a sign, never colour alone. '' for a goal with no range. */
export function verdictText(value: number, goal: Pick<SimGoal, 'low' | 'high'>): string {
  const verdict = verdictOf(value, goal);
  return verdict === 'none' ? '' : t(`say.numbers.verdict.${verdict}` as MessageKey);
}

export function offText(value: number, base: number, unit: string): string {
  const off = offBy(value, base);
  if (off !== null) return percentText(off);
  const gap = value - base;
  return `${gap > 0 ? '+' : gap < 0 ? '−' : ''}${amount(Math.abs(gap), unit)}`;
}

export const spreadText = (result: Pick<SimSummary, 'p10' | 'p90' | 'varies'>, unit: string) =>
  result.varies ? t('say.numbers.eightInTen', { low: tidyNumber(result.p10), high: tidyNumber(result.p90), unit }) : t('say.numbers.alwaysSame');

export const changeText = (change: SimChange) => `${change.label} ${change.before ?? '—'} → ${change.after ?? '—'}${change.unit ? ` ${change.unit}` : ''}`;

const TIME = /^(分鐘?|秒鐘?|小時|天|min(ute)?s?|s(ec(ond)?s?)?|h(ours?)?|days?)$/i;

/** Where the actual lies among what was simulated; '' without a spread. */
export function amongText(actual: number, estimate: Pick<GoalEstimate, 'low' | 'high'>, unit: string): string {
  if (estimate.low === null || estimate.high === null || estimate.low === estimate.high) return '';
  const time = TIME.test(unit) ? 'Time' : '';
  if (actual > estimate.high) return t(`say.numbers.aboveMost${time}` as MessageKey);
  if (actual < estimate.low) return t(`say.numbers.belowMost${time}` as MessageKey);
  return t('say.numbers.amongUsual');
}

export function problemText(problem: SimProblem): string {
  const values = { detail: problem.detail, line: problem.line ?? 0, run: problem.run ?? 0, output: problem.output ?? '' };
  const base = t(`say.numbers.problem.${problem.code}` as MessageKey, values);
  return problem.line ? `${base}${t('say.numbers.problemLine', values)}` : base;
}
