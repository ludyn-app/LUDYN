import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Project } from '../../shared/api-types.ts';
import { STANDINGS, type NextRule, type NextStep, type NextSteps, type NextTarget, type ProgressChapter, type ProgressQuest, type ProjectMilestone, type ProjectProgress, type QuestStanding } from '../../shared/progress.ts';
import { isIdle, workRows } from '../../shared/work-list.ts';
import type { ApiClient } from '../api.ts';
import { useNow, type LiveData } from '../data.ts';
import { t, type MessageKey } from '../i18n.ts';
import { failureText } from '../ui.tsx';
import { MilestoneDialog, MilestoneList, MilestoneRemoveAsk, NextMilestone } from './Milestones.tsx';
import { STEPS_SHOWN, stampCard, stepLines } from './view.ts';
import { manyWords, SIGN, skippedName, STANDING_NAME, standingWords, stepWords } from './words.ts';
import { WorkBoard } from './WorkBoard.tsx';
import './progress.css';

// 進度: how far the project is and what to do next, worked out by core from the records each time. Nothing is kept here.
// The page reads again when something it counts changes.

/** Events that change what the page counts; several close together are one reading. */
const TOPICS = ['work.', 'quest.', 'desk.', 'drawer.', 'sheet.', 'style-book.', 'progress.', 'design.', 'member.', 'shelf.', 'store.', 'art.', 'play.', 'proofs.', 'runSheetEntry.'];
const READ_AFTER_MS = 300;

function useProgress(client: ApiClient, data: LiveData, projectId: string) {
  const [read, setRead] = useState<{ progress: ProjectProgress; next: NextSteps; notStarted: number } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const turn = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++turn.current;
    try {
      const [progress, next, work] = await Promise.all([client.projectProgress(projectId), client.nextSteps(projectId), client.workList(projectId)]);
      if (mine !== turn.current) return;
      setRead({ progress, next, notStarted: workRows(work).filter((one) => one.quest === null && isIdle(one) && one.column !== 'underWay').length });
      setFailure(null);
    } catch (error) {
      if (mine === turn.current) setFailure(failureText(error));
    }
  }, [client, projectId]);
  useEffect(() => {
    void reload();
    return () => void turn.current++;
  }, [reload]);
  const { onEvent } = data;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = onEvent((event) => {
      if (!TOPICS.some((topic) => event.topic.startsWith(topic))) return;
      // The first one starts the wait and the others join it, so a busy crew never holds the page back.
      timer ??= setTimeout(() => {
        timer = undefined;
        void reload();
      }, READ_AFTER_MS);
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [onEvent, reload]);
  return { read, failure, reload, setFailure };
}

interface Props {
  client: ApiClient;
  data: LiveData;
  project: Project;
  /** To the place where a step is dealt with. */
  onGo(target: NextTarget): void;
  /** The board is in front, or not any more: it wants the whole width. */
  onBoard?(open: boolean): void;
}

const Cell = ({ standing, small = false }: { standing: QuestStanding; small?: boolean }) => (
  <span className="prog__cell" data-standing={standing} data-small={small} title={t(STANDING_NAME[standing])} aria-hidden="true">
    {SIGN[standing]}
  </span>
);

type Tab = 'overview' | 'work';
/** The tab each project was left on, while LUDYN is open. */
const leftOn = new Map<string, Tab>();

/** Two tabs: how far it is, and the board of every piece of work. */
export function ProgressPage(props: Props) {
  const { project, onBoard } = props;
  const [tab, setTab] = useState<Tab>(leftOn.get(project.id) ?? 'overview');
  const [opened, setOpened] = useState<string | null>(null);
  useEffect(() => {
    onBoard?.(tab === 'work');
    return () => onBoard?.(false);
  }, [tab, onBoard]);
  const turnTo = (next: Tab, workId: string | null = null) => {
    leftOn.set(project.id, next);
    setOpened(workId);
    setTab(next);
  };
  const tabs = (
    <span className="worktabs" role="tablist">
      {(['overview', 'work'] as const).map((one) => (
        <button key={one} type="button" role="tab" aria-selected={tab === one} data-testid={`progress-tab-${one}`} onClick={() => turnTo(one)}>
          {t(one === 'overview' ? 'name.progress.overview' : 'name.work')}
        </button>
      ))}
    </span>
  );
  const onGo = (target: NextTarget) => (target.page === 'progress' ? turnTo('work', target.workId) : props.onGo(target));
  return tab === 'work' ? <WorkBoard {...props} tabs={tabs} first={opened} /> : <Overview {...props} onGo={onGo} tabs={tabs} onWork={() => turnTo('work')} />;
}

