import { useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * A button that acts only when held (a heavy item's "allow once"): press and keep the mouse button or Enter (or
 * Space) down for `holdMs`. Let go earlier and nothing happens, apart from a line saying how it works. A fill shows
 * how long is left. `onHeld` gets how long it was held.
 */
export function HoldButton({ holdMs, disabled, className, testId, hint, onHeld, onTooShort, children }: { holdMs: number; disabled?: boolean; className: string; testId: string; hint: string; onHeld(heldMs: number): void; onTooShort?(): void; children: ReactNode }) {
  const [holding, setHolding] = useState(false);
  const [tooShort, setTooShort] = useState(false);
  const started = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const fired = useRef(false);

  const start = () => {
    if (disabled || started.current !== null) return;
    started.current = performance.now();
    fired.current = false;
    setHolding(true);
    setTooShort(false);
    timer.current = setTimeout(() => {
      fired.current = true;
      const held = Math.round(performance.now() - (started.current ?? performance.now()));
      started.current = null;
      setHolding(false);
      onHeld(held);
    }, holdMs);
  };
  const stop = () => {
    if (started.current === null) return;
    clearTimeout(timer.current);
    started.current = null;
    setHolding(false);
    if (!fired.current) {
      setTooShort(true);
      // A caller that shows the line itself all the time (the window pass) makes it stand out instead.
      onTooShort?.();
    }
  };
  useEffect(() => () => clearTimeout(timer.current), []);

  return (
    <span className="hold">
      <button
        className={`${className} hold__button`}
        data-testid={testId}
        data-holding={holding}
        disabled={disabled}
        style={{ ['--hold-ms' as string]: `${holdMs}ms` }}
        onPointerDown={(event) => {
          if (event.button === 0) start();
        }}
        onPointerUp={stop}
        onPointerLeave={stop}
        onPointerCancel={stop}
        onKeyDown={(event) => {
          if ((event.key === 'Enter' || event.key === ' ') && !event.repeat) {
            event.preventDefault();
            start();
          } else if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
          }
        }}
        onKeyUp={(event) => {
          if (event.key === 'Enter' || event.key === ' ') stop();
        }}
        onBlur={stop}
        onClick={(event) => event.preventDefault()}
      >
        <span className="hold__fill" aria-hidden="true" />
        <span className="hold__label">{children}</span>
      </button>
      {tooShort && hint !== '' && (
        <span className="hold__hint" role="status" data-testid={`${testId}-hint`}>
          {hint}
        </span>
      )}
    </span>
  );
}
