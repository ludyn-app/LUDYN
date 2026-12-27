import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contactDefaults, releaseProblems } from '../scripts/lib/release-check.mjs';

// Packaging for release refuses a build without its keys and addresses.

const complete = { formal: true, updatePublicKey: true, feedbackUrl: 'https://feedback.example.invalid', marketContact: '' };

test('a formal build with everything built in may be packaged for release', () => {
  assert.deepEqual(releaseProblems(complete), []);
});

test('today\'s formal build (no keys, no addresses) may not; each missing one is named', () => {
  const today = { formal: true, updatePublicKey: false, feedbackUrl: '', marketContact: '' };
  assert.equal(releaseProblems(today).length, 2);
  assert.ok(releaseProblems({ ...complete, updatePublicKey: false })[0]!.includes('LUDYN_BUILD_UPDATE_PUBLIC_KEY'));
  assert.ok(releaseProblems({ ...complete, feedbackUrl: '' })[0]!.includes('LUDYN_BUILD_FEEDBACK_URL'));
});

test('a contact for the sources of market data may not be built in: it is the user\'s own to fill in', () => {
  assert.ok(releaseProblems({ ...complete, marketContact: 'https://example.invalid/ludyn' })[0]!.includes('market.contact'));
  assert.ok(releaseProblems({ ...complete, marketContact: undefined })[0]!.includes('market.contact'));
});

test('a contact filled in by the build is found in what was compiled', () => {
  const built = (value: string) => `const S={"market.contact": { tab: "general", default: ${value}, maxLength: 200 }, "name.setting.item.market.contact": "Contact"}`;
  assert.deepEqual(contactDefaults(built('""')), ['']);
  assert.deepEqual(contactDefaults(built('"me@example.com"')), ['me@example.com']);
  assert.deepEqual(contactDefaults(built('SOMETHING')), ['unreadable']);
  assert.deepEqual(contactDefaults('nothing here'), []);
});

test('a development build, or addresses on this computer, may not', () => {
  assert.deepEqual(releaseProblems({ ...complete, formal: false }), ['this is not a formal build (run scripts/compile-formal.mjs)']);
  assert.ok(releaseProblems({ ...complete, feedbackUrl: 'http://127.0.0.1:5000' }).some((problem) => problem.includes('feedbackUrl')));
});
