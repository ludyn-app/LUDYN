import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import type { Project } from '../../shared/api-types.ts';
import { typedNumber, type NumberGoal, type NumbersPage as Page } from '../../shared/simulation.ts';
import type { ApiClient } from '../api.ts';
import type { LiveData } from '../data.ts';
import { t } from '../i18n.ts';
import { Dialog, failureText } from '../ui.tsx';
import { GoalDetail } from './GoalDetail.tsx';
import { amount, verdictText } from './words.ts';
import './numbers.css';

// 數值: 企劃室's tab of goals. On the left every goal with its estimate and actual; beside it one goal (GoalDetail.tsx).

/** Which goal and run to open on the next time (the desk's 看細節); not kept. */
const openNext = new Map<string, { goalId: string | null; runId: string | null }>();
export const openNumbersNext = (projectId: string, at: { goalId: string | null; runId: string | null }) => void openNext.set(projectId, at);

interface Props {
  client: ApiClient;
  data: LiveData;
  project: Project;
  /** The design doc's chapters a goal can hang on. */
  chapters: Array<{ id: string; title: string }>;
  /** The right end of 企劃室's title row, for the page's one main button. */
  actionsSlot: HTMLElement | null;
  onOpenChapter(chapterId: string): void;
}

export function NumbersPage({ client, data, project, chapters, actionsSlot, onOpenChapter }: Props) {
  const [first] = useState(() => {
    const next = openNext.get(project.id) ?? null;
    openNext.delete(project.id);
    return next;
  });
  const [page, setPage] = useState<Page | null>(null);
  const [goalId, setGoalId] = useState<string | null>(first?.goalId ?? null);
  const [form, setForm] = useState<{ goal: NumberGoal | null } | null>(null);
  const [toast, setToast] = useState<{ text: string; undo(): void } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const fail = useCallback((error: unknown) => setFailure(failureText(error)), []);
  const load = useCallback(() => client.numbers(project.id).then((read) => (setPage(read), setFailure(null))).catch(fail), [client, project.id, fail]);
  useEffect(() => void load(), [load]);
  useEffect(() => data.onEvent((event) => (event.topic === 'numbers.changed' || event.topic === 'desk.changed' || event.topic === 'quest.changed' ? void load() : undefined)), [data, load]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(timer);
  }, [toast]);

  const problem = failure && (
    <p className="form__error" role="alert">
      {failure}
    </p>
  );
  if (!page) return problem ? <main className="page page--plain numbers">{problem}</main> : null;

  // Opened at a run and no goal (a design doc question's math): the goal that run answers.
  const openedRun = first?.runId && goalId === null ? page.simulations.flatMap((one) => one.runs).find((run) => run.id === first.runId) : undefined;
  const answered = openedRun ? Object.values(openedRun.goals).map((one) => one.id) : [];
  const goal = page.goals.find((one) => one.id === goalId) ?? page.goals.find((one) => answered.includes(one.id)) ?? page.goals[0] ?? null;
  const bringBack = (gone: NumberGoal) =>
    void client
      .restoreGoal(gone.id)
      .then(() => (setToast(null), setGoalId(gone.id), load()))
      .catch(fail);
  const remove = (gone: NumberGoal) =>
    void client
      .removeGoal(gone.id)
      .then(() => (setToast({ text: t('say.numbers.goalRemoved', { title: gone.title }), undo: () => bringBack(gone) }), load()))
      .catch(fail);
  const add = (
    <button type="button" className="button button--primary" data-testid="goal-add" onClick={() => setForm({ goal: null })}>
      {t('do.numbers.addGoal')}
    </button>
  );
  const target = page.targetPlayTime && (
    <p className="numbers__target" data-testid="numbers-target">
      {t('say.numbers.target', { text: page.targetPlayTime })}
      <button type="button" className="button button--quiet" data-testid="numbers-target-goal" onClick={() => setForm({ goal: null })}>
        {t('do.numbers.fromTarget')}
      </button>
    </p>
  );
  return (
    <>
      {goal ? (
        <main className="page page--plain numbers" data-testid="numbers-page">
          {actionsSlot && createPortal(add, actionsSlot)}
          {target}
          {problem}
          <div className="numbers__columns">
            <ul className="numbers__goals" aria-label={t('name.numbers.goals')}>
              {page.goals.map((one) => (
                <li key={one.id}>
                  <button type="button" className="numbers__goal" data-testid="goal-item" data-goal={one.id} aria-current={one.id === goal.id ? 'true' : undefined} onClick={() => setGoalId(one.id)}>
                    <GoalLine goal={one} />
                  </button>
                </li>
              ))}
            </ul>
            <GoalDetail
              key={goal.id}
              client={client}
              data={data}
              project={project}
              page={page}
              goal={goal}
              firstRun={first?.runId ?? null}
              reload={load}
              onEdit={() => setForm({ goal })}
              onRemove={() => remove(goal)}
              onOpenChapter={onOpenChapter}
            />
          </div>
        </main>
      ) : (
        <main className="page page--plain numbers" data-testid="numbers-empty">
          <section className="numbers__first">
            <h3>{t('say.numbers.noGoal')}</h3>
            <p>{t('say.numbers.noGoalHow')}</p>
            {target}
            {problem}
            {add}
          </section>
        </main>
      )}
      {form && <GoalDialog client={client} projectId={project.id} goal={form.goal} chapters={chapters} onClose={() => setForm(null)} onSaved={(saved) => (setForm(null), setGoalId(saved.id), void load())} />}
      {toast && (
        <div className="dpage__toast" role="status" data-testid="goal-removed">
          <span>{toast.text}</span>
          <button type="button" data-testid="goal-undo" onClick={toast.undo}>
            {t('do.design.undo')}
          </button>
        </div>
      )}
    </>
  );
}

