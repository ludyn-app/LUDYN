import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { CLI_LETTERS, CLI_MARK, CLI_WORD, markOf } from '../src/renderer/cli-marks.ts';
import type { CliId } from '../src/shared/api-types.ts';

const CLIS = Object.keys(CLI_MARK) as CliId[];

test('LUDYN shows the three logos unless a company is set to its name', () => {
  assert.deepEqual(CLI_MARK, { 'claude-code': 'logo', codex: 'logo', antigravity: 'logo' });
});

test('each company is set by itself: its name where the logo stood alone, nothing where the name stands beside it', () => {
  for (const changed of CLIS) {
    const marks = { ...CLI_MARK, [changed]: 'name' as const };
    for (const cli of CLIS) {
      assert.equal(markOf(cli, false, marks), cli === changed ? 'word' : 'logo');
      assert.equal(markOf(cli, true, marks), cli === changed ? 'nothing' : 'logo');
    }
    assert.ok(CLI_WORD[changed].length > 0);
  }
  assert.deepEqual(CLI_LETTERS, { 'claude-code': 'CC', codex: 'Cx', antigravity: 'AG' });
});

test('the logos are read in one file only, so the setting reaches every place', () => {
  const source = path.join(import.meta.dirname, '..', 'src');
  const readers = readdirSync(source, { recursive: true, encoding: 'utf8' }).filter((file) => /\.(?:tsx?|css|html|json)$/.test(file) && /vendor-logos\/[\w-]+\.svg/.test(readFileSync(path.join(source, file), 'utf8')));
  assert.deepEqual(readers.map((file) => file.replaceAll('\\', '/')), ['renderer/CliLogo.tsx']);
});
