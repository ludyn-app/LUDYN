import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startLocalMailbox } from '../../cloud/mailbox/src/local.ts';
// @ts-expect-error: a plain .mjs script with no types
import { checkMailbox } from '../../cloud/mailbox/scripts/check-deployed.mjs';

// The after-deploy check passes against the mailbox Worker run on this computer, leaves no box behind, and says so when
// the address does not answer.

test('the after-deploy check passes against the local mailbox (watch idle, box asleep meanwhile) and leaves nothing behind', async (t) => {
  const mailbox = await startLocalMailbox();
  t.after(() => mailbox.close());
  // The watch left idle 2 s, and the box put to sleep meanwhile, as a Durable Object would be.
  const sleeper = setTimeout(() => mailbox.hibernate(), 1000);
  const results: { name: string; ok: boolean; detail: string }[] = await checkMailbox(mailbox.url, { idleSeconds: 2 });
  clearTimeout(sleeper);
  assert.deepEqual(results.filter((result) => !result.ok), []);
  assert.equal(results.length, 24, results.map((result) => result.name).join('\n'));
  assert.ok(results.some((result) => result.name === 'after 2 s idle, a letter is announced on the watch'));
  assert.deepEqual(mailbox.places.boxIds(), []);
});

test('the after-deploy check fails at once when nothing answers', async (t) => {
  const mailbox = await startLocalMailbox();
  const url = mailbox.url;
  await mailbox.close();
  const results: { ok: boolean }[] = await checkMailbox(url);
  assert.deepEqual(results.map((result) => result.ok), [false]);
});

test('an address that is not https stops the check before anything is sent (only this computer\'s loopback is let through)', async () => {
  const sent: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    sent.push(String(input));
    throw new Error('nothing should be sent');
  }) as typeof fetch;
  try {
    for (const address of ['http://mailbox.example', 'http://10.0.0.5:8080', 'ftp://mailbox.example', 'not a url']) {
      const results: { name: string; ok: boolean }[] = await checkMailbox(address);
      assert.equal(results.length, 1, address);
      assert.equal(results[0]!.ok, false);
    }
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.deepEqual(sent, []);
});
