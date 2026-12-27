import { useCallback, useEffect, useState } from 'react';
import type { ApiClient } from './api.ts';
import { t, type MessageKey } from './i18n.ts';
import type { Quest } from '../shared/api-types.ts';
import { typedNumber } from '../shared/simulation.ts';
import { SHORT_REASON, type EstimateGap, type QuestEstimate, type QuestFinding, type SentBack, type TakenIn, type UsedLesson } from '../shared/lessons-from-work.ts';

// What the work teaches, in the window: the send-back box's 記住 and 這則心得害的, the findings of a turn-in, the desk's
// gap lines, a quest's estimates, and play notes. The words are assembled by LUDYN in the core; nothing here
// rewrites them.

type Events = { onEvent(listener: (event: { topic: string }) => void): () => void };

/** What the send-back box adds: 記住 with its kind, and the used lessons the boss names. */
export interface SendBackChoice {
  remember: 'rule' | 'pitfall' | null;
  blame: string[];
}

export const NO_SEND_BACK_CHOICE: SendBackChoice = { remember: null, blame: [] };

/** The send-back box's part for lessons. The reason is typed in the box's own input. */
export function SendBackLessons({ client, questId, reason, value, onChange }: { client: ApiClient; questId: string; reason: string; value: SendBackChoice; onChange(next: SendBackChoice): void }) {
  const [used, setUsed] = useState<UsedLesson[]>([]);
  useEffect(() => {
    let alive = true;
    void client
      .usedLessons(questId)
      .then((list) => alive && setUsed(list))
      .catch(() => alive && setUsed([]));
    return () => {
      alive = false;
    };
  }, [client, questId]);
  const words = [...reason.trim()].length;
  return (
    <div className="workles" data-testid="send-back-lessons">
      <label className="workles__line">
        <input type="checkbox" data-testid="send-back-remember" checked={value.remember !== null} onChange={(event) => onChange({ ...value, remember: event.target.checked ? 'pitfall' : null })} />
        {t('name.workLesson.remember')}
      </label>
      {value.remember !== null && (
        <div className="workles__kinds" role="radiogroup" aria-label={t('name.workLesson.remember')}>
          {(['rule', 'pitfall'] as const).map((kind) => (
            <label key={kind} className="workles__line">
              <input type="radio" name={`remember-${questId}`} data-testid={`send-back-remember-${kind}`} checked={value.remember === kind} onChange={() => onChange({ ...value, remember: kind })} />
              {t(`name.workLesson.remember.${kind}` as MessageKey)}
            </label>
          ))}
        </div>
      )}
      {/* A hint only; the send-back is not stopped. */}
      {value.remember !== null && words > 0 && words < SHORT_REASON && (
        <p className="workles__hint" role="status" data-testid="send-back-short">
          {t('say.workLesson.short')}
        </p>
      )}
      {used.length > 0 && (
        <fieldset className="workles__used" data-testid="send-back-used">
          <legend>{t('name.workLesson.used')}</legend>
          {used.map((lesson) => (
            <label key={lesson.lessonId} className="workles__line" data-testid="send-back-used-lesson" data-lesson={lesson.lessonId}>
              <input
                type="checkbox"
                data-testid="send-back-blame"
                checked={value.blame.includes(lesson.lessonId)}
                onChange={(event) => onChange({ ...value, blame: event.target.checked ? [...value.blame, lesson.lessonId] : value.blame.filter((id) => id !== lesson.lessonId) })}
              />
              <span className="workles__title">{lesson.title}</span>
            </label>
          ))}
        </fieldset>
      )}
    </div>
  );
}

/** Which findings to keep on taking a turn-in, by number, and as what: a result unless the boss picks pitfall. */
export type FindingChoice = Map<number, 'result' | 'pitfall'>;

/** The findings of a turn-in, each with 記成心得, not ticked at first. */
export function TurnInFindings({ client, questId, value, onChange }: { client: ApiClient; questId: string; value: FindingChoice; onChange(next: FindingChoice): void }) {
  const [findings, setFindings] = useState<QuestFinding[]>([]);
  useEffect(() => {
    let alive = true;
    void client
      .questFindings(questId)
      .then((list) => alive && setFindings(list))
      .catch(() => alive && setFindings([]));
    return () => {
      alive = false;
    };
  }, [client, questId]);
  if (findings.length === 0) return null;
  const set = (number: number, kind: 'result' | 'pitfall' | null) => {
    const next = new Map(value);
    if (kind === null) next.delete(number);
    else next.set(number, kind);
    onChange(next);
  };
  return (
    <fieldset className="workles__used" data-testid="turn-in-findings">
      <legend>{t('name.workLesson.findings')}</legend>
      {findings.map((finding) => (
        <div key={finding.number} className="workles__finding" data-testid="turn-in-finding" data-number={finding.number}>
          <label className="workles__line">
            <input type="checkbox" data-testid="turn-in-finding-keep" checked={value.has(finding.number)} onChange={(event) => set(finding.number, event.target.checked ? 'result' : null)} />
            <span className="workles__title">{finding.what}</span>
          </label>
          {(finding.expected || finding.actual) && (
            <p className="workles__sub">
              {finding.expected && t('say.workLesson.expected', { text: finding.expected })}
              {finding.expected && finding.actual && ' ・ '}
              {finding.actual && t('say.workLesson.actual', { text: finding.actual })}
            </p>
          )}
          {value.has(finding.number) && (
            <select className="input workles__kind" data-testid="turn-in-finding-kind" aria-label={t('name.workLesson.kind')} value={value.get(finding.number)} onChange={(event) => set(finding.number, event.target.value as 'result' | 'pitfall')}>
              <option value="result">{t('name.workLesson.kind.result')}</option>
              <option value="pitfall">{t('name.workLesson.kind.pitfall')}</option>
            </select>
          )}
        </div>
      ))}
    </fieldset>
  );
}

