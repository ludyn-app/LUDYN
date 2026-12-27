import { useEffect, useState, type FormEvent } from 'react';
import type { Project } from '../../shared/api-types.ts';
import { sameRange, tidyNumber, typedNumber, type NumberGoal, type NumbersPage as Page, type SimCompare, type SimRun } from '../../shared/simulation.ts';
import type { RulerRow } from '../../shared/number-ruler.ts';
import type { ApiClient } from '../api.ts';
import type { LiveData } from '../data.ts';
import { folderInside } from '../design/entry.ts';
import { t } from '../i18n.ts';
import { MoreMenu } from '../MoreMenu.tsx';
import { openAssign } from '../assign/open.ts';
import { failureText } from '../ui.tsx';
import { NumberRuler } from './NumberRuler.tsx';
import { amongText, amount, changeText, goalText, listed, offText, problemText, spreadText, verdictText } from './words.ts';

// One goal of 數值: its ruler, what a change did, the same simulation to run again with other numbers, and what it
// really came to when played.

type PlayInput = Parameters<ApiClient['runSimulation']>[1];
type Play = (input: PlayInput) => Promise<void>;

const when = (at: string) => new Date(at).toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const who = (run: SimRun) => (run.by.kind === 'boss' ? t('say.numbers.youTried') : run.by.name);
const runName = (run: SimRun, key: string) => `${when(run.at)} ${who(run)} ${tidyNumber(run.results[key]!.median)}`;
/** The output of a run that answers this goal; undefined for a failed run too. */
const outputOf = (run: SimRun, goalId: string) => (run.problem ? undefined : Object.entries(run.goals).find(([, goal]) => goal.id === goalId)?.[0]);
const goalRow = (goal: NumberGoal): RulerRow => ({ kind: 'goal', label: t('name.numbers.goal'), text: goalText(goal), goal });
const actualRow = (goal: NumberGoal): RulerRow[] => {
  const values = (goal.estimate?.actuals ?? []).map((one) => one.value);
  return values.length > 0 ? [{ kind: 'actual', label: t('name.numbers.actual'), text: String(tidyNumber(values.at(-1)!)), values }] : [];
};

const Said = ({ text }: { text: string }) => (
  <p className="numbers__said" role="status" data-testid="numbers-said">
    {text}
  </p>
);

