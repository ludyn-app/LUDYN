import assert from 'node:assert/strict';
import { test } from 'node:test';
import { certFingerprints, PHONE_PACKAGE } from '../../cloud/mailbox/src/app-links.ts';
import { startLocalMailbox } from '../../cloud/mailbox/src/local.ts';

// The mailbox's App Links statement and the page the computer's QR link opens (cloud/mailbox/src/app-links.ts).

const HEX = 'ab'.repeat(32);
const COLONS = 'AB:'.repeat(31) + 'AB';

test('the signing certificate comes from the Worker variable: with or without colons, any case; nothing valid is none', () => {
  assert.deepEqual(certFingerprints(HEX), [COLONS]);
  assert.deepEqual(certFingerprints(` ${COLONS.toLowerCase()} , ${HEX} `), [COLONS], 'the same one twice is one');
  assert.deepEqual(certFingerprints(`${HEX},${'01'.repeat(32)}`), [COLONS, '01:'.repeat(31) + '01']);
  for (const none of [undefined, '', 'not hex', 'ab'.repeat(31), 'ab'.repeat(33)]) assert.deepEqual(certFingerprints(none), [], String(none));
});

test('assetlinks.json names the phone app and its certificate; without a certificate it is not there', async (t) => {
  const withCert = await startLocalMailbox({ phoneCerts: [COLONS] });
  const without = await startLocalMailbox();
  t.after(async () => {
    await withCert.close();
    await without.close();
  });
  const answer = await fetch(`${withCert.url}/.well-known/assetlinks.json`);
  assert.equal(answer.status, 200);
  assert.match(answer.headers.get('content-type') ?? '', /^application\/json/);
  assert.deepEqual(await answer.json(), [{ relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: PHONE_PACKAGE, sha256_cert_fingerprints: [COLONS] } }]);
  assert.equal(PHONE_PACKAGE, 'com.ludyn.phone');
  const none = await fetch(`${without.url}/.well-known/assetlinks.json`);
  assert.equal(none.status, 404);
  await none.body?.cancel();
});

test('the pairing page hands the ticket to the app from the browser, runs only its own script, and keeps nothing', async (t) => {
  const mailbox = await startLocalMailbox();
  t.after(() => mailbox.close());
  const page = await fetch(`${mailbox.url}/pair`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type') ?? '', /^text\/html/);
  const csp = page.headers.get('content-security-policy') ?? '';
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'self'/);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  const html = await page.text();
  assert.match(html, /<script src="\/pair\.js" defer><\/script>/);
  assert.doesNotMatch(html, /<script>/, 'no inline script');
  assert.doesNotMatch(html, /https?:\/\//, 'nothing from another site');

  const script = await (await fetch(`${mailbox.url}/pair.js`)).text();
  assert.match(script, /location\.hash/, 'the ticket is read from the fragment, which the browser never sends');
  assert.match(script, new RegExp(`intent://pair\\?t=' \\+ ticket \\+ '#Intent;scheme=ludyn;package=${PHONE_PACKAGE.replace(/\./g, '\\.')};end`));
  assert.match(script, /'ludyn:\/\/pair\?t=' \+ ticket/);
  const style = await fetch(`${mailbox.url}/pair.css`);
  assert.match(style.headers.get('content-type') ?? '', /^text\/css/);
  await style.body?.cancel();

  // A link as the QR code gives it: the fragment stays in the browser, so the request the mailbox sees has none.
  assert.ok(mailbox.requests.every((request) => !request.path.includes('#')));
  assert.deepEqual(mailbox.places.boxIds(), [], 'the page opens no box');
});

test('only GET and HEAD reach these places', async (t) => {
  const mailbox = await startLocalMailbox({ phoneCerts: [COLONS] });
  t.after(() => mailbox.close());
  const head = await fetch(`${mailbox.url}/pair`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  const posted = await fetch(`${mailbox.url}/pair`, { method: 'POST', body: '{}' });
  assert.equal(posted.status, 404);
  await posted.body?.cancel();
});
