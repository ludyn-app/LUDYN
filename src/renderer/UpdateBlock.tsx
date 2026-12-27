import { useState } from 'react';
import type { UpdateCheck } from '../shared/updates.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { t } from './i18n.ts';
import { failureText, formatDateTime } from './ui.tsx';
import { UpdateLines, useUpdate } from './UpdateLine.tsx';

// Updates under 設定 › LUDYN › 關於: the same lines as on My Desk, what the last check came to, and 現在檢查. Not knowing is
// never said as "this is the newest version".

/** What the last check came to: one sentence, or the reason nothing is known and what to do about it. */
function Outcome({ check, waiting }: { check: UpdateCheck; waiting: boolean }) {
  const { problem, newer, at } = check;
  if (newer?.why === 'downloading') return <p data-testid="update-downloading">{t('state.update.downloading', { version: newer.version })}</p>;
  if (check.checking) return <p>{t('state.update.checking')}</p>;
  if (problem)
    return (
      <div className="updates__problem">
        <p>
          <b>{t(`say.update.problem.${problem}`)}</b>
        </p>
        <p>{t(`say.update.todo.${problem}`)}</p>
        {at && problem !== 'not_usable' && <p className="updates__small">{t('say.update.lastAnswer', { time: formatDateTime(at) })}</p>}
      </div>
    );
  if (newer) return <p data-testid="update-newer">{t(newer.why === 'stopped' ? 'say.update.stopped' : 'say.update.failedRolledBack', { version: newer.version })}</p>;
  if (waiting || !at) return null;
  return check.newest ? <p data-testid="update-newest">{t('say.update.newest', { time: formatDateTime(at) })}</p> : <p className="updates__small">{t('say.update.lastAnswer', { time: formatDateTime(at) })}</p>;
}

/** 更新, at the top of 設定 › LUDYN › 關於. */
export function UpdateBlock({ client, data }: { client: ApiClient; data: LiveData }) {
  const view = useUpdate(client, data);
  const [problem, setProblem] = useState<string | null>(null);
  const fail = (error: unknown) => setProblem(failureText(error));
  const { check } = view;
  if (!check) return null;
  const waiting = view.offer !== null || view.ready !== null || view.reinstall !== null;
  return (
    <section className="updates" data-testid="about-update">
      <h3>{t('name.update.block')}</h3>
      {waiting && (
        <ul className="updates__ready">
          <UpdateLines client={client} view={{ ...view, failedApply: null }} onFail={fail} />
        </ul>
      )}
      <div role="status" data-testid="update-check" data-problem={check.problem ?? undefined} data-checking={check.checking}>
        <Outcome check={check} waiting={waiting} />
      </div>
      <button type="button" className="button" data-testid="update-check-now" disabled={check.checking} onClick={() => void client.checkUpdate().catch(fail)}>
        {check.problem ? t('do.update.checkAgain') : t('do.update.check')}
      </button>
      {!check.auto && <p className="updates__small">{t('say.update.autoOff')}</p>}
      {problem && (
        <p className="updates__problem" role="alert">
          {problem}
        </p>
      )}
    </section>
  );
}
