import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
// @ts-expect-error -- plain JavaScript build script without type declarations
import { judgeLicense, judgeLogos, judgeOwn, logoHash, LOGOS_FOLDER } from '../scripts/license-policy.mjs';
// @ts-expect-error -- as above
import { publicText } from '../scripts/lib/public-text.mjs';

const ok = (name: string, license: unknown) => (judgeLicense(name, license) as { ok: boolean }).ok;

test('licenses on the list are accepted', () => {
  for (const license of ['MIT', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', 'ISC', 'OFL-1.1', 'Unlicense', 'Zlib']) {
    assert.equal(ok('some-package', license), true, license);
  }
});

test('anything else fails the check', () => {
  for (const license of ['GPL-3.0', 'LGPL-2.1', 'AGPL-3.0-only', 'MPL-2.0', 'CC-BY-4.0', 'UNLICENSED', 'Custom: see file', '', undefined]) {
    assert.equal(ok('some-package', license), false, String(license));
  }
});

test('EPL-2.0 is accepted for elkjs only', () => {
  assert.equal(ok('elkjs', 'EPL-2.0'), true);
  assert.equal(ok('another-package', 'EPL-2.0'), false);
});

test('0BSD is accepted for any package; CC0-1.0 for fractional-indexing only', () => {
  assert.equal(ok('tslib', '0BSD'), true);
  assert.equal(ok('another-package', '0BSD'), true);
  assert.equal(ok('fractional-indexing', 'CC0-1.0'), true);
  assert.equal(ok('another-package', 'CC0-1.0'), false);
});

test('expressions: OR needs one acceptable choice, AND needs all', () => {
  assert.equal(ok('p', '(MIT OR GPL-3.0)'), true);
  assert.equal(ok('p', 'GPL-2.0 OR LGPL-3.0'), false);
  assert.equal(ok('p', 'MIT AND Zlib'), true);
  assert.equal(ok('p', '(MIT AND GPL-3.0)'), false);
  assert.equal(ok('p', '(MIT OR GPL-3.0) AND (ISC OR MPL-2.0)'), true);
  assert.equal(ok('p', 'MIT OR'), false);
  assert.equal(ok('p', 'GPL-2.0 WITH Classpath-exception-2.0'), false);
});

test('a guessed license and a mixed list fail', () => {
  assert.equal(ok('p', 'MIT*'), false);
  assert.equal(ok('p', ['MIT', 'ISC']), true);
  assert.equal(ok('p', ['MIT', 'GPL-3.0']), false);
});

test('BlueOak-1.0.0 (only in the development tool chain today) fails the shipping check', () => {
  assert.equal(ok('glob', 'BlueOak-1.0.0'), false);
  assert.equal(ok('minimatch', 'BlueOak-1.0.0'), false);
});

test('the companies\' logos: each one is in NOTICE with its owner, source, date and hash, and is the file that was obtained', () => {
  const notice = ['File: a.svg', 'Belongs to: A', 'Obtained from: https://a.example', 'Obtained on: 2026-12-18', 'sha256: 11'].join('\n');
  const judge = (text: string, files: Record<string, string>) => judgeLogos(text, files) as string[];
  assert.deepEqual(judge(`About.\n\n${notice}\n\nMore.`, { 'a.svg': '11', 'x.package.json': '5' }), []);
  assert.deepEqual(judge(notice.replaceAll('\n', '\r\n'), { 'a.svg': '11' }), []);
  assert.match(judge(notice, { 'a.svg': '12' }).join(), /a\.svg: not the file that was obtained/);
  assert.match(judge(notice, { 'a.svg': '11', 'b.svg': '3' }).join(), /b\.svg: not in NOTICE/);
  assert.match(judge(notice, {}).join(), /a\.svg: named in NOTICE, but not there/);
  assert.match(judge(notice.replace('\nObtained on: 2026-12-18', ''), { 'a.svg': '11' }).join(), /does not say "Obtained on"/);
});

test('the logos LUDYN has are as NOTICE says, and nothing on screen changes how they look', () => {
  const folder = path.join(import.meta.dirname, '..', LOGOS_FOLDER as string);
  const files = readdirSync(folder).filter((file) => file !== 'NOTICE');
  assert.deepEqual(judgeLogos(readFileSync(path.join(folder, 'NOTICE'), 'utf8'), Object.fromEntries(files.map((file) => [file, logoHash(readFileSync(path.join(folder, file)))]))), []);
  const styles = path.join(import.meta.dirname, '..', 'src', 'renderer');
  for (const file of readdirSync(styles, { recursive: true, encoding: 'utf8' }).filter((one) => one.endsWith('.css'))) {
    for (const [rule] of readFileSync(path.join(styles, file), 'utf8').matchAll(/[^{}]*(?:\.cli-logo|__logo)[^{}]*\{[^}]*\}/g)) assert.doesNotMatch(rule, /(?:^|[\s;{])(?:filter|opacity|mix-blend-mode|box-shadow|transform|rotate|scale|mask|clip-path)\s*:/, `${file}: ${rule}`);
  }
});

test('LUDYN\'s own licence is MIT; its name, logos and characters are kept out of it', () => {
  const root = path.join(import.meta.dirname, '..');
  const read = (file: string) => readFileSync(path.join(root, file), 'utf8').replaceAll('\r\n', '\n');
  const now = { license: read(publicText(root, 'LICENSE') as string), declared: JSON.parse(read('package.json')).license as string, notice: read('assets/branding/NOTICE'), characters: read('assets/heads/NOTICE') };
  const judge = (change: Partial<typeof now>) => (judgeOwn({ ...now, ...change }) as string[]).join('; ');
  assert.equal(judge({}), '');
  assert.match(judge({ declared: 'UNLICENSED' }), /package\.json/);
  assert.match(judge({ license: 'Apache License' }), /LICENSE: not the MIT/);
  assert.match(judge({ license: now.license.replaceAll('assets/heads/NOTICE', '') }), /LICENSE: does not point to assets\/heads/);
  assert.match(judge({ notice: now.notice.replace('- resources/browser-extension/icons/\n', '') }), /does not name resources/);
  assert.match(judge({ notice: '' }), /does not keep the rights/);
  assert.match(judge({ characters: '' }), /does not keep the rights to the characters/);
  assert.match(judge({ characters: now.characters.replace('- assets/office/\n', '') }), /does not name assets\/office/);
});