/** "+133%", as the core writes it. */
const percent = (estimate: number, actual: number) => {
  const n = Math.round(((actual - estimate) / estimate) * 100);
  return `${n > 0 ? '+' : ''}${n}%`;
};

/** The desk's gap lines: an estimate whose latest actual is more than 25% off, not yet answered. */
export function useEstimateGaps(client: ApiClient, data: Events): EstimateGap[] {
  const [gaps, setGaps] = useState<EstimateGap[]>([]);
  const load = useCallback(() => void client.estimateGaps().then(setGaps).catch(() => setGaps([])), [client]);
  useEffect(load, [load]);
  useEffect(() => data.onEvent((event) => (event.topic === 'desk.changed' ? load() : undefined)), [data, load]);
  return gaps;
}

export function EstimateGapLines({ client, gaps, onKept, onFail }: { client: ApiClient; gaps: EstimateGap[]; onKept(kept: { projectId: string; lessonId: string; title: string }): void; onFail(error: unknown): void }) {
  return (
    <>
      {gaps.map((gap) => (
        <li key={gap.id} className="desk__item workles__deskline" data-testid="desk-estimate-gap" data-estimate={gap.id}>
          <span className="desk__sign" aria-hidden="true">
            ±
          </span>
          <span className="workles__desktext" data-testid="desk-estimate-gap-text">
            {t('say.workLesson.gap', { what: gap.what, estimate: gap.value, actual: gap.actual!.value, unit: gap.unit, percent: percent(gap.value, gap.actual!.value) })}
          </span>
          <button
            className="button"
            data-testid="desk-estimate-gap-keep"
            onClick={() =>
              void client
                .keepEstimateGap(gap.id)
                .then((kept) => onKept({ projectId: gap.projectId, lessonId: kept.lessonId, title: kept.claim }))
                .catch(onFail)
            }
          >
            {t('do.workLesson.keep')}
          </button>
          <button className="button button--quiet" data-testid="desk-estimate-gap-dismiss" onClick={() => void client.dismissEstimateGap(gap.id).catch(onFail)}>
            {t('do.workLesson.dismiss')}
          </button>
        </li>
      ))}
    </>
  );
}

/** A lesson just kept from the desk, or a reason that could not be kept. */
export interface KeptLine {
  key: string;
  projectId: string;
  lessonId: string | null;
  text: string;
}

/** Says which lessons sending back or taking kept, or why the reason was not; again with each lesson's title on the Shelf. */
export function sayKept(client: ApiClient, projectId: string, itemId: string, answer: Partial<SentBack & TakenIn>, onKept: (lines: KeptLine[]) => void): void {
  const lines: KeptLine[] = [];
  for (const lessonId of [...(answer.keptLesson ? [answer.keptLesson] : []), ...(answer.keptLessons ?? [])]) lines.push({ key: `kept${lessonId}`, projectId, lessonId, text: t('say.workLesson.kept', { title: lessonId }) });
  if (answer.lessonRefused) lines.push({ key: `refused${itemId}`, projectId, lessonId: null, text: t('say.workLesson.notKept', { code: answer.lessonRefused }) });
  if (lines.length === 0) return;
  onKept(lines);
  // The title as it is on the Shelf (LUDYN's stand-in until the member fills it in).
  for (const line of lines.filter((one) => one.lessonId)) {
    void client
      .lesson(line.lessonId!)
      .then((lesson) => onKept([{ ...line, text: t('say.workLesson.kept', { title: lesson.title }) }]))
      .catch(() => {});
  }
}

/** A line that comes again takes the place of the one with the same key. */
export const addKeptLines = (lines: KeptLine[]) => (now: KeptLine[]): KeptLine[] => [...lines, ...now.filter((line) => !lines.some((fresh) => fresh.key === line.key))];

