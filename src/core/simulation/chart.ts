import type { SimCompare, SimRun, SimSummary } from '../../shared/simulation.ts';
import { percentText, offBy, tidyNumber, verdictOf } from '../../shared/simulation.ts';
import { chartSvg, type ChartPart, type RulerRow } from '../../shared/number-ruler.ts';

// The picture LUDYN makes of a run: a member lists it in files when turning in, so it stands by itself, with what was
// assumed under it.

const PARTS_MAX = 4;
const WORDS = {
  'zh-TW': {
    goal: '目標', before: '改之前', now: '這次', to: '到', within: '✓ 在範圍內', high: '↑ 偏高', low: '↓ 偏低', none: '', colon: '：', list: '、',
    off: (text: string) => `對目標 ${text}`,
    share: (n: number) => `依照這些假設，${n}% 落在目標範圍內`,
    changed: '改了', model: '模擬檔本身也改過，差異不全是數值造成的',
    bar: '橫條是十次有八次落在的範圍，直線是中位數。', plays: (n: string) => `LUDYN 跑了 ${n} 次`, assumed: '假設', same: '每次都一樣',
  },
  en: {
    goal: 'Goal', before: 'Before', now: 'Now', to: 'to', within: '✓ Within range', high: '↑ High', low: '↓ Low', none: '', colon: ': ', list: ', ',
    off: (text: string) => `${text} against the goal`,
    share: (n: number) => `Under these assumptions, ${n}% fall within the goal's range`,
    changed: 'Changed', model: 'The file changed too: not all of the difference comes from the numbers',
    bar: 'The bar is where eight in ten plays fall; the upright line is the median.', plays: (n: string) => `Played ${n} times by LUDYN`, assumed: 'Assumed', same: 'always the same',
  },
} as const;

const cut = (text: string, most: number) => ([...text].length > most ? `${[...text].slice(0, most - 1).join('')}…` : text);

export function runChart(run: SimRun, compare: SimCompare | null, language: 'zh-TW' | 'en'): { svg: string; width: number; height: number } {
  const say = WORDS[language];
  const definition = run.definition!;
  const range = (low: number | null, high: number | null) => (low !== null && high !== null ? `${tidyNumber(low)} ${say.to} ${tidyNumber(high)}` : low !== null ? `≥ ${tidyNumber(low)}` : high !== null ? `≤ ${tidyNumber(high)}` : '');
  const outputs = [...definition.outputs].sort((a, b) => Number(b.key in run.goals) - Number(a.key in run.goals)).slice(0, PARTS_MAX);
  const parts: ChartPart[] = outputs.map((output) => {
    const now = run.results[output.key]!;
    const goal = run.goals[output.key];
    const before = compare?.outputs.find((one) => one.key === output.key)?.before;
    const rows: RulerRow[] = [];
    const bar = (kind: 'before' | 'now', result: SimSummary) => rows.push({ kind, label: say[kind], text: `${tidyNumber(result.median)}`, result });
    if (goal) rows.push({ kind: 'goal', label: say.goal, text: `${tidyNumber(goal.value)}${goal.low !== null || goal.high !== null ? ` (${range(goal.low, goal.high)})` : ''}`, goal });
    if (before) bar('before', before);
    bar('now', now);
    const off = goal ? offBy(now.median, goal.value) : null;
    const lines = [
      [goal ? say[verdictOf(now.median, goal)] : '', off !== null ? say.off(percentText(off)) : '', now.varies ? `${range(now.p10, now.p90)} ${output.unit}` : say.same].filter(Boolean).join('　'),
      ...(now.inGoal !== null && now.varies ? [say.share(Math.round(now.inGoal * 100))] : []),
    ];
    return { title: goal?.title ?? output.label, unit: output.unit, rows, lines };
  });
  const changed = compare?.changed ?? [];
  const foot = [
    ...(changed.length > 0 ? [cut(`${say.changed}${say.colon}${changed.map((one) => `${one.label} ${one.before ?? '—'} → ${one.after ?? '—'}`).join(say.list)}`, 80)] : []),
    ...(compare?.modelChanged ? [say.model] : []),
    cut(`${say.assumed}${say.colon}${definition.assumptions.map((one) => `${one.label}${one.value === null ? '' : ` ${one.value}${one.unit}`}`).join(say.list)}`, 80),
    say.bar,
    `${say.plays(run.runs.toLocaleString('en-US'))}　${run.id}`,
  ];
  return chartSvg(definition.name, parts, foot);
}
