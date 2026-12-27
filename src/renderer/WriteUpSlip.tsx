import { useState } from 'react';
import type { WaitingCard } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import { t } from './i18n.ts';
import { failureText } from './ui.tsx';

/** A quest accepted after being sent back: shall its member write a skill card about it? */
export function WriteUpSlip({ client, writeUp, memberName }: { client: ApiClient; writeUp: NonNullable<WaitingCard['writeUp']>; memberName: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const answer = (write: boolean) => {
    setBusy(true);
    client.answerWriteUp(writeUp.id, write).catch((failure: unknown) => {
      setError(failureText(failure));
      setBusy(false);
    });
  };
  return (
    <div className="slip" data-testid="write-up-slip">
      <header className="slip__head">
        <span className="slip__stamp">{t('name.sheet.request')}</span>
      </header>
      <p className="slip__what">{t('say.writeUp.ask', { quest: writeUp.quest, n: writeUp.times, name: memberName })}</p>
      {error && (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}
      <div className="slip__buttons">
        <button type="button" className="button" data-testid="write-up-not" disabled={busy} onClick={() => answer(false)}>
          {t('do.writeUp.not')}
        </button>
        <button type="button" className="button button--primary" data-testid="write-up-write" disabled={busy} onClick={() => answer(true)}>
          {t('do.writeUp.write')}
        </button>
      </div>
    </div>
  );
}