export function KeptLines({ lines, onOpen, onDismiss }: { lines: KeptLine[]; onOpen(line: { projectId: string; lessonId: string }): void; onDismiss(key: string): void }) {
  return (
    <>
      {lines.map((line) => (
        <li key={line.key} className="desk__item workles__deskline" data-testid="desk-kept-lesson" data-receipt="" data-lesson={line.lessonId ?? ''}>
          <span className="desk__sign" aria-hidden="true">
            ❖
          </span>
          {line.lessonId ? (
            <button className="button button--quiet desk__wokeLink workles__desktext" data-testid="desk-kept-lesson-open" onClick={() => onOpen({ projectId: line.projectId, lessonId: line.lessonId! })}>
              {line.text}
            </button>
          ) : (
            <span className="workles__desktext">{line.text}</span>
          )}
          <button className="button button--quiet" data-testid="desk-kept-lesson-dismiss" aria-label={t('do.close')} onClick={() => onDismiss(line.key)}>
            ×
          </button>
        </li>
      ))}
    </>
  );
}

/** A quest's estimates, each with 填實際值. Nothing when the quest has none. */
export function QuestEstimates({ client, data, questId, onFail }: { client: ApiClient; data: Events; questId: string; onFail(error: unknown): void }) {
  const [estimates, setEstimates] = useState<QuestEstimate[]>([]);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const load = useCallback(() => void client.questEstimates(questId).then(setEstimates).catch(() => setEstimates([])), [client, questId]);
  useEffect(load, [load]);
  useEffect(() => data.onEvent((event) => (event.topic === 'desk.changed' ? load() : undefined)), [data, load]);
  if (estimates.length === 0) return null;
  return (
    <section className="workles__estimates" data-testid="quest-estimates">
      <b>{t('name.workLesson.estimates')}</b>
      {estimates.map((estimate) => {
        const value = typed[estimate.id] ?? '';
        const number = typedNumber(value, estimate.unit);
        return (
          <div key={estimate.id} className="workles__estimate" data-testid="quest-estimate" data-estimate={estimate.id}>
            <span data-testid="quest-estimate-text">
              {t('say.workLesson.estimate', { what: estimate.what, value: estimate.value, unit: estimate.unit })}
              {estimate.actual && (
                <>
                  {'，'}
                  <span data-testid="quest-estimate-actual">
                    {t('say.workLesson.actualValue', { value: estimate.actual.value, unit: estimate.unit })}
                  </span>
                </>
              )}
              {estimate.goalId && !estimate.runId && <span className="workles__hand" data-testid="quest-estimate-hand">{t('say.numbers.handWritten')}</span>}
            </span>
            <span className="workles__add">
              <input
                className="input workles__number"
                inputMode="decimal"
                data-testid="quest-estimate-input"
                aria-label={t('do.workLesson.addActual')}
                placeholder={estimate.unit}
                value={value}
                onChange={(event) => setTyped({ ...typed, [estimate.id]: event.target.value })}
              />
              <button
                className="button"
                data-testid="quest-estimate-add"
                disabled={number === null}
                onClick={() =>
                  number !== null &&
                  void client
                    .addEstimateActual(estimate.id, number)
                    .then(() => (setTyped({ ...typed, [estimate.id]: '' }), load()))
                    .catch(onFail)
                }
              >
                {t('do.workLesson.addActual')}
              </button>
            </span>
          </div>
        );
      })}
    </section>
  );
}

/** 試玩筆記: one sentence, on a quest of this project or on none, kept as a confirmed result. */
export function PlayNote({ client, projectId, quests, questId = null, onFail }: { client: ApiClient; projectId: string; quests: Quest[]; questId?: string | null; onFail(error: unknown): void }) {
  const [text, setText] = useState('');
  const [on, setOn] = useState<string>(questId ?? '');
  const [kept, setKept] = useState<string | null>(null);
  const open = quests.filter((quest) => quest.projectId === projectId && quest.acceptedAt === null);
  const length = [...text.trim()].length;
  return (
    <form
      className="workles__note"
      data-testid="play-note"
      onSubmit={(event) => {
        event.preventDefault();
        if (length === 0 || length > 200) return;
        void client
          .playNote(projectId, text.trim(), on === '' ? null : on)
          .then(() => (setKept(text.trim()), setText('')))
          .catch(onFail);
      }}
    >
      <b className="workles__noteName">{t('name.workLesson.playNote')}</b>
      <input className="input workles__noteText" data-testid="play-note-text" maxLength={200} aria-label={t('name.workLesson.playNote')} value={text} onChange={(event) => (setText(event.target.value), setKept(null))} />
      <select className="input workles__noteQuest" data-testid="play-note-quest" aria-label={t('name.workLesson.noteOn')} value={on} onChange={(event) => setOn(event.target.value)}>
        <option value="">{t('name.workLesson.noQuest')}</option>
        {open.map((quest) => (
          <option key={quest.id} value={quest.id}>
            {quest.title}
          </option>
        ))}
      </select>
      <button className="button" type="submit" data-testid="play-note-keep" disabled={length === 0}>
        {t('do.workLesson.note')}
      </button>
      {kept && (
        <span className="workles__hint" role="status" data-testid="play-note-kept">
          {t('say.workLesson.kept', { title: kept })}
        </span>
      )}
    </form>
  );
}