function Overview({ client, data, project, onGo, tabs, onWork }: Props & { tabs: ReactNode; onWork(): void }) {
  const now = useNow();
  const { read, failure, reload, setFailure } = useProgress(client, data, project.id);
  const act = (action: Promise<unknown>) => void action.then(reload, (error: unknown) => setFailure(failureText(error)));
  const toQuest = (quest: ProgressQuest) => onGo(quest.deskItemId ? { page: 'desk', itemId: quest.deskItemId } : { page: 'quests', questId: quest.questId });

  const [stonesOpen, setStonesOpen] = useState(false);
  const [editing, setEditing] = useState<{ milestone: ProjectMilestone | null } | null>(null);
  const [removing, setRemoving] = useState<ProjectMilestone | null>(null);
  // A standing picked on the stamp card: the chapters then list only those; pressed again, everything.
  const [only, setOnly] = useState<QuestStanding | null>(null);
  const chaptersBox = useRef<HTMLDivElement | null>(null);
  const pick = (standing: QuestStanding) => {
    setOnly(only === standing ? null : standing);
    if (only !== standing) chaptersBox.current?.scrollIntoView({ block: 'nearest' });
  };

  const first = read?.next.items[0];
  const bare = read !== null && !read.progress.hasDoc && read.progress.counted.total === 0 && first?.rule === 'open_design_doc' ? first : null;
  return (
    <section className="page page--plain prog" data-testid="progress-page" data-ready={read !== null}>
      <header className="prog__head">
        <h1>
          {t('name.progress')} <small>{project.name}</small>
        </h1>
        {tabs}
        {read && !bare && (
          <button className="button" data-testid="milestone-add" onClick={() => setEditing({ milestone: null })}>
            {t('do.milestone.add')}
          </button>
        )}
      </header>
      {failure && (
        <p className="prog__failure" role="alert" data-testid="progress-failure">
          {failure}{' '}
          <button className="button prog__small" onClick={() => void reload()}>
            {t('do.progress.again')}
          </button>
        </p>
      )}
      {bare && (
        <section className="prog__box prog__bare" data-testid="progress-bare">
          <h2>{t('name.progress.bare')}</h2>
          <p>{t('say.progress.bare')}</p>
          <button className="button button--primary prog__main" data-testid="next-first-go" data-rule="open_design_doc" onClick={() => onGo(bare.target)}>
            {t('do.design.start')}
          </button>
        </section>
      )}
      {read && !bare && (
        <>
          <Summary progress={read.progress} notStarted={read.notStarted} onWork={onWork} only={only} onPick={pick} stonesOpen={stonesOpen} onStones={() => setStonesOpen(!stonesOpen)} />
          {stonesOpen && read.progress.milestones.length > 0 && (
            <MilestoneList progress={read.progress} onEdit={(milestone) => setEditing({ milestone })} onMove={(milestone, position) => act(client.changeMilestone(milestone.id, { position }))} onRemove={setRemoving} />
          )}
          <div className="prog__cols">
            <div className="prog__col">
              <Next next={read.next} now={now} onGo={onGo} onSkip={(rule) => act(client.skipStep(project.id, rule))} onBringBack={(rule) => act(client.bringBackStep(project.id, rule))} onWithout={(chapterId, without) => act(client.chapterWithoutWork(project.id, chapterId, without))} />
              {(read.progress.stuck.length > 0 || read.progress.membersAsking > 0) && <Stuck progress={read.progress} onOpen={toQuest} />}
            </div>
            <div ref={chaptersBox} className="prog__col">
              <Chapters progress={read.progress} only={only} onAll={() => setOnly(null)} onOpenQuest={toQuest} onOpenChapter={(chapterId) => onGo({ page: 'planning', tab: 'doc', chapterId })} />
            </div>
          </div>
        </>
      )}
      {editing && read && (
        <MilestoneDialog
          progress={read.progress}
          milestone={editing.milestone}
          onClose={() => setEditing(null)}
          onSave={async (input) => {
            try {
              await (editing.milestone ? client.changeMilestone(editing.milestone.id, input) : client.addMilestone(project.id, input));
              setEditing(null);
              await reload();
            } catch (error) {
              setEditing(null);
              setFailure(failureText(error));
            }
          }}
        />
      )}
      {removing && (
        <MilestoneRemoveAsk
          milestone={removing}
          onClose={() => setRemoving(null)}
          onRemove={() => {
            setRemoving(null);
            act(client.removeMilestone(removing.id));
          }}
        />
      )}
    </section>
  );
}