export function GoalDetail({ client, data, project, page, goal, firstRun, reload, onEdit, onRemove, onOpenChapter }: { client: ApiClient; data: LiveData; project: Project; page: Page; goal: NumberGoal; firstRun: string | null; reload(): Promise<void>; onEdit(): void; onRemove(): void; onOpenChapter(chapterId: string): void }) {
  const runs = page.simulations
    .filter((one) => one.runs.some((run) => outputOf(run, goal.id)))
    .flatMap((one) => one.runs)
    .sort((a, b) => b.at.localeCompare(a.at));
  const [chosen, setChosen] = useState<string | null>(firstRun);
  const run = runs.find((one) => one.id === chosen && outputOf(one, goal.id)) ?? runs.find((one) => one.id === goal.latestRunId) ?? null;
  const behind = runs.find((one) => one.id === goal.estimate?.runId && one.definition) ?? null;
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const play: Play = async (input) => {
    setBusy(true);
    setSaid(null);
    try {
      const made = await client.runSimulation(project.id, input);
      if (made.run.problem) setSaid(problemText(made.run.problem));
      else if (!outputOf(made.run, goal.id)) setSaid(t('say.numbers.noOutputFits', { unit: goal.unit }));
      await reload();
      if (outputOf(made.run, goal.id)) setChosen(made.run.id);
    } catch (error) {
      setSaid(failureText(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="numbers__detail" data-testid="goal-detail" data-goal={goal.id}>
      <header className="numbers__head">
        <h3>{goal.title}</h3>
        <MoreMenu
          testId="goal-more"
          items={[
            { testId: 'goal-edit', label: t('do.numbers.editGoal'), onPick: onEdit },
            'line',
            { testId: 'goal-remove', label: t('do.numbers.removeGoal'), danger: true, onPick: onRemove },
          ]}
        />
      </header>
      <p>
        <span data-testid="goal-text">{t('say.numbers.goalIs', { goal: `${goalText(goal)} ${goal.unit}` })}</span>
        {goal.chapterId &&
          (goal.chapterGone ? (
            <span className="numbers__sub"> {t('say.numbers.chapterGone', { title: goal.chapterTitle })}</span>
          ) : (
            <button type="button" className="button button--quiet" data-testid="goal-chapter" onClick={() => onOpenChapter(goal.chapterId!)}>
              {t('say.numbers.chapter', { title: goal.chapterTitle })}
            </button>
          ))}
      </p>
      {run ? (
        <RunView key={run.id} client={client} goal={goal} run={run} runs={runs} played={<Played client={client} goal={goal} reload={reload} assumed={behind} />} data={data} project={project} busy={busy} said={said} play={play} onPick={(runId) => (setSaid(null), setChosen(runId))} />
      ) : (
        <>
          {goal.estimate && goal.estimate.actuals.length > 0 && <NumberRuler unit={goal.unit} rows={[goalRow(goal), ...actualRow(goal)]} />}
          <Played client={client} goal={goal} reload={reload} assumed={null} />
          <Start project={project} page={page} goal={goal} busy={busy} play={play} />
          {said && <Said text={said} />}
        </>
      )}
    </section>
  );
}

/** A goal no simulation answers yet: pick a file, try LUDYN's example, or let one that is there answer it. */
function Start({ project, page, goal, busy, play }: { project: Project; page: Page; goal: NumberGoal; busy: boolean; play: Play }) {
  const [outside, setOutside] = useState(false);
  const pick = async () => {
    const file = await window.ludynShell.askForProgram();
    if (!file) return;
    const inside = folderInside(project.folderPath, file);
    setOutside(inside === null);
    if (inside !== null) await play({ script: inside, forGoal: goal.id });
  };
  const there = page.simulations.flatMap((simulation) => {
    const latest = simulation.runs.find((run) => run.problem === null);
    return (latest?.definition?.outputs ?? []).filter((output) => output.unit === goal.unit).map((output) => ({ key: `${simulation.id} ${output.key}`, label: `${simulation.name} · ${output.label}`, base: latest!.id, output: output.key }));
  });
  return (
    <div className="numbers__start" data-testid="numbers-start">
      <p>{t('say.numbers.noSimulation')}</p>
      <span className="numbers__buttons">
        <button type="button" className="button" data-testid="simulation-pick" disabled={busy} onClick={() => void pick()}>
          {t('do.numbers.pickFile')}
        </button>
        <button type="button" className="button" data-testid="simulation-example" disabled={busy} onClick={() => void play({ example: true, forGoal: goal.id })}>
          {t('do.numbers.example')}
        </button>
        {there.map((one) => (
          <button key={one.key} type="button" className="button" data-testid="simulation-use" disabled={busy} onClick={() => void play({ base: one.base, goals: { [one.output]: goal.id } })}>
            {t('do.numbers.useSimulation', { name: one.label })}
          </button>
        ))}
      </span>
      {busy && <p role="status">{t('say.numbers.running')}</p>}
      {outside && <p role="alert">{t('fail.script_outside')}</p>}
    </div>
  );
}

function RunView({ client, data, project, goal, run, runs, played, busy, said, play, onPick }: { client: ApiClient; data: LiveData; project: Project; goal: NumberGoal; run: SimRun; runs: SimRun[]; played: React.ReactNode; busy: boolean; said: string | null; play: Play; onPick(runId: string): void }) {
  const key = outputOf(run, goal.id)!;
  const output = run.definition!.outputs.find((one) => one.key === key)!;
  const result = run.results[key]!;
  const others = runs.filter((one) => one.id !== run.id && one.problem === null && one.results[key]);
  const [from, setFrom] = useState<string | null>(() => (others.some((one) => one.id === run.fromRunId) ? run.fromRunId : null));
  const [compare, setCompare] = useState<SimCompare | null>(null);
  const [checked, setChecked] = useState<string | null>(null);
  useEffect(() => {
    setCompare(null);
    if (!from) return;
    let alive = true;
    client
      .compareRuns(from, run.id)
      .then((read) => alive && setCompare(read))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [client, from, run.id]);
  const before = compare?.outputs.find((one) => one.key === key)?.before ?? null;
  const rows: RulerRow[] = [
    goalRow(goal),
    ...(before ? [{ kind: 'before' as const, label: t('name.numbers.before'), text: String(tidyNumber(before.median)), result: before }] : []),
    { kind: 'now', label: t('name.numbers.now'), text: String(tidyNumber(result.median)), result },
    ...actualRow(goal),
  ];
  const sameGoal = sameRange(run.goals[key]!, goal);
  const members = data.members[project.id] ?? [];
  const balancer = members.find((member) => member.roleId === 'balancer') ?? members[0];
  const changedInputs = (compare?.changed ?? []).filter((one) => one.group === 'input').map(changeText);
  const check = async () => {
    setChecked(null);
    try {
      const answer = await client.recheckRun(run.id);
      if (answer.same) setChecked(t('say.numbers.checkedSame', { at: when(run.at) }));
      else if (answer.problem) setChecked(problemText(answer.problem));
      else setChecked(`${t(answer.engineChanged ? 'say.numbers.checkedEngine' : 'say.numbers.checkedWrong')} ${listed(answer.outputs.map((one) => `${one.label} ${one.before} → ${one.after} ${one.unit}`))}`);
    } catch (error) {
      setChecked(failureText(error));
    }
  };
  return (
    <div data-testid="run-view" data-run={run.id}>
      <NumberRuler unit={goal.unit} rows={rows} />
      <p className="numbers__sub">
        {t('say.numbers.bar')} {spreadText(result, output.unit)}
      </p>
      <p className="numbers__result" data-testid="run-result">
        {t('name.numbers.now')} <b>{amount(result.median, goal.unit)}</b>
        {'　'}
        {t('say.numbers.againstGoal', { percent: offText(result.median, goal.value, goal.unit) })}
        {'　'}
        <b data-testid="run-verdict">{verdictText(result.median, goal)}</b>
      </p>
      {result.varies && (!sameGoal || result.inGoal !== null) && (
        <p className="numbers__sub" data-testid="run-share">
          {sameGoal ? t('say.numbers.share', { percent: Math.round(result.inGoal! * 100) }) : t('say.numbers.goalChanged')}
        </p>
      )}
      {others.length > 0 && (
        <label className="numbers__from">
          {t('name.numbers.compareWith')}
          <select className="input" data-testid="run-compare-with" value={from ?? ''} onChange={(event) => setFrom(event.target.value || null)}>
            <option value="">{t('name.numbers.none')}</option>
            {others.map((one) => (
              <option key={one.id} value={one.id}>
                {runName(one, key)}
              </option>
            ))}
          </select>
        </label>
      )}
      {compare && before && <Difference key={compare.fromRunId} client={client} run={run} compare={compare} outputKey={key} sameGoal={sameGoal} />}
      {played}
      <Trial
        run={run}
        busy={busy}
        play={play}
        onCheck={() => void check()}
        assign={run.by.kind === 'boss' && changedInputs.length > 0 && balancer ? { name: balancer.name, open: () => openAssign({ projectId: project.id, from: 'numbers', memberId: balancer.id, initial: { title: t('say.numbers.assignTitle', { title: goal.title }), text: t('say.numbers.assignText', { changed: listed(changedInputs), run: run.id }) } }) } : null}
      />
      {busy && <p role="status">{t('say.numbers.running')}</p>}
      {said && <Said text={said} />}
      {checked && <Said text={checked} />}
      <div className="numbers__runs">
        <b>{t('name.numbers.runs')}</b>
        <ul>
          {runs.slice(0, 12).map((one) => {
            const answers = outputOf(one, goal.id);
            return answers ? (
              <li key={one.id}>
                <button type="button" className="button button--quiet" data-testid="run-pick" data-run={one.id} aria-current={one.id === run.id ? 'true' : undefined} onClick={() => onPick(one.id)}>
                  {runName(one, answers)}
                </button>
              </li>
            ) : (
              <li key={one.id} className="numbers__failed" data-testid="run-failed">
                {when(one.at)} {who(one)} {one.problem ? problemText(one.problem) : t('say.numbers.noOutputFits', { unit: goal.unit })}
              </li>
            );
          })}
        </ul>
      </div>
      <p className="numbers__sub">{t('say.numbers.ownNumbers')}</p>
    </div>
  );
}

/** What was changed and what it did, the same numbers as the ruler in a table. */
function Difference({ client, run, compare, outputKey, sameGoal }: { client: ApiClient; run: SimRun; compare: SimCompare; outputKey: string; sameGoal: boolean }) {
  const [lines, setLines] = useState<Array<{ op: string; line: string }> | null>(null);
  const { before, after, unit } = compare.outputs.find((one) => one.key === outputKey)!;
  const inputs = compare.changed.filter((one) => one.group === 'input').map(changeText);
  const assumptions = compare.changed.filter((one) => one.group === 'assumption').map(changeText);
  const spread = (one: typeof before) => t('say.numbers.fromTo', { low: tidyNumber(one.p10), high: tidyNumber(one.p90) });
  return (
    <div className="numbers__compare" data-testid="run-compare">
      {inputs.length > 0 && <p data-testid="run-changed">{t('say.numbers.changed', { changed: listed(inputs) })}</p>}
      {assumptions.length > 0 && <p>{t('say.numbers.changedAssumptions', { changed: listed(assumptions) })}</p>}
      {compare.modelChanged && (
        <p>
          {t('say.numbers.modelChanged')}{' '}
          <button
            type="button"
            className="button button--quiet"
            data-testid="run-source-diff"
            onClick={() =>
              lines
                ? setLines(null)
                : void client
                    .runSourceDiff(compare.fromRunId, run.id)
                    .then(setLines)
                    .catch(() => setLines([]))
            }
          >
            {lines ? t('do.numbers.hideDiff') : t('do.numbers.showDiff')}
          </button>
        </p>
      )}
      {lines && (
        <pre className="numbers__diff">
          {lines
            .filter((line) => line.op !== 'same')
            .map((line) => `${line.op === 'add' ? '+' : '−'} ${line.line}`)
            .join('\n')}
        </pre>
      )}
      <table>
        <thead>
          <tr>
            <td />
            <th scope="col">{t('name.numbers.before')}</th>
            <th scope="col">{t('name.numbers.now')}</th>
            <th scope="col">{t('name.numbers.difference')}</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">{t('name.numbers.median')}</th>
            <td>{amount(before.median, unit)}</td>
            <td>{amount(after.median, unit)}</td>
            <td>{offText(after.median, before.median, unit)}</td>
          </tr>
          <tr>
            <th scope="row">{t('name.numbers.spread')}</th>
            <td>{spread(before)}</td>
            <td>{spread(after)}</td>
            <td />
          </tr>
          {sameGoal && before.inGoal !== null && after.inGoal !== null && (
            <tr>
              <th scope="row">{t('name.numbers.share')}</th>
              <td>{Math.round(before.inGoal * 100)}%</td>
              <td>{Math.round(after.inGoal * 100)}%</td>
              <td />
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

/** 改數值試算: what is typed is played; no file, doc or game is changed. */
function Trial({ run, busy, play, onCheck, assign }: { run: SimRun; busy: boolean; play: Play; onCheck(): void; assign: { name: string; open(): void } | null }) {
  const definition = run.definition!;
  const [typed, setTyped] = useState<Record<string, string>>({});
  const all = [...definition.inputs, ...definition.assumptions].filter((one) => one.value !== null);
  const read = (one: { key: string; value: number | null }) => typedNumber(typed[one.key] ?? String(one.value), '');
  const wrong = all.some((one) => read(one) === null);
  const change = Object.fromEntries(all.filter((one) => read(one) !== one.value).map((one) => [one.key, read(one)!]));
  const table = (title: string, list: Array<{ key: string; label: string; unit: string; value: number | null; why?: string }>) => (
    <table>
      <thead>
        <tr>
          <th scope="col">{title}</th>
          <th scope="col">{t('name.numbers.thisRun')}</th>
          <th scope="col">{t('name.numbers.try')}</th>
          <td />
        </tr>
      </thead>
      <tbody>
        {list.map((one) => (
          <tr key={one.key}>
            <th scope="row">
              {one.label}
              {one.why && <span className="numbers__why">{one.why}</span>}
            </th>
            <td>{one.value ?? '—'}</td>
            <td>{one.value !== null && <input className="input numbers__input" inputMode="decimal" data-testid={`trial-${one.key}`} aria-label={one.label} value={typed[one.key] ?? String(one.value)} onChange={(event) => setTyped({ ...typed, [one.key]: event.target.value })} />}</td>
            <td>{one.unit}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
  return (
    <form
      className="numbers__trial"
      onSubmit={(event) => {
        event.preventDefault();
        if (!wrong && !busy) void play({ base: run.id, change });
      }}
    >
      {table(t('name.numbers.inputs'), definition.inputs)}
      {table(t('name.numbers.assumptions', { n: definition.assumptions.length }), definition.assumptions)}
      <span className="numbers__buttons">
        <button type="submit" className="button" data-testid="trial-run" disabled={busy || wrong}>
          {t('do.numbers.run')}
        </button>
        <button type="button" className="button button--quiet" data-testid="run-recheck" disabled={busy} onClick={onCheck}>
          {t('do.numbers.recheck')}
        </button>
        {assign && (
          <button type="button" className="button numbers__assign" data-testid="run-assign" onClick={assign.open}>
            {t('do.numbers.assign', { name: assign.name })}
          </button>
        )}
      </span>
    </form>
  );
}

/** What it really came to: kept on the estimate the goal goes by now. `assumed`: the run behind that estimate. */
function Played({ client, goal, reload, assumed }: { client: ApiClient; goal: NumberGoal; reload(): Promise<void>; assumed: SimRun | null }) {
  const [value, setValue] = useState('');
  const [how, setHow] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  const { estimate, unit } = goal;
  const number = typedNumber(value, unit);
  const actual = estimate?.actuals.at(-1);
  const among = actual && estimate ? amongText(actual.value, estimate, unit) : '';
  const unusual = actual && estimate && estimate.low !== null && estimate.high !== null && (actual.value < estimate.low || actual.value > estimate.high);
  const add = (event: FormEvent) => {
    event.preventDefault();
    if (number === null) return;
    client
      .addGoalActual(goal.id, number, how.trim())
      .then(() => (setValue(''), setHow(''), setFailure(null), reload()))
      .catch((error: unknown) => setFailure(failureText(error)));
  };
  return (
    <section className="numbers__played" data-testid="goal-played">
      {estimate && (
        <p data-testid="goal-estimate">
          {t('name.numbers.estimate')} <b>{amount(estimate.value, unit)}</b>
          {'　'}
          {t('say.numbers.againstGoal', { percent: offText(estimate.value, goal.value, unit) })} {verdictText(estimate.value, goal)}
          <span className="numbers__sub">
            {[t('say.numbers.estimateBy', { name: estimate.memberName || '—' }), estimate.runId ? '' : t('say.numbers.handWritten'), estimate.accepted ? '' : t('say.numbers.notAccepted')].filter(Boolean).join(' · ')}
          </span>
        </p>
      )}
      {estimate && !actual && <p data-testid="goal-not-played">{t('say.numbers.notPlayed')}</p>}
      {estimate && actual && (
        <p data-testid="goal-actual">
          {t('name.numbers.actual')} <b>{amount(actual.value, unit)}</b>
          {'　'}
          {t('say.numbers.againstEstimate', { percent: offText(actual.value, estimate.value, unit) })}
          {'　'}
          {t('say.numbers.againstGoal', { percent: offText(actual.value, goal.value, unit) })} {verdictText(actual.value, goal)}
          {among && <span className="numbers__sub">{among}</span>}
          {unusual && assumed && <span className="numbers__sub">{t('say.numbers.lookAt', { list: listed(assumed.definition!.assumptions.map((one) => `${one.label}${one.value === null ? '' : ` ${one.value}`}`)) })}</span>}
        </p>
      )}
      {estimate && estimate.actuals.length > 0 && (
        <ul className="numbers__actuals">
          {[...estimate.actuals].reverse().map((one, index) => (
            <li key={index}>
              {when(one.at)} {amount(one.value, unit)} {one.how}
            </li>
          ))}
        </ul>
      )}
      <form className="numbers__add" onSubmit={add}>
        <input className="input numbers__input" data-testid="goal-actual-value" disabled={!estimate} aria-label={`${t('name.numbers.actual')} (${unit})`} placeholder={/^(分鐘|min)/i.test(unit) ? '6:30' : unit} value={value} onChange={(event) => setValue(event.target.value)} />
        <span>{unit}</span>
        <input className="input numbers__how" data-testid="goal-actual-how" disabled={!estimate} maxLength={200} aria-label={t('name.numbers.how')} placeholder={t('name.numbers.how')} value={how} onChange={(event) => setHow(event.target.value)} />
        <button type="submit" className="button" data-testid="goal-actual-add" disabled={!estimate || number === null}>
          {t('do.workLesson.addActual')}
        </button>
        {!estimate && <span className="numbers__sub">{t('say.numbers.nothingToHold')}</span>}
      </form>
      {failure && <p role="alert">{failure}</p>}
    </section>
  );
}
