import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dateOf, isTime, lastDue, nextAfter } from '../../src/shared/schedule.ts';

// 2026-12-07 is a Monday (1). Local time throughout.
const on = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute);
const same = (got: Date | null, want: Date | null) => assert.equal(got?.getTime() ?? null, want?.getTime() ?? null);

test('daily, weekly and once: the next time strictly after now, on the local clock', () => {
  same(nextAfter({ rule: 'daily', time: '23:00' }, on(7, 22)), on(7, 23));
  same(nextAfter({ rule: 'daily', time: '23:00' }, on(7, 23)), on(8, 23));
  same(nextAfter({ rule: 'daily', time: '23:00' }, new Date(2026, 11, 31, 23, 30)), new Date(2027, 0, 1, 23));
  same(nextAfter({ rule: 'weekly', weekday: 3, time: '09:30' }, on(7, 12)), on(9, 9, 30));
  same(nextAfter({ rule: 'weekly', weekday: 1, time: '09:30' }, on(7, 9, 30)), on(14, 9, 30));
  same(nextAfter({ rule: 'weekly', weekday: 1, time: '09:30' }, on(7, 9, 29)), on(7, 9, 30));
  same(nextAfter({ rule: 'once', date: '2026-12-08', time: '08:00' }, on(7, 12)), on(8, 8));
  same(nextAfter({ rule: 'once', date: '2026-12-07', time: '08:00' }, on(7, 12)), null);
});

test('missed several times over: the last one counts', () => {
  same(lastDue({ rule: 'daily', time: '23:00' }, on(1, 23), on(7, 12)), on(6, 23));
  same(lastDue({ rule: 'weekly', weekday: 1, time: '09:00' }, on(7, 9), on(7, 12)), on(7, 9));
  same(lastDue({ rule: 'once', date: '2026-12-01', time: '09:00' }, on(1, 9), on(7, 12)), on(1, 9));
});

test('only real times and dates', () => {
  assert.deepEqual(['00:00', '23:59', '24:00', '9:00', '12:60', ''].map(isTime), [true, true, false, false, false, false]);
  assert.deepEqual(['2026-02-28', '2026-02-29', '2028-02-29', '2026-13-01', '26-01-01'].map((date) => dateOf(date) !== null), [true, false, true, false, false]);
});
