import { useCallback, useEffect, useState } from 'react';
import type { ApiClient } from '../api.ts';
import { t } from '../i18n.ts';
import { sameRange, tidyNumber, type QuestSimulations as Carried, type SimCompare, type SimRun } from '../../shared/simulation.ts';
import { amount, changeText, goalText, listed, verdictText } from './words.ts';
import './numbers.css';

// The simulations a turn-in came with: on the desk and on the quest's page.

type Events = { onEvent(listener: (event: { topic: string }) => void): () => void };

export const OPEN_NUMBERS = 'ludyn:open-numbers';
/** 企劃室's 數值, at this goal's and run's numbers. */
export const openNumbers = (projectId: string, runId: string | null, goalId: string | null) => window.dispatchEvent(new CustomEvent(OPEN_NUMBERS, { detail: { projectId, runId, goalId } }));

const ASSUMPTIONS_SHOWN = 3;

/** `onAsk`: 請他補, which puts the words in the send-back box; nothing is sent by it. */
export function QuestSimulations({ client, data, questId, onAsk }: { client: ApiClient; data?: Events; questId: string; onAsk?: (text: string) => void }) {
  const [carried, setCarried] = useState<Carried | null>(null);
  const load = useCallback(() => void client.questSimulations(questId).then(setCarried).catch(() => setCarried(null)), [client, questId]);
  useEffect(load, [load]);
  useEffect(() => data?.onEvent((event) => (event.topic === 'desk.changed' || event.topic === 'numbers.changed' ? load() : undefined)), [data, load]);
  if (!carried) return null;
  if (carried.runs.length === 0) {
    if (!carried.missing) return null;
    return (
      <div className="qsim qsim--missing" data-testid="quest-no-simulation">
        <span>{t('say.numbers.missing')}</span>
        {onAsk && (
          <button type="button" className="button" data-testid="quest-ask-simulation" onClick={() => onAsk(t('say.numbers.askFor'))}>
            {t('do.numbers.askFor')}
          </button>
        )}
      </div>
    );
  }
  return (
    <section className="qsim" data-testid="quest-simulations">
      {carried.runs.map(({ run, compare }) => (
        <OneRun key={run.id} run={run} compare={compare} goalsNow={carried.goalsNow} />
      ))}
    </section>
  );
}

function OneRun({ run, compare, goalsNow }: { run: SimRun; compare: SimCompare | null; goalsNow: Carried['goalsNow'] }) {
  const [all, setAll] = useState(false);
  const definition = run.definition!;
  const outputs = [...definition.outputs].sort((a, b) => Number(b.key in run.goals) - Number(a.key in run.goals));
  const shown = all ? definition.assumptions : definition.assumptions.slice(0, ASSUMPTIONS_SHOWN);
  return (
    <div className="qsim__run" data-testid="quest-simulation" data-run={run.id}>
      <p className="qsim__head">
        <b>{t('name.numbers.simulation')}</b> {definition.name}
        <span className="qsim__by">{t('say.numbers.played', { n: run.runs.toLocaleString() })}</span>
        <button type="button" className="button button--quiet" data-testid="quest-simulation-open" onClick={() => openNumbers(run.projectId, run.id, Object.values(run.goals)[0]?.id ?? null)}>
          {t('do.numbers.details')}
        </button>
      </p>
      {outputs.map((output) => {
        const result = run.results[output.key]!;
        const then = run.goals[output.key];
        const goal = then ? (goalsNow[then.id] ?? null) : null;
        return (
          <p key={output.key} data-testid="quest-simulation-output">
            {goal?.title ?? then?.title ?? output.label} <b>{amount(result.median, output.unit)}</b>
            {goal && (
              <>
                {'　'}
                {t('say.numbers.goalIs', { goal: goalText(goal) })} <b data-testid="quest-simulation-verdict">{verdictText(result.median, goal)}</b>
                {result.inGoal !== null && result.varies && sameRange(then!, goal) && <span className="qsim__sub">{t('say.numbers.share', { percent: Math.round(result.inGoal * 100) })}</span>}
              </>
            )}
          </p>
        );
      })}
      {compare && (compare.changed.length > 0 || compare.modelChanged) && (
        <p data-testid="quest-simulation-compare">
          {t('say.numbers.sinceLast', {
            changed: compare.changed.length > 0 ? listed(compare.changed.map(changeText)) : t('say.numbers.modelOnly'),
            results: listed(compare.outputs.map((one) => `${tidyNumber(one.before.median)} → ${amount(one.after.median, one.unit)}`)),
          })}
          {compare.changed.length > 0 && compare.modelChanged && <span className="qsim__sub">{t('say.numbers.modelChanged')}</span>}
        </p>
      )}
      <div className="qsim__assumed" data-testid="quest-simulation-assumptions">
        <b>{t('name.numbers.assumptions', { n: definition.assumptions.length })}</b>
        <ul>
          {shown.map((one) => (
            <li key={one.key}>
              {one.label}
              {one.value !== null && ` ${one.value}${one.unit ? ` ${one.unit}` : ''}`}
              <span className="qsim__why">{one.why}</span>
            </li>
          ))}
        </ul>
        {definition.assumptions.length > ASSUMPTIONS_SHOWN && (
          <button type="button" className="button button--quiet" data-testid="quest-simulation-all" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? t('do.numbers.fewer') : t('do.numbers.all')}
          </button>
        )}
      </div>
    </div>
  );
}
