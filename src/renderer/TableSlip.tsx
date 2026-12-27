import { useState } from 'react';
import type { WaitingCard } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import { t } from './i18n.ts';
import { failureText } from './ui.tsx';

/** What the user decided at a round table: a request slip, which counts once it is stamped. */
export function TableSlip({ client, slip }: { client: ApiClient; slip: NonNullable<WaitingCard['tableSlip']> }) {
  const [take, setTake] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stamp = () => {
    setBusy(true);
    client.answerTableSlip(slip.id, take === true).catch((failure: unknown) => {
      setError(failureText(failure));
      setBusy(false);
    });
  };
  const choice = (value: boolean, letter: string, label: string) => (
    <label className="choice" data-selected={take === value} data-testid={value ? 'table-slip-take' : 'table-slip-drop'}>
      <input type="radio" name={slip.id} checked={take === value} onChange={() => setTake(value)} />
      <span className="choice__text">
        <strong>
          {letter} {label}
        </strong>
      </span>
    </label>
  );
  return (
    <div className="slip slip--request" data-testid="table-slip" role="group" aria-label={t('name.sheet.request')}>
      <header className="slip__head">
        <strong>{t('name.sheet.request')}</strong>
        <span>
          {t('name.rt')} · {slip.topic}
        </span>
      </header>
      <fieldset className="slip__question">
        <legend>{slip.text}</legend>
        {choice(true, 'A', t('do.rt.take.yes'))}
        {choice(false, 'B', t('do.rt.take.no'))}
      </fieldset>
      <div className="slip__buttons">
        <button type="button" className="button button--primary" disabled={busy || take === null} data-testid="table-slip-stamp" onClick={stamp}>
          {t('do.sheet.stamp')}
        </button>
      </div>
      {error && (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
