// The footprint map's hold: while the map moves, presses on it are held, for at most HOLD_LIMIT_MS from when holding
// began. One hold covers an unbroken run of movements: a movement that begins during another continues it, and once the
// limit has ended it, the rest of that run is not held again (until the run ends). Kept apart from the component so the
// limit can be checked without timing: the clock, the timers and frames are given.

export const HOLD_LIMIT_MS = 500;

export interface HoldClock {
  now(): number;
  setTimer(run: () => void, ms: number): number;
  clearTimer(id: number): void;
  /** Runs once at the next frame (requestAnimationFrame); the limit is checked there too, so the hold and its marks end on
   *  the first frame after the limit even when the timer is late. */
  frame?(run: () => void): number;
  cancelFrame?(id: number): void;
}

export interface Hold {
  /** Begins holding; a run already under way carries on (the limit counts from when it began; once spent, it stays spent). */
  begin(): void;
  /** The run of movements ended: presses are taken again and the next movement starts a new hold. */
  end(): void;
  /**
   * Whether a pointer press arriving now is held. The limit is also checked here, against the time that really passed:
   * a timer can fire late (the page busy, or in the background), and a press must never wait longer than the limit.
   */
  holds(): boolean;
  readonly holding: boolean;
}

/** `onChange(true/false)`: holding began or ended; `onLimit()`: ended by the limit (said once per run). */
export function createHold(clock: HoldClock, onChange: (holding: boolean) => void, onLimit: () => void): Hold {
  // spent: the limit ended the holding, but the run of movements is not over, so it is not held again until end().
  let run: { timer: number; began: number; frame: number | null; spent: boolean } | null = null;
  const stopClocks = () => {
    if (!run) return;
    clock.clearTimer(run.timer);
    if (run.frame !== null) clock.cancelFrame?.(run.frame);
    run.frame = null;
  };
  const spend = () => {
    if (!run || run.spent) return;
    stopClocks();
    run.spent = true;
    onChange(false);
    onLimit();
  };
  return {
    begin() {
      if (run) return;
      run = { began: clock.now(), timer: clock.setTimer(spend, HOLD_LIMIT_MS), frame: null, spent: false };
      const tick = () => {
        if (!run || run.spent) return;
        if (clock.now() - run.began >= HOLD_LIMIT_MS) spend();
        else if (clock.frame) run.frame = clock.frame(tick);
      };
      if (clock.frame) run.frame = clock.frame(tick);
      onChange(true);
    },
    end() {
      if (!run) return;
      stopClocks();
      const wasHolding = !run.spent;
      run = null;
      if (wasHolding) onChange(false);
    },
    holds() {
      if (!run || run.spent) return false;
      if (clock.now() - run.began >= HOLD_LIMIT_MS) {
        spend();
        return false;
      }
      return true;
    },
    get holding() {
      return run !== null && !run.spent;
    },
  };
}
