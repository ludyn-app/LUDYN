import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { ProjectMilestone, ProjectProgress } from '../../shared/progress.ts';
import { getLocale, t } from '../i18n.ts';

// Milestones on the progress page: the next one beside the count, all of them in a list, and the dialog that sets a
// name and what has to be done. No deadline anywhere.

const dayOf = (at: string) => new Date(at).toLocaleDateString(getLocale(), { dateStyle: 'medium' });

/** What is left of one, or the day it was reached. */
function leftWords(milestone: ProjectMilestone): string {
  if (milestone.reachedAt !== null) return t('say.milestone.reached', { day: dayOf(milestone.reachedAt) });
  const [n, chapters] = [milestone.questsLeft.length, milestone.chaptersLeft.length];
  if (n > 0 && chapters > 0) return t('say.milestone.leftBoth', { n, chapters });
  if (chapters > 0) return t('say.milestone.leftChapters', { chapters });
  return n > 0 ? t('say.milestone.left', { n }) : t('say.milestone.nothingYet');
}

export function NextMilestone({ milestones, open, onToggle }: { milestones: ProjectMilestone[]; open: boolean; onToggle(): void }) {
  if (milestones.length === 0) return null;
  const next = milestones.find((one) => one.reachedAt === null);
  return (
    <button className="prog__mile" data-testid="next-milestone" aria-expanded={open} onClick={onToggle}>
      <span className="prog__why">{t(next ? 'name.milestone.next' : 'name.milestone.allReached')}</span>
      <b>{(next ?? milestones.at(-1)!).name}</b>
      <span>{leftWords(next ?? milestones.at(-1)!)}</span>
      <span className="prog__go">{t(open ? 'do.next.fold' : 'do.milestone.seeAll')}</span>
    </button>
  );
}

