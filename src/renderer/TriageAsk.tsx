import { useEffect, useState } from 'react';
import type { Member, TriageReady } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { t } from './i18n.ts';
import { failureText } from './ui.tsx';

// "Ask {name} first" on a request slip or a scrap: the user's click hands it to the project's resident assistant.
// Turned off, with the reason, when she is not in the project, not running, or her CLI cannot use LUDYN's tools.

type Open = Record<string, TriageReady['open']>;

/** The matters still with the assistant in these projects, kept up to date. */
export function useTriageOpen(client: ApiClient, data: LiveData, projectIds: string[]): Open {
  const [open, setOpen] = useState<Open>({});
  const key = [...new Set(projectIds.filter(Boolean))].sort().join(' ');
  useEffect(() => {
    let alive = true;
    const ids = key === '' ? [] : key.split(' ');
    const load = () =>
      void Promise.all(ids.map((id) => client.triageReady(id).then((ready) => [id, ready.open] as const)))
        .then((pairs) => alive && setOpen(Object.fromEntries(pairs)))
        .catch(() => undefined);
    load();
    const stop = data.onEvent((event) => (event.topic === 'triage.changed' ? load() : undefined));
    return () => {
      alive = false;
      stop();
    };
  }, [client, data.onEvent, key]);
  return open;
}

/** Why she cannot be asked now, or null; worked out from what the window knows (her membership, CLI and session). */
export function assistantOf(data: LiveData, projectId: string): { member: Member | null; why: string | null } {
  const member = (data.members[projectId] ?? []).find((one) => one.roleId === 'assistant') ?? null;
  if (!member) return { member, why: t('say.triage.noAssistant') };
  if (member.session?.state !== 'running') return { member, why: t('say.triage.notRunning', { name: member.name }) };
  if (member.toolsMissing) return { member, why: t('say.triage.noTools', { name: member.name }) };
  return { member, why: null };
}

export function TriageAsk({ client, data, projectId, source, sourceRef, asker, open }: { client: ApiClient; data: LiveData; projectId: string; source: 'slip' | 'scrap'; sourceRef: string; asker?: Member; open: Open }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { member, why } = assistantOf(data, projectId);
  // Her own slip does not go to her; with no assistant in the project there is nothing to offer.
  if (!member || asker?.id === member.id) return null;
  const withHer = (open[projectId] ?? []).find((one) => one.source === source && one.sourceRef === sourceRef);
  if (withHer) {
    return (
      <p className="triage__ask">
        <span data-testid="triage-with-her" role="status">
          {t('say.triage.withHer', { name: member.name })}
        </span>{' '}
        {/* Not handed in yet: the user may take it back; then nothing takes effect. */}
        {withHer.state === 'asking' && (
          <button
            type="button"
            className="button button--quiet"
            data-testid="triage-take-back"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              setProblem(null);
              client
                .withdrawTriage(withHer.id)
                .catch((error: unknown) => setProblem(failureText(error)))
                .finally(() => setBusy(false));
            }}
          >
            {t('do.triage.withdraw')}
          </button>
        )}
        {problem && (
          <small className="form__error" role="alert">
            {problem}
          </small>
        )}
      </p>
    );
  }
  return (
    <p className="triage__ask">
      <button
        type="button"
        className="button button--quiet"
        data-testid="triage-ask"
        disabled={busy || why !== null}
        title={why ?? undefined}
        onClick={() => {
          setBusy(true);
          setProblem(null);
          client
            .askTriage(source, sourceRef)
            .catch((error: unknown) => setProblem(failureText(error)))
            .finally(() => setBusy(false));
        }}
      >
        {t('do.triage.askFirst', { name: member.name })}
      </button>
      {why && (
        <small className="triage__why" data-testid="triage-ask-why">
          {why}
        </small>
      )}
      {problem && (
        <small className="form__error" role="alert">
          {problem}
        </small>
      )}
    </p>
  );
}
