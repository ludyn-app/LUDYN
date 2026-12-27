import { useCallback, useEffect, useState } from 'react';
import type { ApiClient } from '../api.ts';
import { t } from '../i18n.ts';
import type { NumberGoal } from '../../shared/simulation.ts';
import { openNumbers } from './QuestSimulations.tsx';
import { goalText } from './words.ts';
import './numbers.css';

/** Under a chapter's title in the design doc: its goals, each a way to its numbers. */
export function ChapterGoals({ client, data, projectId, chapterId, before }: { client: ApiClient; data: { onEvent(listener: (event: { topic: string }) => void): () => void }; projectId: string; chapterId: string; /** Saves what is being written before the page is left. */ before(): void }) {
  const [goals, setGoals] = useState<NumberGoal[]>([]);
  const load = useCallback(() => void client.numbers(projectId).then((page) => setGoals(page.goals)).catch(() => setGoals([])), [client, projectId]);
  useEffect(load, [load]);
  useEffect(() => data.onEvent((event) => (event.topic === 'numbers.changed' ? load() : undefined)), [data, load]);
  const here = goals.filter((goal) => goal.chapterId === chapterId);
  if (here.length === 0) return null;
  return (
    <p className="chaptergoals" data-testid="chapter-goals">
      <span>{t('name.numbers.chapterGoals')}</span>
      {here.map((goal) => (
        <button key={goal.id} type="button" className="button button--quiet" data-testid="chapter-goal" onClick={() => (before(), openNumbers(projectId, null, goal.id))}>
          {goal.title} {goalText(goal)} {goal.unit}
        </button>
      ))}
    </p>
  );
}

/** Beside a question's or redraft's simulation: LUDYN ran it, and where to see it; or the member's word only. */
export function RunBy({ run, onOpen }: { run?: string; onOpen?: (runId: string) => void }) {
  if (!run) return <span className="dsay" data-testid="math-not-by-ludyn">{t('say.numbers.notByLudyn')}</span>;
  return (
    <span className="dsay" data-testid="math-by-ludyn">
      {t('say.numbers.byLudyn')}
      {onOpen && (
        <button type="button" className="button button--quiet" data-testid="math-open-run" onClick={() => onOpen(run)}>
          {t('do.numbers.details')}
        </button>
      )}
    </span>
  );
}
