import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';
import {
  ASKS_AT_START_AFTER_MS,
  GUESS_FINISH_AFTER_QUIET_MS,
  GUESS_START_AFTER_MS,
  GUESS_START_WITHOUT_SIGNALS_AFTER_MS,
  REDRAW_AFTER_RESIZE_MS,
  StatusTracker,
} from '../../src/core/status/status-tracker.ts';

describe('how things stand with a member', () => {
  const START = Date.parse('2026-11-14T08:00:00.000Z');
  let now: number;
  let changes: Array<[string, string]>;
  let tracker: StatusTracker;
  const advance = (ms: number) => {
    for (let passed = 0; passed < ms; passed += 250) {
      now += Math.min(250, ms - passed);
      tracker.tick();
    }
  };
  const at = (seconds: number) => new Date(START + seconds * 1000).toISOString();
  /** A member whose CLI is running; it reports its own turn starts only when told so. */
  const running = (memberId: string, reportsTurnStart = false) => tracker.cliStarted(memberId, { reportsTurnStart });
  /** The facts that hold for a member, as words. */
  const facts = (memberId: string) => {
    const state = tracker.get(memberId);
    return [
      state.running ? 'running' : state.crashedAt ? 'crashed' : 'away',
      state.fresh && 'fresh',
      state.turn && 'working',
      state.question && 'asking',
      state.finished && 'finished',
      state.onBreak && 'break',
    ]
      .filter(Boolean)
      .join(' ');
  };
  const stoppedSince = (memberId: string) => tracker.get(memberId).stoppedSince;

  beforeEach(() => {
    now = START;
    changes = [];
    tracker = new StatusTracker({
      onChange: (memberId) => changes.push([memberId, facts(memberId)]),
      clock: () => now,
    });
  });

  describe('independent facts, and the idle clock derived from them', () => {
    test('nobody at the desk; a CLI that has just started has "just arrived" and is not idle', () => {
      assert.deepEqual(tracker.get('a'), {
        running: false,
        crashedAt: null,
        fresh: false,
        turn: null,
        question: null,
        finished: null,
        onBreak: false,
        stoppedSince: null,
      });
      running('a');
      assert.equal(facts('a'), 'running fresh');
      assert.equal(stoppedSince('a'), null);
      assert.equal(tracker.canTake('a'), true);
    });

    test('a turn in progress is not idle; a question makes it idle while the turn clock keeps running', () => {
      running('a');
      tracker.signal('a', 'turn-started');
      assert.equal(facts('a'), 'running working');
      assert.equal(stoppedSince('a'), null);
      advance(5000);
      tracker.signal('a', 'needs-answer');
      assert.equal(facts('a'), 'running working asking', 'asking and the turn hold together');
      assert.deepEqual(tracker.get('a').turn, { startedAt: at(0), guessed: false });
      assert.equal(stoppedSince('a'), at(5));
    });

    test('a finished turn is idle from the moment it ended, until a new turn begins', () => {
      running('a');
      tracker.signal('a', 'turn-started');
      advance(42_000);
      tracker.signal('a', 'turn-finished');
      assert.equal(facts('a'), 'running finished');
      assert.deepEqual(tracker.get('a').finished, { at: at(42), tookMs: 42_000, guessed: false });
      assert.equal(stoppedSince('a'), at(42));
      advance(60_000);
      assert.equal(stoppedSince('a'), at(42), 'the clock keeps its start; nothing resets it by itself');
      tracker.signal('a', 'turn-started');
      assert.equal(facts('a'), 'running working');
      assert.equal(stoppedSince('a'), null);
    });

    test('a member can take a message only while its CLI runs and no turn is open', () => {
      assert.equal(tracker.canTake('a'), false);
      running('a');
      tracker.signal('a', 'turn-started');
      assert.equal(tracker.canTake('a'), false);
      tracker.signal('a', 'turn-finished');
      assert.equal(tracker.canTake('a'), true);
      tracker.takeBreak('a');
      assert.equal(tracker.canTake('a'), true, 'a member on a break can still be given work');
      tracker.cliEnded('a');
      assert.equal(tracker.canTake('a'), false);
    });
  });

  describe('what takes a member off the idle clock: facts changing, or an explicit action', () => {
    test('a break: only after a finished turn, asked for explicitly; a new turn brings the member back', () => {
      running('a');
      assert.equal(tracker.takeBreak('a'), false, 'just arrived: nothing to rest from');
      tracker.signal('a', 'turn-started');
      assert.equal(tracker.takeBreak('a'), false, 'in a turn');
      tracker.signal('a', 'needs-answer');
      assert.equal(tracker.takeBreak('a'), false, 'a question cannot be rested away');
      tracker.signal('a', 'turn-finished');
      assert.equal(tracker.takeBreak('a'), true);
      assert.equal(facts('a'), 'running finished break');
      assert.equal(stoppedSince('a'), null);

      tracker.signal('a', 'turn-started');
      assert.equal(facts('a'), 'running working', 'given new work, it is back at its desk');
      tracker.signal('a', 'turn-finished');
      assert.equal(facts('a'), 'running finished', 'and the next finished turn counts again');
    });

    test('nobody goes on a break by itself: finished turns, questions and crashes stay on the clock', () => {
      running('a');
      tracker.signal('a', 'turn-started');
      tracker.signal('a', 'turn-finished');
      running('b');
      tracker.signal('b', 'turn-started');
      tracker.signal('b', 'needs-answer');
      running('c');
      tracker.cliEnded('c', { badly: true });
      advance(3 * 60 * 60_000);
      assert.equal(facts('a'), 'running finished');
      assert.equal(facts('b'), 'running working asking');
      assert.equal(facts('c'), 'crashed');
      for (const id of ['a', 'b', 'c']) assert.notEqual(stoppedSince(id), null);
    });

    test('a CLI that ended badly is idle from then on, until it is started again or its seat is cleared', () => {
      running('a');
      tracker.signal('a', 'turn-started');
      advance(8000);
      tracker.cliEnded('a', { badly: true });
      assert.equal(facts('a'), 'crashed');
      assert.equal(tracker.get('a').crashedAt, at(8));
      assert.equal(stoppedSince('a'), at(8));
      tracker.clearSeat('a');
      assert.equal(facts('a'), 'away');
      assert.equal(stoppedSince('a'), null);

      running('b');
      tracker.cliEnded('b', { badly: true });
      running('b');
      assert.equal(facts('b'), 'running fresh', 'starting it again clears the crash');
    });

    test('a CLI the user ended is simply away: no crash, nothing idle, whatever it was doing', () => {
      running('a');
      tracker.signal('a', 'turn-started');
      tracker.signal('a', 'needs-answer');
      tracker.cliEnded('a');
      assert.equal(facts('a'), 'away');
      assert.equal(stoppedSince('a'), null);
    });

    test('the idle clock starts at the earliest reason that still holds', () => {
      running('a');
      tracker.signal('a', 'turn-started');
      advance(3000);
      tracker.signal('a', 'needs-answer');
      advance(4000);
      // It dies while asking: the question goes with the process, the crash is what holds now.
      tracker.cliEnded('a', { badly: true });
      assert.equal(stoppedSince('a'), at(7));
    });
  });

  describe('driven by signals from the CLI', () => {
    test('a question is part of the turn: answering it in the terminal ends the question at once', () => {
      running('a');
      tracker.signal('a', 'turn-started');
      tracker.signal('a', 'needs-answer');
      // Arrow keys, and sequences the terminal sends by itself (focus in/out, cursor reports).
      for (const sequence of ['\x1b[B', '\x1b[I', '\x1b[O', '\x1b[12;40R', '\x1b[?1;2c']) {
        tracker.input('a', sequence);
        assert.equal(facts('a'), 'running working asking', JSON.stringify(sequence));
      }
      tracker.input('a', '\r');
      assert.equal(facts('a'), 'running working');
      assert.equal(stoppedSince('a'), null);
      assert.equal(tracker.get('a').turn!.guessed, true, 'that it goes on is LUDYN reading the key press, not the CLI saying so');
    });

    test('with signals, silence in the terminal does not end the turn', () => {
      running('a', true);
      tracker.input('a', 'do it\r');
      tracker.signal('a', 'turn-started');
      tracker.output('a');
      advance(60_000);
      assert.deepEqual(tracker.get('a').turn, { startedAt: at(0), guessed: false });
    });

    test('members do not affect one another', () => {
      for (const id of ['a', 'b', 'c', 'd']) running(id);
      tracker.signal('a', 'turn-started');
      tracker.signal('b', 'turn-started');
      tracker.signal('b', 'needs-answer');
      tracker.signal('c', 'turn-started');
      tracker.signal('c', 'turn-finished');
      assert.deepEqual(['a', 'b', 'c', 'd', 'e'].map(facts), ['running working', 'running working asking', 'running finished', 'running fresh', 'away']);
    });

    test('a change is announced once, and repeats are not', () => {
      running('a');
      tracker.signal('a', 'turn-started');
      tracker.signal('a', 'activity');
      tracker.signal('a', 'activity');
      tracker.signal('a', 'turn-finished');
      tracker.takeBreak('a');
      tracker.takeBreak('a');
      assert.deepEqual(changes, [
        ['a', 'running fresh'],
        ['a', 'running working'],
        ['a', 'running finished'],
        ['a', 'running finished break'],
      ]);
    });
  });

  describe('worked out from the terminal when no signal comes', () => {
    test('Enter followed by output opens a turn, marked as guessed, within about a second', () => {
      running('a');
      tracker.input('a', 'hello');
      tracker.input('a', '\r');
      advance(250);
      tracker.output('a');
      assert.equal(facts('a'), 'running fresh', 'not yet: a signal may still arrive');
      advance(GUESS_START_AFTER_MS);
      assert.deepEqual(tracker.get('a').turn, { startedAt: at(0), guessed: true });
      assert.ok(GUESS_START_AFTER_MS + 250 < 2000, 'well inside the two seconds allowed');
    });

    test('Enter with no output afterwards, or typing without Enter, changes nothing', () => {
      running('a');
      tracker.output('a');
      advance(1000);
      tracker.input('a', '\r');
      advance(15_000);
      assert.equal(facts('a'), 'running fresh');

      running('b');
      tracker.input('b', 'abc');
      tracker.output('b');
      advance(5000);
      assert.equal(facts('b'), 'running fresh');
    });

    test('a guessed turn ends when the terminal goes quiet', () => {
      running('a');
      tracker.input('a', '\r');
      advance(500);
      tracker.output('a');
      advance(GUESS_START_AFTER_MS);
      for (let second = 0; second < 10; second++) {
        tracker.output('a');
        advance(1000);
      }
      assert.equal(facts('a'), 'running working');
      advance(GUESS_FINISH_AFTER_QUIET_MS);
      const finished = tracker.get('a').finished!;
      assert.equal(facts('a'), 'running finished');
      assert.equal(finished.guessed, true);
      assert.ok(finished.tookMs! >= 10_000 && finished.tookMs! < 14_000, String(finished.tookMs));
    });

    test('a real signal overrides a guess', () => {
      running('a');
      tracker.input('a', '\r');
      advance(500);
      tracker.output('a');
      advance(GUESS_START_AFTER_MS);
      assert.equal(tracker.get('a').turn!.guessed, true);
      tracker.signal('a', 'turn-finished');
      assert.equal(facts('a'), 'running finished');
      assert.equal(tracker.get('a').finished!.guessed, false);
    });

    test('a CLI that reports its own starts is not second-guessed when Enter only confirms a dialog', () => {
      running('a', true);
      tracker.input('a', '\r'); // e.g. "Yes, I trust this folder"
      advance(300);
      tracker.output('a'); // the screen redraws, then goes quiet
      advance(20_000);
      assert.equal(facts('a'), 'running fresh');
    });

    test('such a CLI is guessed only if it never signals and is still printing long after Enter', () => {
      running('a', true);
      tracker.input('a', '\r');
      for (let elapsed = 0; elapsed < GUESS_START_WITHOUT_SIGNALS_AFTER_MS + 1000; elapsed += 500) {
        tracker.output('a');
        advance(500);
        if (elapsed < GUESS_START_WITHOUT_SIGNALS_AFTER_MS - 500) assert.equal(facts('a'), 'running fresh');
      }
      assert.equal(facts('a'), 'running working');
      assert.equal(tracker.get('a').turn!.guessed, true);
    });

    test('the screen drawn again within a second of a change of size is not work, with or without turn signals', () => {
      for (const [id, reports] of [['a', true], ['b', false]] as const) {
        running(id, reports);
        tracker.input(id, '\r');
        advance(reports ? GUESS_START_WITHOUT_SIGNALS_AFTER_MS - 200 : 100);
        tracker.resized(id);
        advance(50);
        tracker.output(id);
        advance(REDRAW_AFTER_RESIZE_MS - 51);
        tracker.output(id);
        advance(1000);
        assert.equal(facts(id), 'running fresh', id);
      }
    });

    test('what is still printed a second after a change of size counts as before', () => {
      for (const [id, reports] of [['a', true], ['b', false]] as const) {
        running(id, reports);
        tracker.input(id, '\r');
        advance(reports ? GUESS_START_WITHOUT_SIGNALS_AFTER_MS - 200 : 100);
        tracker.resized(id);
        advance(REDRAW_AFTER_RESIZE_MS);
        assert.equal(facts(id), 'running fresh', id);
        tracker.output(id);
        advance(250);
        assert.equal(facts(id), 'running working', id);
      }
    });

    test('an Enter pressed just after a change of size is answered, not redrawn: a short answer still begins a turn', () => {
      running('a');
      tracker.resized('a');
      advance(250);
      tracker.input('a', '\r');
      advance(50);
      tracker.output('a');
      advance(GUESS_START_AFTER_MS + 250);
      assert.equal(facts('a'), 'running working');
    });

    test('once such a CLI has signalled, Enter is never used to guess; a new CLI starts clean', () => {
      running('a', true);
      tracker.signal('a', 'turn-started');
      tracker.signal('a', 'turn-finished');
      tracker.input('a', '\r');
      for (let elapsed = 0; elapsed < 12_000; elapsed += 500) {
        tracker.output('a');
        advance(500);
      }
      assert.equal(facts('a'), 'running finished');
      running('a', false);
      tracker.input('a', '\r');
      advance(250);
      tracker.output('a');
      advance(GUESS_START_AFTER_MS);
      assert.equal(facts('a'), 'running working');
    });

    test('a turn that ends before its start was noticed is timed from the Enter that began it', () => {
      running('a');
      tracker.signal('a', 'turn-started');
      advance(40_000);
      tracker.signal('a', 'turn-finished');
      advance(60_000);

      // A one-second answer from a CLI without a start signal: "finished" arrives first.
      tracker.input('a', 'ok\r');
      advance(500);
      tracker.signal('a', 'turn-finished');
      assert.equal(tracker.get('a').finished!.tookMs, 500);

      // With no Enter to go by, the duration is unknown rather than wrong.
      advance(30_000);
      tracker.signal('a', 'turn-finished');
      assert.equal(tracker.get('a').finished!.tookMs, null);
    });

    test('a CLI that says nothing after it was started, its screen still, asks something: in the crew list until it goes on', () => {
      tracker.cliStarted('a', { reportsTurnStart: true, asksAtStart: true });
      for (let ms = 0; ms < ASKS_AT_START_AFTER_MS + 4000; ms += 500) {
        tracker.output('a');
        advance(500);
      }
      assert.equal(tracker.get('a').question, null, 'still drawing: it is only starting');
      advance(4000);
      assert.equal(tracker.get('a').question?.atStart, 'asks');
      assert.equal(tracker.canReceive('a'), false);
      // Answered: what comes next shows whether it asks again.
      tracker.input('a', '1\r');
      assert.equal(tracker.get('a').question, null);
      advance(4000);
      assert.equal(tracker.get('a').question?.atStart, 'asks', 'another question');
      tracker.pastItsStart('a');
      advance(20_000);
      assert.equal(tracker.get('a').question, null);
      // One that tells nothing of it, with nothing to do, only stands at its prompt.
      running('b');
      advance(20_000);
      assert.equal(tracker.get('b').question, null);
    });

    test('a signal arriving in time means nothing is guessed', () => {
      running('a', true);
      tracker.input('a', '\r');
      advance(400);
      tracker.signal('a', 'turn-started');
      tracker.output('a');
      advance(GUESS_START_AFTER_MS + GUESS_FINISH_AFTER_QUIET_MS + 5000);
      assert.deepEqual(changes.slice(1), [['a', 'running working']]);
      assert.equal(tracker.get('a').turn!.guessed, false);
    });
  });
});
