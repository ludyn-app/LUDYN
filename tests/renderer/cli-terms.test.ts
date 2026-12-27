import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { settingTermsNotice, termsNoticeFor } from '../../src/renderer/cli-terms.ts';

// The Antigravity CLI terms notice: one line while the Antigravity CLI is chosen, in the three places a CLI is chosen;
// gone as soon as another CLI is chosen. Checked without a window; the screenshots wait until a window can be run.
const root = path.resolve(import.meta.dirname, '..', '..');
const locale = (name: string) => JSON.parse(readFileSync(path.join(root, 'src', 'renderer', 'locales', `${name}.json`), 'utf8')) as Record<string, string>;

test('shown while the Antigravity CLI is chosen; gone for Claude Code, Codex or nothing', () => {
  assert.equal(termsNoticeFor('antigravity'), 'say.cli.antigravityTerms');
  for (const other of ['claude-code', 'codex', '', undefined, null]) assert.equal(termsNoticeFor(other), null, String(other));
  // Choosing it, then another: the line goes away.
  const choices = ['antigravity', 'codex', 'antigravity', 'claude-code'].map(termsNoticeFor);
  assert.deepEqual(choices, ['say.cli.antigravityTerms', null, 'say.cli.antigravityTerms', null]);
});

test('in the settings only the side seat\'s default CLI carries it, and only while it is the Antigravity CLI', () => {
  assert.equal(settingTermsNotice('sideSeat.cli', 'antigravity'), 'say.cli.antigravityTerms');
  assert.equal(settingTermsNotice('sideSeat.cli', 'codex'), null);
  assert.equal(settingTermsNotice('cli.antigravityPath', 'C:\\agy\\agy.exe'), null, 'the path setting does not carry it');
  assert.equal(settingTermsNotice('cli.antigravityModel', 'antigravity'), null);
});

test('the reviewed words, in both languages, and both language files have the same keys', () => {
  const zh = locale('zh-TW');
  const en = locale('en');
  assert.equal(zh['say.cli.antigravityTerms'], '透過 LUDYN 使用 Antigravity CLI，仍受提供它的廠商自己的使用條款約束，請自行確認。');
  assert.equal(en['say.cli.antigravityTerms'], "Using the Antigravity CLI through LUDYN is still subject to its provider's own terms of use. Please check them yourself.");
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
});

test('the three places show it through the same helper, as a plain hint (no consent control)', () => {
  for (const [file, call] of [
    ['Cast.tsx', 'termsNoticeFor(draft.cli)'],
    ['MemberDialog.tsx', 'termsNoticeFor(cli)'],
    ['SettingsPage.tsx', 'settingTermsNotice(entry.key, entry.value)'],
  ] as Array<[string, string]>) {
    const source = readFileSync(path.join(root, 'src', 'renderer', file), 'utf8');
    const at = source.indexOf(`{${call} && (`);
    assert.ok(at > 0, `${file}: shown only when the helper gives the key`);
    const block = source.slice(at, source.indexOf(')}', at));
    assert.match(block, /<p className="(form|setting)__hint" data-testid="cli-terms">/, `${file}: a hint line`);
    assert.doesNotMatch(block, /<input|<button|checkbox/, `${file}: nothing to agree to`);
  }
});
