import { useEffect, useState } from 'react';
import type { Project } from '../../shared/api-types.ts';
import type { QuestDraft } from '../../shared/outside.ts';
import type { ApiClient } from '../api.ts';
import type { LiveData } from '../data.ts';
import { AdviceCast, AdviceLine, AdviceReminder, useAssignAdvice } from '../AssignAdvice.tsx';
import { t } from '../i18n.ts';
import { failureText } from '../ui.tsx';
import './outside.css';

// What the member outside every project sent to a project: a draft is made a quest, or dropped, here in the quest log
// and nowhere else.

export function QuestDrafts({ client, data, projects }: { client: ApiClient; data: LiveData; projects: Project[] }) {
  const [drafts, setDrafts] = useState<QuestDraft[]>([]);
  const key = projects.map((project) => project.id).join(',');
  useEffect(() => {
    let gone = false;
    const load = () => void Promise.all(key.split(',').filter(Boolean).map((id) => client.questDrafts(id).catch(() => []))).then((lists) => !gone && setDrafts(lists.flat()));
    load();
    const off = data.onEvent((event) => (event.topic === 'quest-drafts.changed' ? load() : undefined));
    return () => {
      gone = true;
      off();
    };
  }, [client, data.onEvent, data.connection, key]);
  return (
    <>
      {drafts.map((draft) => (
        <Draft key={draft.id} client={client} data={data} draft={draft} project={projects.find((project) => project.id === draft.projectId)} />
      ))}
    </>
  );
}

function Draft({ client, data, draft, project }: { client: ApiClient; data: LiveData; draft: QuestDraft; project: Project | undefined }) {
  const members = data.members[draft.projectId] ?? [];
  const [memberId, setMemberId] = useState(draft.assigneeId ?? members[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const advising = useAssignAdvice({ client, data, project, members, memberId, title: draft.title, text: draft.text, onMember: (member) => setMemberId(member.id) });
  const settle = (work: Promise<unknown>) => {
    setBusy(true);
    return work.catch((error: unknown) => {
      setProblem(failureText(error));
      setBusy(false);
    });
  };
  const make = (scopeConfirmed: boolean) => settle(client.makeQuestDraft(draft.id, memberId, scopeConfirmed));
  return (
    <section className="questdraft" data-testid="quest-draft" data-draft={draft.id}>
      <div className="outside__row">
        <span className="outside__kind">{t('state.outside.draft')}</span>
        <b>{draft.title}</b>
        <span className="outside__small">{project?.name ?? ''}</span>
      </div>
      <p className="outside__small">{t('say.outside.sentBy', { name: draft.from })}</p>
      <label className="outside__row">
        <span>{t('name.runSheet.toMember')}</span>
        <select className="input" data-testid="quest-draft-to" value={memberId} onChange={(event) => setMemberId(event.target.value)}>
          {members.map((member) => (
            <option key={member.id} value={member.id}>
              {member.name}
            </option>
          ))}
        </select>
      </label>
      <AdviceLine advising={advising} />
      {members.length === 0 && (
        <p className="outside__small" data-testid="quest-draft-nobody">
          {t('fail.commit_message_no_member')}
        </p>
      )}
      {draft.text !== '' && <p>{draft.text}</p>}
      {problem && (
        <p className="form__error" role="alert">
          {problem}
        </p>
      )}
      <AdviceReminder advising={advising} send={make} />
      <AdviceCast advising={advising} />
      <div className="outside__row">
        {!advising.stopped && (
          <button type="button" className="button" data-testid="quest-draft-make" ref={advising.sendButton} disabled={busy || memberId === ''} onClick={() => void advising.check(make)}>
            {t('do.outside.make')}
          </button>
        )}
        <button type="button" className="button" data-testid="quest-draft-drop" disabled={busy} onClick={() => settle(client.dropQuestDraft(draft.id))}>
          {t('do.intake.dismiss')}
        </button>
      </div>
    </section>
  );
}