function Summary({ progress, notStarted, onWork, only, onPick, stonesOpen, onStones }: { progress: ProjectProgress; notStarted: number; onWork(): void; only: QuestStanding | null; onPick(standing: QuestStanding): void; stonesOpen: boolean; onStones(): void }) {
  const { counted } = progress;
  const card = stampCard(counted);
  return (
    <section className="prog__box prog__sum" data-testid="progress-summary" data-accepted={counted.byStanding.accepted} data-total={counted.total}>
      {counted.total === 0 ? (
        <p className="prog__count prog__count--none">
          {t('state.progress.none')}
          <small>{t('say.progress.none')}</small>
        </p>
      ) : (
        <>
          <p className="prog__count">
            {counted.byStanding.accepted}
            <em>{t('name.progress.ofTotal', { total: counted.total })}</em>
            <small>
              {t('name.progress.percent', { percent: counted.percent ?? 0 })}
              {notStarted > 0 && (
                <button type="button" className="prog__notstarted" data-testid="progress-not-started" onClick={onWork}>
                  {t('say.work.notStarted', { n: notStarted })}
                </button>
              )}
            </small>
          </p>
          <div className="prog__card">
            {card && (
              <div className="prog__cells">
                {card.cells.map((standing, index) => (
                  // The legend under it does the same with the keyboard.
                  <span key={index} className="prog__press" onClick={() => onPick(standing)}>
                    <Cell standing={standing} small={card.size === 'small'} />
                  </span>
                ))}
              </div>
            )}
            <ul className="prog__legend">
              {STANDINGS.map((standing) => (
                <li key={standing} data-none={counted.byStanding[standing] === 0}>
                  <button data-testid="legend" data-standing={standing} aria-pressed={only === standing} onClick={() => onPick(standing)}>
                    <Cell standing={standing} small />
                    {t(STANDING_NAME[standing])} {counted.byStanding[standing]}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
      <NextMilestone milestones={progress.milestones} open={stonesOpen} onToggle={onStones} />
      {notStarted > 0 && <p className="prog__note">{t('say.work.counting')}</p>}
      {progress.thisComputerOnly && <p className="prog__note">{t('say.progress.thisComputer')}</p>}
    </section>
  );
}

function Next({ next, now, onGo, onSkip, onBringBack, onWithout }: { next: NextSteps; now: number; onGo: Props['onGo']; onSkip(rule: NextRule): void; onBringBack(rule: NextRule): void; onWithout(chapterId: string, without: boolean): void }) {
  const [all, setAll] = useState(false);
  const [opened, setOpened] = useState<NextRule | null>(null);
  const { first, rest } = stepLines(next.items);
  const shown = all ? rest : rest.slice(0, STEPS_SHOWN - 1);
  const firstWords = first && stepWords(first, now);
  const skip = (step: NextStep) => {
    if (!step.skippable) return null;
    // Of the chapters nobody works on, only the one chapter is put away.
    const chapterId = step.rule === 'chapter_without_quest' && step.target.page === 'planning' && step.target.tab === 'doc' ? step.target.chapterId : null;
    return (
      <button className="button button--quiet prog__skip" data-testid="next-skip" data-rule={step.rule} onClick={() => (chapterId ? onWithout(chapterId, true) : onSkip(step.rule))}>
        {t(chapterId ? 'do.next.chapterWithoutWork' : 'do.next.skip')}
      </button>
    );
  };
  const one = (step: NextStep, key: string, n?: number) => {
    const words = stepWords(step, now);
    return (
      <li key={key} className="prog__step">
        <button className="prog__stepgo" data-testid="next-step" data-rule={step.rule} data-variant={step.variant} onClick={() => onGo(step.target)}>
          {n !== undefined && <span className="prog__n">{n}</span>}
          <b>{words.what}</b>
          <span className="prog__why">
            {words.why}
            {step.inNextMilestone && <span className="prog__tag prog__for">{t('state.next.inMilestone')}</span>}
          </span>
          <span className="prog__go">{words.go}</span>
        </button>
        {skip(step)}
      </li>
    );
  };
  return (
    <section className="prog__box prog__sec" data-testid="progress-next">
      <h2>
        {t('name.next')} {next.items.length > 1 && <small>{t('name.next.order')}</small>}
      </h2>
      {first && firstWords ? (
        <div className="prog__first" data-testid="next-first" data-rule={first.rule} data-variant={first.variant}>
          <b>{firstWords.what}</b>
          {first.inNextMilestone && <span className="prog__tag prog__for">{t('state.next.inMilestone')}</span>}
          <p>{firstWords.why}</p>
          <div className="prog__act">
            <button className="button button--primary prog__main" data-testid="next-first-go" data-rule={first.rule} onClick={() => onGo(first.target)}>
              {firstWords.go}
            </button>
            {skip(first)}
          </div>
        </div>
      ) : (
        <p data-testid="next-none">{next.inProgress > 0 ? t('say.next.noneGoing', { n: next.inProgress }) : t('say.next.none')}</p>
      )}
      <ol className="prog__steps">
        {shown.map((line, index) => {
          if (line.steps.length === 1) return one(line.steps[0]!, `${line.rule}:${index}`, index + 2);
          const words = manyWords(line.rule, line.steps);
          const open = opened === line.rule;
          return (
            <li key={line.rule} className="prog__step">
              <button className="prog__stepgo" data-testid="next-many" data-rule={line.rule} aria-expanded={open} onClick={() => setOpened(open ? null : line.rule)}>
                <span className="prog__n">{index + 2}</span>
                <b>{words.what}</b>
                <span className="prog__why">{words.why}</span>
                <span className="prog__go">{t(open ? 'do.next.fold' : 'do.next.unfold')}</span>
              </button>
              {open && <ol className="prog__steps prog__steps--in">{line.steps.map((step, at) => one(step, String(at)))}</ol>}
            </li>
          );
        })}
      </ol>
      {rest.length > STEPS_SHOWN - 1 && (
        <button className="button button--quiet prog__more" data-testid="next-more" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? t('do.next.fold') : t('do.next.more', { n: rest.length - shown.length })}
        </button>
      )}
      {next.skipped.length + next.chaptersWithoutWork.length > 0 && (
        <div className="prog__skipped" data-testid="next-skipped">
          <h3>{t('name.next.skipped')}</h3>
          {next.skipped.map((rule) => (
            <p key={rule} data-rule={rule}>
              {skippedName(rule)}
              <button className="button prog__small" onClick={() => onBringBack(rule)}>
                {t('do.next.bringBack')}
              </button>
            </p>
          ))}
          {next.chaptersWithoutWork.map(({ chapterId, title }) => (
            <p key={chapterId} data-chapter={chapterId}>
              {t('name.next.skippedChapter', { chapter: title })}
              <button className="button prog__small" onClick={() => onWithout(chapterId, false)}>
                {t('do.next.bringBack')}
              </button>
            </p>
          ))}
        </div>
      )}
    </section>
  );
}

function Stuck({ progress, onOpen }: { progress: ProjectProgress; onOpen(quest: ProgressQuest): void }) {
  const chapterOf = (quest: ProgressQuest) => progress.chapters.find((chapter) => chapter.quests.some((one) => one.questId === quest.questId))?.title;
  const why = (quest: ProgressQuest) =>
    [
      quest.standing === 'sent_back' && quest.holder ? t('say.progress.sentBackTo', { name: quest.holder.name }) : quest.from ? t('say.progress.from', { name: quest.from.name }) : '',
      quest.partOf ? t('say.progress.partOf', { title: quest.partOf }) : (chapterOf(quest) ?? ''),
      quest.sentBackNote ? t('say.progress.sentBackNote', { note: quest.sentBackNote }) : '',
    ]
      .filter((part) => part !== '')
      .join(t('say.progress.join'));
  return (
    <section className="prog__box prog__sec" data-testid="progress-stuck">
      <h2>
        {t('name.progress.stuck')} {progress.stuck.length > 0 && <small>{progress.stuck.length}</small>}
      </h2>
      <ul>
        {progress.stuck.map((quest) => (
          <li key={quest.questId}>
            <button className="prog__row" data-testid="stuck-quest" data-quest={quest.questId} data-standing={quest.standing} onClick={() => onOpen(quest)}>
              <Cell standing={quest.standing} small />
              <b>{quest.title}</b>
              <span className="prog__tag" data-standing={quest.standing}>
                {standingWords(quest)}
              </span>
              <span className="prog__why">{why(quest)}</span>
            </button>
          </li>
        ))}
      </ul>
      {progress.membersAsking > 0 && <p className="prog__note">{t('say.progress.asking', { n: progress.membersAsking })}</p>}
    </section>
  );
}

const CHAPTER_STATE: Record<ProgressChapter['state'], MessageKey> = {
  not_written: 'state.design.not_written',
  draft: 'state.design.draft',
  questions_open: 'state.design.questions_open',
  ready: 'state.design.ready',
  deleted: 'state.progress.chapterDeleted',
};
/** Marked ready to build, and nothing was opened from it. */
const withoutQuest = (chapter: ProgressChapter) => chapter.state === 'ready' && chapter.quests.length === 0 && chapter.inDrawer === 0 && chapter.onBoard === 0 && chapter.dropped === 0 && !chapter.noQuestNeeded;
const joined = (parts: string[], between: MessageKey) => parts.filter((part) => part !== '').join(t(between));

function Chapters({ progress, only, onAll, onOpenQuest, onOpenChapter }: { progress: ProjectProgress; only: QuestStanding | null; onAll(): void; onOpenQuest(quest: ProgressQuest): void; onOpenChapter(chapterId: string): void }) {
  const n = progress.chapters.filter((chapter) => chapter.state !== 'deleted').length;
  const waiting = progress.chapters.filter(withoutQuest).length;
  const stateOf = (chapter: ProgressChapter) =>
    joined(
      [
        t(CHAPTER_STATE[chapter.state], { n: chapter.openItems }),
        withoutQuest(chapter) ? t('state.progress.noQuest') : chapter.noQuestNeeded && chapter.quests.length === 0 ? t('state.progress.noQuestNeeded') : '',
        chapter.redraftWaiting ? t('state.progress.redraft') : '',
        chapter.inDrawer > 0 ? t('state.progress.inDrawer', { n: chapter.inDrawer }) : '',
        chapter.onBoard > 0 ? t('state.progress.onBoard', { count: chapter.onBoard }) : '',
        chapter.dropped > 0 ?t('state.progress.dropped', { n: chapter.dropped }) : '',
      ],
      'say.progress.dot',
    );
  return (
    <section className="prog__box prog__sec" data-testid="progress-chapters">
      <h2>
        {t('name.progress.chapters')} {progress.hasDoc && <small>{waiting > 0 ? t('say.progress.chaptersWaiting', { n, waiting }) : t('say.progress.chapters', { n })}</small>}
      </h2>
      {only && (
        <p className="prog__note" data-testid="progress-only">
          {t('say.progress.only', { standing: t(STANDING_NAME[only]) })}{' '}
          <button className="button button--quiet" onClick={onAll}>
            {t('do.progress.showAll')}
          </button>
        </p>
      )}
      {progress.docProblem && (
        <p className="prog__note" data-testid="progress-doc-problem">
          {t('say.progress.docUnreadable')}
        </p>
      )}
      {only && progress.counted.byStanding[only] === 0 && <p className="prog__note">{t('say.progress.onlyNone')}</p>}
      {progress.chapters.filter((chapter) => only === null || chapter.quests.some((quest) => quest.standing === only)).map((chapter) => (
        <Group key={chapter.chapterId} only={only} id={chapter.chapterId} title={chapter.title} state={stateOf(chapter)} quests={chapter.quests} onOpenQuest={onOpenQuest} onOpen={chapter.state === 'deleted' ? null : () => onOpenChapter(chapter.chapterId)} />
      ))}
      {progress.unlinked.some((quest) => only === null || quest.standing === only) && <Group only={only} id="" title={t('name.progress.unlinked')} state="" quests={progress.unlinked} onOpenQuest={onOpenQuest} onOpen={null} />}
      {!progress.hasDoc && progress.unlinked.length === 0 && <p className="prog__note">{t('say.design.noDoc')}</p>}
      {progress.preparing > 0 && (
        <p className="prog__note" data-testid="progress-preparing">
          {t('say.progress.preparing', { n: progress.preparing })}
        </p>
      )}
    </section>
  );
}

/** One chapter: its stamp card, the quests still open, and the accepted ones folded into a line. */
function Group({ id, only, title, state, quests, onOpen, onOpenQuest }: { id: string; only: QuestStanding | null; title: string; state: string; quests: ProgressQuest[]; onOpen: (() => void) | null; onOpenQuest(quest: ProgressQuest): void }) {
  const [showDone, setShowDone] = useState(false);
  const done = quests.filter((quest) => quest.standing === 'accepted');
  const open = quests.filter((quest) => quest.standing !== 'accepted');
  const shownOpen = open.filter((quest) => only === null || quest.standing === only);
  const line = (quest: ProgressQuest) => (
    <li key={quest.questId}>
      <button className="prog__quest" data-testid="chapter-quest" data-quest={quest.questId} data-standing={quest.standing} onClick={() => onOpenQuest(quest)}>
        <Cell standing={quest.standing} small />
        <span className="prog__title">{quest.title}</span>
        <span className="prog__who">{joined([quest.holder?.name ?? quest.from?.name ?? '', quest.parts.out > 0 ? t('say.quest.parts', { out: quest.parts.out, back: quest.parts.back }) : ''], 'say.progress.dot')}</span>
        <span className="prog__tag" data-standing={quest.standing}>
          {standingWords(quest)}
        </span>
      </button>
    </li>
  );
  return (
    <section className="prog__chap" data-testid="progress-chapter" data-chapter={id} data-done={done.length} data-total={quests.length}>
      <header>
        {onOpen ? (
          <button className="prog__chapname" onClick={onOpen}>
            {title}
          </button>
        ) : (
          <span className="prog__chapname">{title}</span>
        )}
        <span className="prog__state">{state}</span>
        <span className="prog__cells">{quests.length <= 12 && [...done, ...open].map((quest) => <Cell key={quest.questId} standing={quest.standing} small />)}</span>
        <span className="prog__num">{quests.length > 0 ? t('name.progress.done', { done: done.length, total: quests.length }) : '—'}</span>
      </header>
      {shownOpen.length > 0 && <ul>{shownOpen.map(line)}</ul>}
      {done.length > 0 && only === null && (
        <button className="button button--quiet prog__more" data-testid="chapter-done" aria-expanded={showDone} onClick={() => setShowDone(!showDone)}>
          {t('do.progress.doneOnes', { n: done.length })}
        </button>
      )}
      {(only === null ? showDone : only === 'accepted') && done.length > 0 && <ul>{done.map(line)}</ul>}
    </section>
  );
}
