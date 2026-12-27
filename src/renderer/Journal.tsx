import { useEffect, useState } from 'react';
import type { Journal as JournalData, Role } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { t } from './i18n.ts';
import { minutesOf } from './QuestBits.tsx';
import { StampRow } from './Trail.tsx';

/** "2026-11-15" for a local date. */
const dayKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

/**
 * Today's Journal (ability five): every stamp of one day, across all projects, in order; another
 * day can be chosen, and the list narrowed to a project or a member. The line at the bottom is
 * counted, not written by anything.
 */
export function Journal({ client, data, roles }: { client: ApiClient; data: LiveData; roles: Role[] }) {
  const [day, setDay] = useState(() => dayKey(new Date()));
  const [projectId, setProjectId] = useState('');
  const [memberId, setMemberId] = useState('');
  const [journal, setJournal] = useState<JournalData | null>(null);
  const { onEvent } = data;
  const [version, setVersion] = useState(0);

  useEffect(() => onEvent((event) => (event.topic === 'quest.changed' || event.topic === 'member.now') && setVersion((value) => value + 1)), [onEvent]);
  useEffect(() => {
    const from = new Date(`${day}T00:00:00`);
    if (Number.isNaN(from.getTime())) return;
    const until = new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1);
    let stale = false;
    void client
      .getJournal(from.toISOString(), until.toISOString())
      .then((result) => !stale && setJournal(result))
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [client, day, version]);

  const members = Object.values(data.members).flat();
  const shown = (journal?.items ?? []).filter(
    (stamp) => (projectId === '' || stamp.projectId === projectId) && (memberId === '' || stamp.actor === memberId || stamp.from === memberId || stamp.to === memberId),
  );
  const worked = (journal?.stats.worked ?? []).filter((entry) => (projectId === '' || entry.projectId === projectId) && (memberId === '' || entry.memberId === memberId));
  const direct = shown.filter((stamp) => stamp.route === 'direct').length;
  const letThrough = shown.filter((stamp) => stamp.kind === 'let-through').length;

  return (
    <div className="journal" data-testid="journal">
      <div className="journal__filters">
        <input className="input" type="date" data-testid="journal-day" aria-label={t('name.journal.day')} value={day} onChange={(event) => setDay(event.target.value)} />
        <select className="input" data-testid="journal-project" aria-label={t('name.project.plural')} value={projectId} onChange={(event) => setProjectId(event.target.value)}>
          <option value="">{t('name.journal.allProjects')}</option>
          {data.projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}
            </option>
          ))}
        </select>
        <select className="input" data-testid="journal-member" aria-label={t('name.member.plural')} value={memberId} onChange={(event) => setMemberId(event.target.value)}>
          <option value="">{t('name.journal.allMembers')}</option>
          {members
            .filter((member) => projectId === '' || member.projectId === projectId)
            .map((member) => (
              <option key={member.id} value={member.id}>
                {member.name}
              </option>
            ))}
        </select>
      </div>

      {shown.length === 0 ? (
        <p className="empty" data-testid="journal-empty">
          {t('say.journal.empty')}
        </p>
      ) : (
        <ol className="trail" data-testid="journal-stamps">
          {shown.map((stamp) => (
            <StampRow key={stamp.number} stamp={stamp} roles={roles} members={members} questTitle={stamp.questTitle} />
          ))}
        </ol>
      )}

      <p className="journal__stats" data-testid="journal-stats" data-direct={direct} data-let-through={letThrough}>
        <span>{t('say.journal.direct', { count: direct })}</span>
        <span>{t('say.journal.letThrough', { count: letThrough })}</span>
        {worked.map((entry) => (
          <span key={entry.memberId} data-testid="journal-worked" data-member={entry.memberId}>
            {t('say.journal.worked', { name: entry.memberName, minutes: minutesOf(entry.ms) })}
          </span>
        ))}
      </p>
    </div>
  );
}
