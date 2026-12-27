import { unprocessable } from '../errors.ts';
import { percentText, offBy, tidyNumber, verdictOf, type SimCompare, type SimRun } from '../../shared/simulation.ts';
import { EXAMPLE } from './example.ts';
import { DEFAULT_RUNS, problemSentence, RUNS_MAX, type Numbers } from './numbers.ts';

// run_simulation: a member's way to have LUDYN play a simulation file. The description stays short; called with nothing
// it answers with the format and a file that works.

/** What a member is told about the file's format. */
export const FORMAT = [
  'A simulation is one .js file in the project (at most 256 KB, no import) that calls simulation({ name, inputs, assumptions, outputs, run }) once.',
  'inputs (1 to 20): the numbers you propose. Each has label, unit, value.',
  'assumptions (1 to 20, at least one): everything you guessed. Each has label, unit, value and why (one sentence, at most 200 characters). value may be null for one that is not a number.',
  'outputs (1 to 10): what comes out. Each has label and unit; use the goal\'s unit exactly when it answers a goal.',
  'run({ input, assume, random }) plays once and returns one number per output, at once. Use random() for chance. There is no clock, file, network or timer.',
  'LUDYN plays it many times with the same seed each time you rerun, so a difference comes from the numbers you changed, not from luck.',
  'Then change a number: run_simulation with base (the run you change from) and change, for example { "enemyHp": 72 }. Say which output answers which goal in goals, for example { "minutes": "gol_..." }.',
];

function told(run: SimRun, compare: SimCompare | null): Record<string, unknown> {
  const tidy = tidyNumber;
  return {
    run: run.id,
    simulation: run.definition!.name,
    runs: run.runs,
    seed: run.seed,
    outputs: run.definition!.outputs.map((output) => {
      const result = run.results[output.key]!;
      const goal = run.goals[output.key];
      const off = goal ? offBy(result.median, goal.value) : null;
      return {
        output: output.key,
        label: output.label,
        unit: output.unit,
        median: tidy(result.median),
        ...(result.varies ? { eight_in_ten_from: tidy(result.p10), eight_in_ten_to: tidy(result.p90), lowest: tidy(result.min), highest: tidy(result.max) } : { always_the_same: true }),
        ...(goal
          ? {
              goal: { id: goal.id, title: goal.title, value: goal.value, low: goal.low, high: goal.high },
              against_goal: { within: 'within range', high: 'too high', low: 'too low', none: 'the goal has no range' }[verdictOf(result.median, goal)],
              ...(off !== null ? { off_goal_by: percentText(off) } : {}),
              ...(result.inGoal !== null && result.varies ? { share_within_goal: `Under these assumptions, ${Math.round(result.inGoal * 100)}% of the plays fall within the goal's range.` } : {}),
            }
          : {}),
      };
    }),
    ...(compare
      ? {
          compared_with: compare.fromRunId,
          changed: compare.changed.map((one) => ({ name: one.key, label: one.label, from: one.before, to: one.after, ...(one.group === 'assumption' ? { assumption: true } : {}) })),
          ...(compare.modelChanged ? { file_changed_too: 'The file itself is not the same either: not all of the difference comes from the numbers.' } : {}),
          results_were: compare.outputs.map((one) => ({ output: one.key, median_was: tidy(one.before.median), median_is: tidy(one.after.median) })),
        }
      : {}),
    assumptions: run.definition!.assumptions.map((one) => ({ label: one.label, value: one.value, unit: one.unit, why: one.why })),
    ...(run.chart ? { chart: run.chart } : {}),
  };
}

const text = { type: 'string' };

export function simulationTools(numbers: Numbers, deps: { projectOf(memberId: string): string; /** Checks the member may see it. */ questOf(memberId: string, questId: string): string }) {
  return [
    {
      name: 'run_simulation',
      description:
        'Have LUDYN play a simulation of the game\'s numbers many times and tell you what comes out, against ⟦user⟧\'s goals. Call it with nothing first: it answers with the file format, an example that works and the goals. ' +
        'When you turn the work in, list the run ids in simulations of hand_over, and the chart in files (it counts as the picture).',
      inputSchema: {
        type: 'object',
        properties: {
          script: { ...text, description: 'Path of the simulation file (.js) in the project.' },
          base: { ...text, description: 'The run (run_...) to change from. Without script, that run\'s file is used as it was.' },
          change: { type: 'object', additionalProperties: { type: 'number' }, description: 'Inputs or assumptions to play with instead, by name, for example { "enemyHp": 72 }. The file is not changed.' },
          goals: { type: 'object', additionalProperties: text, description: 'Which output answers which goal, for example { "minutes": "gol_..." }. Remembered for this file.' },
          runs: { type: 'integer', minimum: 1, maximum: RUNS_MAX, description: `How many plays; ${DEFAULT_RUNS} when left out.` },
          seed: { type: 'integer', minimum: 0, description: 'Leave out: LUDYN keeps the same one for every run of this file.' },
          quest_id: { ...text, description: 'The quest this is for, when the file is in that quest\'s own branch.' },
        },
      },
      run: async (memberId: string, args: Record<string, unknown>) => {
        const projectId = deps.projectOf(memberId);
        const said = (name: string) => (typeof args[name] === 'string' && args[name].trim() !== '' ? { [name]: args[name].trim() } : {});
        const questId = said('quest_id')['quest_id'];
        const quest = questId ? deps.questOf(memberId, questId) : null;
        if (!said('script')['script'] && !said('base')['base']) {
          return { format: FORMAT, example: EXAMPLE, goals: quest ? numbers.goalsOfQuest(projectId, quest) : numbers.goalsFor(projectId, []) };
        }
        const { run, compare, goalsRefused } = await numbers.run(projectId, { kind: 'member', id: memberId }, {
          ...said('script'),
          ...said('base'),
          change: args['change'],
          goals: args['goals'],
          runs: args['runs'],
          seed: args['seed'],
          ...(quest ? { questId: quest } : {}),
        });
        if (run.problem) throw unprocessable('simulation_failed', problemSentence(run.problem));
        return { ...told(run, compare), ...(goalsRefused.length > 0 ? { goals_refused: goalsRefused } : {}) };
      },
    },
  ];
}