function GoalLine({ goal }: { goal: NumberGoal }) {
  const { estimate, unit } = goal;
  const actual = estimate?.actuals.at(-1);
  return (
    <>
      <b>{goal.title}</b>
      <span>{t('say.numbers.goalIs', { goal: `${goal.value} ${unit}` })}</span>
      <span>{estimate ? t('say.numbers.estimateIs', { value: amount(estimate.value, unit) }) : t('say.numbers.noEstimate')}</span>
      {estimate && (
        <span>
          {actual ? t('say.numbers.actualIs', { value: amount(actual.value, unit) }) : t('say.numbers.notPlayed')} {actual && <b>{verdictText(actual.value, goal)}</b>}
        </span>
      )}
    </>
  );
}

function GoalDialog({ client, projectId, goal, chapters, onClose, onSaved }: { client: ApiClient; projectId: string; goal: NumberGoal | null; chapters: Props['chapters']; onClose(): void; onSaved(goal: NumberGoal): void }) {
  const [title, setTitle] = useState(goal?.title ?? '');
  const [value, setValue] = useState(goal ? String(goal.value) : '');
  const [unit, setUnit] = useState(goal?.unit ?? t('say.numbers.minutes'));
  const [low, setLow] = useState<string | null>(goal ? String(goal.low ?? '') : null);
  const [high, setHigh] = useState<string | null>(goal ? String(goal.high ?? '') : null);
  const [chapterId, setChapterId] = useState(goal?.chapterId ?? '');
  const [failure, setFailure] = useState<string | null>(null);
  const units = useId();
  const number = typedNumber(value, unit);
  // 20% either side until the user types one; emptied, that side has no limit.
  const side = (share: number) => (number === null ? '' : String(Number((number + Math.abs(number) * share).toPrecision(9))));
  const [lowText, highText] = [low ?? side(-0.2), high ?? side(0.2)];
  const limit = (text: string) => (text.trim() === '' ? null : typedNumber(text, unit));
  const readable = (text: string) => text.trim() === '' || limit(text) !== null;
  const ready = title.trim() !== '' && number !== null && unit.trim() !== '' && readable(lowText) && readable(highText);
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    const input = { title: title.trim(), value: number, low: limit(lowText), high: limit(highText), unit: unit.trim(), ...(chapterId !== (goal?.chapterId ?? '') ? { chapterId: chapterId || null } : {}) };
    (goal ? client.changeGoal(goal.id, input) : client.addGoal(projectId, input)).then(onSaved, (error: unknown) => setFailure(failureText(error)));
  };
  return (
    <Dialog title={goal ? t('do.numbers.editGoal') : t('do.numbers.addGoal')} onClose={onClose} testId="goal-dialog">
      <form className="form" onSubmit={save}>
        <label className="form__field">
          <span>{t('name.numbers.goalTitle')}</span>
          <input className="input" data-testid="goal-title" maxLength={40} placeholder={t('say.numbers.titleExample')} value={title} onChange={(event) => setTitle(event.target.value)} />
        </label>
        <div className="numbers__pair">
          <label className="form__field">
            <span>{t('name.numbers.goal')}</span>
            <input className="input" data-testid="goal-value" inputMode="decimal" value={value} onChange={(event) => setValue(event.target.value)} />
          </label>
          <label className="form__field">
            <span>{t('name.numbers.unit')}</span>
            <input className="input" data-testid="goal-unit" maxLength={10} list={units} value={unit} onChange={(event) => setUnit(event.target.value)} />
            <datalist id={units}>
              {t('say.numbers.units')
                .split('|')
                .map((one) => (
                  <option key={one} value={one} />
                ))}
            </datalist>
          </label>
        </div>
        <div className="numbers__pair">
          <label className="form__field">
            <span>{t('name.numbers.low')}</span>
            <input className="input" data-testid="goal-low" inputMode="decimal" value={lowText} onChange={(event) => setLow(event.target.value)} />
          </label>
          <label className="form__field">
            <span>{t('name.numbers.high')}</span>
            <input className="input" data-testid="goal-high" inputMode="decimal" value={highText} onChange={(event) => setHigh(event.target.value)} />
          </label>
        </div>
        <p className="form__hint">{t('say.numbers.rangeHow')}</p>
        {(chapters.length > 0 || chapterId !== '') && (
          <label className="form__field">
            <span>{t('name.numbers.chapter')}</span>
            <select className="input" data-testid="goal-chapter-pick" value={chapterId} onChange={(event) => setChapterId(event.target.value)}>
              <option value="">{t('name.numbers.none')}</option>
              {goal?.chapterId && !chapters.some((one) => one.id === goal.chapterId) && <option value={goal.chapterId}>{goal.chapterTitle}</option>}
              {chapters.map((one) => (
                <option key={one.id} value={one.id}>
                  {one.title}
                </option>
              ))}
            </select>
          </label>
        )}
        {failure && (
          <p className="form__error" role="alert">
            {failure}
          </p>
        )}
        <div className="form__actions">
          <button className="button" type="button" onClick={onClose}>
            {t('do.cancel')}
          </button>
          <button className="button button--primary" type="submit" data-testid="goal-save" disabled={!ready}>
            {t('do.numbers.saveGoal')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
