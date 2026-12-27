import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

// No window and no page of LUDYN checks spelling: Electron has it on by default, and it may fetch dictionaries from
// the network. Every place that makes one has to say so itself; a new one without it fails here.

const src = path.resolve(import.meta.dirname, '../../src');

/** Every place that makes one, with whether what stands between its brackets has `spellcheck: false`. */
function places(name: string, text: string): Array<{ at: string; off: boolean }> {
  return [...text.matchAll(/\bnew\s+(?:\w+\.)?(?:BrowserWindow|WebContentsView|BrowserView)\s*\(/g)].map((found) => {
    let end = found.index + found[0].length;
    for (let open = 1; open > 0 && end < text.length; end++) open += text[end] === '(' ? 1 : text[end] === ')' ? -1 : 0;
    return { at: `${name}:${text.slice(0, found.index).split('\n').length}`, off: /\bspellcheck: false\b/.test(text.slice(found.index, end)) };
  });
}

test('every window and page is made with the spell checker off', () => {
  const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((name) => /\.tsx?$/.test(name));
  const all = files.flatMap((name) => places(name, readFileSync(path.join(src, name), 'utf8')));
  assert.ok(all.length >= 9, `only ${all.length} found`);
  assert.deepEqual(all.filter((one) => !one.off).map((one) => one.at), []);
  assert.ok(readFileSync(path.join(src, 'main', 'index.ts'), 'utf8').includes("app.on('session-created', (session) => session.setSpellCheckerEnabled(false));"));
});

test('one that forgets it is seen', () => {
  assert.deepEqual(places('a.ts', 'new BrowserWindow({ webPreferences: { sandbox: f(true) } });\nnew electron.WebContentsView();\nnew BrowserWindow({ width: f(1), webPreferences: { spellcheck: false } });'), [
    { at: 'a.ts:1', off: false },
    { at: 'a.ts:2', off: false },
    { at: 'a.ts:3', off: true },
  ]);
});
