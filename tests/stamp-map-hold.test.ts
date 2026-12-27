import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createHold, HOLD_LIMIT_MS } from '../src/renderer/stamp-map-hold.ts';

// The footprint map's hold limit (the stalled-movement failure of #48's smoke-all). Not left to timing: the clock is
// moved by hand and the timers fire only when the test says so.

function fakeClock() {
  let now = 0;
  let next = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  return {
    clock: {
      now: () => now,
      setTimer: (run: () => void, ms: number) => {
        const id = next++;
        timers.set(id, { at: now + ms, run });
        return id;
      },
      clearTimer: (id: number) => void timers.delete(id),
    },
    /** Time passes; timers due fire only when `fire` is true (false: a page too busy to run them). */
    pass(ms: number, fire: boolean) {
      now += ms;
      if (!fire) return;
      for (const [id, timer] of [...timers]) if (timer.at <= now) {
        timers.delete(id);
        timer.run();
      }
    },
  };
}

describe('the footprint map\'s hold', () => {
  test('a press after the limit is not held even when the limit\'s timer has not fired (the page was busy)', () => {
    const time = fakeClock();
    const changes: boolean[] = [];
    let limits = 0;
    const hold = createHold(time.clock, (holding) => changes.push(holding), () => limits++);
    hold.begin();
    time.pass(100, true);
    assert.equal(hold.holds(), true, 'held while moving, within the limit');
    // The timer is late: 1768 ms pass without it running (what the smoke saw after a screenshot).
    time.pass(1668, false);
    assert.equal(hold.holds(), false, `a press ${HOLD_LIMIT_MS}+ ms after holding began goes through`);
    assert.equal(hold.holding, false);
    assert.deepEqual(changes, [true, false]);
    assert.equal(limits, 1, 'said once that the limit ended it');
    // The late timer finally runs: nothing more happens.
    time.pass(0, true);
    assert.deepEqual(changes, [true, false]);
    assert.equal(limits, 1);
  });

  test('the limit counts from when holding began: a movement that begins during another does not restart it', () => {
    const time = fakeClock();
    const hold = createHold(time.clock, () => {}, () => {});
    hold.begin();
    time.pass(300, true);
    hold.begin();
    time.pass(250, false);
    assert.equal(hold.holds(), false, '550 ms after the first began');
  });

  test('ended normally: not held, the limit is not said', () => {
    const time = fakeClock();
    let limits = 0;
    const hold = createHold(time.clock, () => {}, () => limits++);
    hold.begin();
    time.pass(200, true);
    hold.end();
    assert.equal(hold.holds(), false);
    time.pass(1000, true);
    assert.equal(limits, 0);
  });

  test('the mark ends on the first frame after the limit even when the timer is late (no press needed)', () => {
    let now = 0;
    const frames: Array<() => void> = [];
    const changes: boolean[] = [];
    let limits = 0;
    const hold = createHold(
      { now: () => now, setTimer: () => 1, clearTimer: () => {}, frame: (run) => frames.push(run), cancelFrame: () => {} },
      (holding) => changes.push(holding),
      () => limits++,
    );
    hold.begin();
    // Frames every 16 ms; the timer never fires (a busy or throttled page).
    while (now < 480 && frames.length > 0) {
      now += 16;
      frames.shift()!();
    }
    assert.equal(hold.holding, true, 'still holding before the limit');
    while (hold.holding && frames.length > 0) {
      now += 16;
      frames.shift()!();
    }
    assert.equal(hold.holding, false);
    assert.ok(now >= HOLD_LIMIT_MS && now < HOLD_LIMIT_MS + 16, `ended at ${now} ms, the first frame past the limit`);
    assert.deepEqual(changes, [true, false]);
    assert.equal(limits, 1);
    assert.equal(frames.length, 0, 'no frame left asked for once it ended');
  });

  test('once the limit has ended a run of movements, a movement that begins later in the same run is not held', () => {
    const time = fakeClock();
    const changes: boolean[] = [];
    const hold = createHold(time.clock, (holding) => changes.push(holding), () => {});
    hold.begin();
    time.pass(520, true);
    assert.equal(hold.holding, false, 'ended by the limit');
    // The next arrival's movement begins before the run is over: still not held.
    hold.begin();
    assert.equal(hold.holding, false);
    assert.equal(hold.holds(), false);
    assert.deepEqual(changes, [true, false]);
    // The run ends; the next movement is a new run, held again.
    hold.end();
    hold.begin();
    assert.equal(hold.holding, true);
    assert.deepEqual(changes, [true, false, true]);
  });
});
