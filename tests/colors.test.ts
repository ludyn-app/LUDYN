import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const root = path.resolve(import.meta.dirname, '..');
const rendererDir = path.join(root, 'src/renderer');

test('tokens.css is what scripts/derive-colors.mjs derives from the palette', () => {
  const run = spawnSync(process.execPath, [path.join(root, 'scripts/derive-colors.mjs'), '--check'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

test('no stylesheet or component states a colour of its own', () => {
  const literal = /#[0-9a-fA-F]{3,8}\b|\b(rgb|rgba|hsl|hsla)\(/;
  const offenders: string[] = [];
  for (const file of readdirSync(rendererDir)) {
    if (file === 'tokens.css' || !/\.(css|tsx?)$/.test(file)) continue;
    readFileSync(path.join(rendererDir, file), 'utf8')
      .split('\n')
      .forEach((line, index) => {
        if (literal.test(line)) offenders.push(`${file}:${index + 1}: ${line.trim()}`);
      });
  }
  assert.deepEqual(offenders, []);
});
