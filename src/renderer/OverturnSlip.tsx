import { useEffect, useRef, useState } from 'react';
import type { WaitingCard } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import { wordsText } from './DecisionWall.tsx';
import { getLocale, t } from './i18n.ts';
import { failureText } from './ui.tsx';

/** How long the ink stays wet, as for every request slip (INK_MS in the worksheet). */
const INK_MS = 1500;

/**
 * An overturn the user asked for from the decision wall: a request slip of the user's own, "go with the new one" or
 * "keep it". Stamped, it is in wet ink first like every slip: Esc or 收回 takes it back, Enter sends it.
 */
export function OverturnSlip({ client, slip }: { client: ApiClient; slip: NonNullable<WaitingCard['overturnSlip']> }) {
  const [take, setTake] = useState<boolean | null>(null);
  const [inkUntil, setInkUntil] = useState<number | null>(null);
  const [left, setLeft] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const old = slip.old;
  const oldWords = old.chosen !== null && old.chosen >= 0 && old.options[old.chosen] ? wordsText(old.options[old.chosen]!) : old.chosen === -1 ? t('say.wall.none') : old.chosenText || t('say.wall.terminal');

  const send = () => {
    setInkUntil(null);
    setBusy(true);
    client.answerOverturnSlip(slip.id, take === true).catch((failure: unknown) => {
      setError(failureText(failure));
      setBusy(false);
    });
  };
  useEffect(() => {
    if (inkUntil === null) return;
    box.current?.focus();
    const timer = setInterval(() => {
      const now = Math.max(0, inkUntil - Date.now());
      setLeft(now);
      if (now === 0) {
        clearInterval(timer);
        send();
      }
    }, 100);
    return () => clearInterval(timer);
    // send reads take, which cannot change while the ink is wet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inkUntil]);

  const choice = (value: boolean, letter: string, label: string) => (
    <label className="choice" data-selected={take === value} data-testid={value ? 'overturn-slip-new' : 'overturn-slip-keep'}>
      <input type="radio" name={slip.id} checked={take === value} disabled={inkUntil !== null || busy} onChange={() => setTake(value)} />
      <span className="choice__text">
        <strong>
          {letter} {label}
        </strong>
      </span>
    </label>
  );
  return (
    <div
      className={`slip slip--request${inkUntil !== null ? ' slip--ink' : ''}`}
      data-testid="overturn-slip"
      role="group"
      aria-label={t('name.sheet.request')}
      tabIndex={-1}
      ref={box}
      onKeyDown={(event) => {
        if (inkUntil === null) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          setInkUntil(null);
        } else if (event.key === 'Enter' && !event.repeat) {
          event.preventDefault();
          send();
        }
      }}
    >
      <header className="slip__head">
        <strong>
          {inkUntil !== null && <span className="slip__inkStamp">{t('name.sheet.wetInk')}</span>}
          {t('name.sheet.request')}
        </strong>
        <span>{inkUntil !== null ? <span data-testid="overturn-ink-left">{t('say.sheet.inkLeft', { seconds: (left / 1000).toFixed(1) })}</span> : t('name.shelf.wall')}</span>
      </header>
      <fieldset className="slip__question">
        <legend>{t('say.wall.overturnAsk', { date: new Date(slip.decidedAt).toLocaleDateString(getLocale(), { month: 'numeric', day: 'numeric' }), q: wordsText(slip.question) })}</legend>
        {slip.why && <p className="slip__note">{slip.why}</p>}
        {choice(true, 'A', t('say.wall.overturnNew', { text: slip.text }))}
        {choice(false, 'B', t('say.wall.overturnKeep', { old: oldWords }))}
      </fieldset>
      <div className="slip__buttons">
        {inkUntil !== null ? (
          <>
            <button type="button" className="button" data-testid="overturn-withdraw" onClick={() => setInkUntil(null)}>
              {t('do.sheet.withdraw')}
            </button>
            <button type="button" className="button button--primary" data-testid="overturn-send-now" onClick={send}>
              {t('do.sheet.sendNow')}
            </button>
          </>
        ) : (
          <button type="button" className="button button--primary" disabled={busy || take === null} data-testid="overturn-slip-stamp" onClick={() => setInkUntil(Date.now() + INK_MS)}>
            {t('do.sheet.stamp')}
          </button>
        )}
      </div>
      {error && (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
