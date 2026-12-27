import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

// The drawn icons (assets/icons/): every drawing has its record and the other way round, only what passed its review is
// there, and a drawing is nothing but shapes in the window's own colours.

const folder = path.join(import.meta.dirname, '..', 'assets', 'icons');
interface Source {
  tool: string;
  date: string;
  prompt: string;
}
const manifest = JSON.parse(readFileSync(path.join(folder, 'manifest.json'), 'utf8')) as { prompts: string; icons: Array<{ file: string; source: Source; review: { result: string }; history: Array<{ source: Source; review: { result: string } }> }> };
const drawings = readdirSync(folder, { recursive: true }).map((file) => String(file).replaceAll('\\', '/')).filter((file) => file.endsWith('.svg'));
const read = (file: string) => readFileSync(path.join(folder, file), 'utf8');

test('each drawing has a record that says where it is from and that it passed; none is there without', () => {
  assert.deepEqual(manifest.icons.map((one) => one.file).sort(), drawings.sort());
  for (const one of manifest.icons) {
    assert.equal(one.review.result, 'pass', one.file);
    for (const { tool, date, prompt } of [one.source, ...one.history.map((earlier) => earlier.source)]) {
      assert.ok(tool && /^\d{4}-\d\d-\d\d$/.test(date), one.file);
      assert.ok(read(prompt).length > 0, prompt);
    }
  }
});

test('the words the drawings were asked for with are said to be a tidied version, not what the user sent', () => {
  assert.match(manifest.prompts, /Codex 整理過的版本，使用者送出的原文待補/);
  for (const file of readdirSync(path.join(folder, 'prompts'))) assert.doesNotMatch(read(`prompts/${file}`), /修訂原文/, file);
});

test('a drawing is shapes only: no script, picture, words, link, style or colour of its own', () => {
  for (const file of drawings) {
    const text = read(file);
    assert.match(text, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="[\d ]+"/, file);
    assert.deepEqual([...new Set([...text.matchAll(/<([a-zA-Z]+)/g)].map(([, name]) => name))].filter((name) => !['svg', 'g', 'path', 'circle', 'rect', 'ellipse', 'line', 'polyline', 'polygon'].includes(name!)), [], file);
    assert.doesNotMatch(text.replace('http://www.w3.org/2000/svg', ''), /#[0-9a-f]{3,8}\b|rgb\(|url\(|href|\son\w+=|style=|:\/\//i, file);
    for (const [, colour] of text.matchAll(/(?:fill|stroke)="([^"]+)"/g)) assert.ok(['none', 'currentColor', 'var(--sticker-fill)', 'var(--accent)', 'var(--ivory)'].includes(colour!), `${file}: ${colour}`);
  }
});

test('every icon the screens ask for is there', () => {
  const root = path.join(import.meta.dirname, '..', 'src', 'renderer');
  const asked = new Set<string>();
  for (const file of readdirSync(root, { recursive: true }).map(String).filter((one) => /\.(tsx|css)$/.test(one))) {
    for (const [, name] of readFileSync(path.join(root, file), 'utf8').matchAll(/['"/]((?:rail|action|badge|sign|state)\/[a-z-]+)(?:\.svg)?['"]/g)) asked.add(`${name}.svg`);
  }
  assert.ok(asked.size > 40, String(asked.size));
  assert.deepEqual([...asked].filter((one) => !drawings.includes(one)), []);
  // What is kept without a place yet: the marks on a portrait's corner.
  assert.deepEqual(drawings.filter((one) => !asked.has(one)).sort(), ['state/asking.svg', 'state/crashed.svg', 'state/finished.svg', 'state/fresh.svg', 'state/resting.svg', 'state/working.svg']);
});
