import type { OutsideCard, OutsideProjectNow } from '../../shared/outside.ts';
import { getLocale, t } from '../i18n.ts';
import { formatDuration } from '../ui.tsx';
import type { OutsideProps } from './OutsideColumn.tsx';

// What the member outside every project did, at that point of the conversation. None of these makes a quest, accepts
// anything or answers a member: they say where to go, and the one question is whether she may read a project once.

const TAG_KIND: Record<string, 'done' | 'off'> = { taken_back: 'off', made: 'done', dropped: 'off', allowed: 'done', refused: 'off', closed: 'off' };

const timeOf = (iso: string) => new Intl.DateTimeFormat(getLocale(), { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));

export function OutsideCardView({ card, client, data, view, now, attempt, onOpenScrap, onOpenProject, onOpenQuests, onOpenMember }: OutsideProps & { card: OutsideCard; attempt(work: Promise<unknown>): void }) {
  const zh = getLocale() === 'zh-TW';
  const colon = zh ? '：' : ': ';
  const dot = zh ? '・' : ' · ';
  const projectId = card.projectId !== null && card.projectName !== null ? card.projectId : null;
  const title = [card.projectName, String(card.data['title'] ?? '')].filter(Boolean).join(colon);
  const tag = (words: string) => (
    <span className="outside__kind" data-kind={TAG_KIND[card.state]}>
      {words}
    </span>
  );

  if (card.kind === 'jotted') {
    const kept = card.state === 'kept';
    return (
      <section className="outside__card" data-testid="outside-card" data-kind="jotted" data-state={card.state}>
        <h4>
          {tag(kept ? t('name.outside.jotted') : t('state.outside.takenBack'))} {title}
        </h4>
        {kept && <p className="outside__small">{t('say.outside.jotted', { name: String(card.data['by'] ?? view.name) })}</p>}
        {kept && projectId && (
          <div className="outside__row">
            <button type="button" className="button" data-testid="outside-jot-open" onClick={() => onOpenScrap(projectId, card.ref!)}>
              {t('do.project.open')}
            </button>
            <button type="button" className="button" data-testid="outside-jot-take-back" onClick={() => attempt(client.takeBackOutsideJot(card.id))}>
              {t('do.bench.takeBack')}
            </button>
          </div>
        )}
      </section>
    );
  }

  if (card.kind === 'projects') {
    const projects = (card.data['projects'] ?? []) as OutsideProjectNow[];
    return (
      <section className="outside__card" data-testid="outside-card" data-kind="projects">
        <h4>{tag(t('name.outside.projects'))}</h4>
        {projects.map((project) => {
          const there = data.projects.some((one) => one.id === project.id);
          return (
            <div key={project.id}>
              <div className="outside__project" data-testid="outside-project">
                <b>{project.name}</b>
                <span>
                  {t('name.office.needsYou')} {t('say.office.memberCount', { count: project.needsYou })}
                  {project.working > 0 && `${dot}${t('name.stamp.working')} ${t('say.office.memberCount', { count: project.working })}`}
                </span>
                {there && (
                  <button type="button" className="button" data-testid="outside-go-see" onClick={() => onOpenProject(project.id)}>
                    {t('do.outside.goSee')}
                  </button>
                )}
              </div>
              {project.asking.map((one) => (
                <div className="outside__project outside__project--asking" key={one.id} data-testid="outside-asking">
                  <span>{[[data.roles.find((role) => role.id === one.roleId)?.title, one.name].filter(Boolean).join(' '), t('state.member.asking'), t('say.member.waited', { time: formatDuration(Math.max(0, now - Date.parse(one.since))) })].join(dot)}</span>
                  {there && (
                    <button type="button" className="button" data-testid="outside-go-answer" onClick={() => onOpenMember(project.id, one.id)}>
                      {t('do.outside.answer')}
                    </button>
                  )}
                </div>
              ))}
            </div>
          );
        })}
        <p className="outside__small">{t('say.outside.asOf', { time: timeOf(card.at) })}</p>
      </section>
    );
  }

  if (card.kind === 'draft') {
    return (
      <section className="outside__card" data-testid="outside-card" data-kind="draft" data-state={card.state}>
        <h4>
          {tag(card.state === 'made' ? t('state.outside.made') : card.state === 'dropped' ? t('state.outside.dropped') : t('name.outside.sent'))} {title}
        </h4>
        {card.state === 'waiting' && <p className="outside__small">{t('say.outside.sent')}</p>}
        {projectId && (
          <div className="outside__row">
            <button type="button" className="button" data-testid="outside-see-quests" onClick={() => onOpenQuests(projectId)}>
              {t('do.outside.seeQuests')}
            </button>
          </div>
        )}
      </section>
    );
  }

  return (
    <section className="outside__card" data-testid="outside-card" data-kind="read" data-state={card.state}>
      <h4>
        {tag(card.state === 'waiting' ? t('name.outside.wantsRead') : card.state === 'allowed' ? t('state.outside.allowed') : t('state.outside.notAllowed'))} {card.projectName}
      </h4>
      <p>
        {t('name.outside.why')}
        {colon}
        {String(card.data['why'] ?? '')}
      </p>
      {card.state === 'waiting' && <p className="outside__small">{t('say.outside.cannotChange')}</p>}
      {card.state === 'waiting' && (
        <div className="outside__row">
          <button type="button" className="button" data-testid="outside-read-yes" onClick={() => attempt(client.answerOutsideRead(card.id, true))}>
            {t('do.outside.allowRead')}
          </button>
          <button type="button" className="button" data-testid="outside-read-no" onClick={() => attempt(client.answerOutsideRead(card.id, false))}>
            {t('do.intake.dismiss')}
          </button>
        </div>
      )}
    </section>
  );
}
