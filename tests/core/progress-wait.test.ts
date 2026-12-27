import assert from 'node:assert/strict';
import { test } from 'node:test';
import { untilProgressStops } from './helpers.ts';

// The wait used for "nothing is lost" checks: it waits while there is progress, and a stall or a loss (no progress any
// more) still fails.

test('keeps waiting while progress goes on past the idle limit in total', async () => {
  let count = 0;
  const timer = setInterval(() => count++, 100);
  try {
    const started = Date.now();
    const got = await untilProgressStops(() => count, (value) => value >= 12, (value) => value, 'twelve steps', 400);
    assert.ok(got >= 12);
    assert.ok(Date.now() - started > 400, 'it took longer than the idle limit, and still passed');
  } finally {
    clearInterval(timer);
  }
});

test('a stall fails after the idle limit, even though the end was never reached', async () => {
  let count = 0;
  const timer = setInterval(() => {
    if (count < 5) count++;
  }, 50);
  try {
    const started = Date.now();
    await assert.rejects(untilProgressStops(() => count, (value) => value >= 12, (value) => value, 'twelve steps', 400), /No progress for 400 ms/);
    assert.ok(Date.now() - started < 2000);
  } finally {
    clearInterval(timer);
  }
});
