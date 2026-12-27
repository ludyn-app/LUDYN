import { useState } from 'react';
import type { WaitingCard } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import { t } from './i18n.ts';
import { CLI_NAME, failureText } from './ui.tsx';

/** A member asks for a temporary helper: a request slip in the waiting tray. */
export function HelperSlip({ client, helper, memberName }: { client: ApiClient; helper: NonNullable<WaitingCard['helper']>; memberName: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const answer = (allow: boolean) => {
    setBusy(true);
    client.answerHelper(helper.id, allow).catch((failure: unknown) => {
      setError(failureText(failure));
      setBusy(false);
    });
  };
  return (
    <div className="slip" data-testid="helper-slip">
      <header className="slip__head">
        <span className="slip__stamp">{t('name.sheet.request')}</span>
      </header>
      <p className="slip__what" data-testid="helper-what">
        {t('say.helper.ask', { name: memberName, what: helper.task })}
      </p>
      <p className="slip__note helper__note">{helper.note}</p>
      <p className="slip__note">{t('say.helper.quota', { cli: CLI_NAME[helper.cli] })}</p>
      {error && (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}
      <div className="slip__buttons">
        <button type="button" className="button" data-testid="helper-deny" disabled={busy} onClick={() => answer(false)}>
          {t('do.sheet.deny')}
        </button>
        <button type="button" className="button button--primary" data-testid="helper-allow" disabled={busy} onClick={() => answer(true)}>
          {t('do.play.allow')}
        </button>
      </div>
    </div>
  );
}