/** Every milestone with what is left of it, and the buttons that change it. */
export function MilestoneList({ progress, onEdit, onMove, onRemove }: { progress: ProjectProgress; onEdit(milestone: ProjectMilestone): void; onMove(milestone: ProjectMilestone, position: number): void; onRemove(milestone: ProjectMilestone): void }) {
  const titles = new Map([...progress.chapters.flatMap((chapter) => [[chapter.chapterId, chapter.title] as const, ...chapter.quests.map((quest) => [quest.questId, quest.title] as const)]), ...progress.unlinked.map((quest) => [quest.questId, quest.title] as const)]);
  return (
    <section className="prog__box prog__sec" data-testid="milestone-list">
      <h2>{t('name.milestone.all')}</h2>
      <ol>
        {progress.milestones.map((milestone, index) => {
          const left = [...milestone.questsLeft.map((id) => titles.get(id) ?? ''), ...milestone.chaptersLeft.map((id) => t('say.milestone.chapterNoQuest', { chapter: titles.get(id) ?? '' }))];
          return (
            <li key={milestone.id} className="prog__stone" data-testid="milestone" data-reached={milestone.reachedAt !== null}>
              <div>
                <b>{milestone.name}</b> <span className="prog__state">{leftWords(milestone)}</span>
                {left.length > 0 && <p className="prog__why">{left.join(t('say.listSeparator'))}</p>}
              </div>
              <span className="prog__stoneacts">
                {progress.milestones.length > 1 && (
                  <>
                    <button className="button prog__small" aria-label={t('do.milestone.up', { name: milestone.name })} disabled={index === 0} onClick={() => onMove(milestone, index - 1)}>
                      ↑
                    </button>
                    <button className="button prog__small" aria-label={t('do.milestone.down', { name: milestone.name })} disabled={index === progress.milestones.length - 1} onClick={() => onMove(milestone, index + 1)}>
                      ↓
                    </button>
                  </>
                )}
                <button className="button prog__small" data-testid="milestone-edit" onClick={() => onEdit(milestone)}>
                  {t('do.milestone.edit')}
                </button>
                <button className="button button--danger prog__small prog__apart" data-testid="milestone-remove" onClick={() => onRemove(milestone)}>
                  {t('do.milestone.remove')}
                </button>
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Veil({ label, testId, onClose, children }: { label: string; testId: string; onClose(): void; children: ReactNode }) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && close.current();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className="prog__veil" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="prog__box prog__dialog" role="dialog" aria-modal="true" aria-label={label} data-testid={testId}>
        {children}
      </div>
    </div>
  );
}

export function MilestoneDialog({ progress, milestone, onSave, onClose }: { progress: ProjectProgress; milestone: ProjectMilestone | null; onSave(input: { name: string; chapterIds: string[]; questIds: string[] }): Promise<void>; onClose(): void }) {
  const [name, setName] = useState(milestone?.name ?? '');
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set([...(milestone?.chapterIds ?? []), ...(milestone?.questIds ?? [])]));
  const [busy, setBusy] = useState(false);
  // A deleted chapter is offered only where it was picked before.
  const chapters = progress.chapters.filter((chapter) => chapter.state !== 'deleted' || milestone?.chapterIds.includes(chapter.chapterId));
  // A quest picked while it had no chapter stays in the list after it got one.
  const single = [...new Map([...progress.unlinked, ...progress.chapters.flatMap((chapter) => chapter.quests).filter((quest) => milestone?.questIds.includes(quest.questId))].map((quest) => [quest.questId, quest])).values()];
  const [withQuests, setWithQuests] = useState(single.some((quest) => picked.has(quest.questId)) || chapters.length === 0);
  const toggle = (id: string) =>
    setPicked((before) => {
      const next = new Set(before);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const ready = name.trim() !== '' && picked.size > 0;
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    void onSave({ name: name.trim(), chapterIds: chapters.map((one) => one.chapterId).filter((id) => picked.has(id)), questIds: single.map((one) => one.questId).filter((id) => picked.has(id)) }).finally(() => setBusy(false));
  };
  const row = (id: string, title: string, side: string) => (
    <label key={id} data-testid="milestone-pick" data-id={id}>
      <input type="checkbox" checked={picked.has(id)} onChange={() => toggle(id)} />
      <span className="prog__title">{title}</span>
      <span className="prog__who">{side}</span>
    </label>
  );
  const label = t(milestone ? 'name.milestone.edit' : 'name.milestone.new');
  return (
    <Veil label={label} testId="milestone-dialog" onClose={onClose}>
      <form onSubmit={save}>
        <h2>{label}</h2>
        <label className="prog__field">
          {t('name.milestone.name')}
          <input className="input" type="text" autoFocus maxLength={40} value={name} data-testid="milestone-name" onChange={(event) => setName(event.target.value)} />
        </label>
        <div>
          <h3>{t('name.milestone.scope')}</h3>
          <p className="prog__why">{t('say.milestone.scope')}</p>
        </div>
        <div className="prog__pick">
          {chapters.map((chapter) => {
            const done = chapter.quests.filter((quest) => quest.standing === 'accepted').length;
            return row(chapter.chapterId, chapter.title, chapter.quests.length > 0 ? t('name.progress.done', { done, total: chapter.quests.length }) : chapter.dropped > 0 ? t('state.progress.dropped', { n: chapter.dropped }) : t(chapter.noQuestNeeded ? 'state.progress.noQuestNeeded' : 'state.progress.noQuest'));
          })}
          {withQuests && single.map((quest) => row(quest.questId, quest.title, t('name.progress.unlinked')))}
          {chapters.length === 0 && single.length === 0 && <p className="prog__why">{t('say.milestone.nothingToPick')}</p>}
        </div>
        {!withQuests && single.length > 0 && (
          <button type="button" className="button prog__small" data-testid="milestone-more" onClick={() => setWithQuests(true)}>
            {t('do.milestone.pickQuests', { n: single.length })}
          </button>
        )}
        <p className="prog__why">{t('say.milestone.noDeadline')}</p>
        <div className="prog__foot">
          <button type="submit" className="button button--primary prog__main" data-testid="milestone-save" disabled={!ready || busy}>
            {t(milestone ? 'do.milestone.save' : 'do.milestone.create')}
          </button>
          <button type="button" className="button prog__cancel" onClick={onClose}>
            {t('do.cancel')}
          </button>
        </div>
      </form>
    </Veil>
  );
}

export function MilestoneRemoveAsk({ milestone, onRemove, onClose }: { milestone: ProjectMilestone; onRemove(): void; onClose(): void }) {
  return (
    <Veil label={t('ask.milestone.remove', { name: milestone.name })} testId="milestone-remove-ask" onClose={onClose}>
      <h2>{t('ask.milestone.remove', { name: milestone.name })}</h2>
      <p>{t('say.milestone.remove')}</p>
      <div className="prog__foot prog__foot--danger">
        <button type="button" className="button button--danger" data-testid="milestone-remove-yes" onClick={onRemove}>
          {t('do.milestone.remove')}
        </button>
        <button type="button" className="button" autoFocus onClick={onClose}>
          {t('do.cancel')}
        </button>
      </div>
    </Veil>
  );
}
