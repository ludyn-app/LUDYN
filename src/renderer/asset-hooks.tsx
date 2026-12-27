import { useCallback, useEffect, useRef, useState } from 'react';
import type { LiveData } from './data.ts';
import { t } from './i18n.ts';
import { failureText } from './ui.tsx';

// What the screens of service members share: loading again when something changed, a press that says why it did not work,
// and the wet ink before something that costs money is sent.

export const SERVICE_INK_MS = 3000;

/** Loads something, and again when a service member, its orders or a quest changed. */
export function useFollowed<T>(data: LiveData, load: () => Promise<T>, key: string): T | null {
  const [value, setValue] = useState<T | null>(null);
  useEffect(() => {
    let alive = true;
    const read = () => void load().then((got) => alive && setValue(got), () => undefined);
    read();
    const stop = data.onEvent((event) => (event.topic === 'service.changed' || event.topic === 'quest.changed' ? read() : undefined));
    return () => {
      alive = false;
      stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.onEvent, key]);
  return value;
}

/** Runs a press, says why it did not work, and lets nothing be pressed twice. */
export function usePress() {
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const press = (action: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(null);
    void action()
      .catch((error: unknown) => setProblem(failureText(error)))
      .finally(() => setBusy(false));
  };
  const shown = problem && (
    <p className="svc__problem" role="alert" data-testid="asset-problem">
      {problem}
    </p>
  );
  return { press, busy, shown, setProblem };
}

/**
 * 3 s of wet ink before something is sent: nothing goes over the network until it dried, and withdrawing, Esc, or leaving
 * the page sends nothing.
 */
export function useWetInk() {
  const [until, setUntil] = useState<number | null>(null);
  const [left, setLeft] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const withdraw = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setUntil(null);
  }, []);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  useEffect(() => {
    if (until === null) return;
    const tick = setInterval(() => setLeft(Math.max(0, Math.ceil((until - Date.now()) / 1000))), 200);
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      withdraw();
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      clearInterval(tick);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [until, withdraw]);
  const start = (dried: () => void) => {
    if (timer.current) return;
    setUntil(Date.now() + SERVICE_INK_MS);
    setLeft(Math.ceil(SERVICE_INK_MS / 1000));
    timer.current = setTimeout(() => {
      timer.current = null;
      setUntil(null);
      dried();
    }, SERVICE_INK_MS);
  };
  const line = until !== null && (
    <div className="svc__row" data-testid="service-ink">
      <span className="svc__ink">{t('name.sheet.wetInk')}…</span>
      <small>{t('say.sheet.inkLeft', { seconds: left })}</small>
      <span className="svc__grow" />
      <button type="button" className="button" data-testid="service-withdraw" onClick={withdraw}>
        {t('do.sheet.withdraw')}
      </button>
    </div>
  );
  return { wet: until !== null, start, line };
}
