import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

// All the window's style sheets end up in one: two animations of the same name are one animation, the one that comes last.
// And one that is used without being there does nothing, until another sheet happens to define that name: the telephone's
// "call-in" once woke one up in the assistant's column, which then flew in from outside the window.
const root = path.join(import.meta.dirname, '..', 'src', 'renderer');
const sheets = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((one) => one.endsWith('.css')).map((file) => ({ file: file.replaceAll('\\', '/'), text: readFileSync(path.join(root, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '') }));
const WORDS = /^(none|both|forwards|backwards|infinite|alternate|alternate-reverse|reverse|normal|linear|ease|ease-in|ease-out|ease-in-out|running|paused|important|step-end|step-start|initial|inherit|unset)$/;

test('no two animations have the same name', () => {
  const places = new Map<string, string[]>();
  for (const { file, text } of sheets) for (const [, name] of text.matchAll(/@keyframes\s+([\w-]+)/g)) places.set(name!, [...(places.get(name!) ?? []), file]);
  assert.ok(places.size > 50, String(places.size));
  assert.deepEqual([...places].filter(([, files]) => files.length > 1), []);
});

test('every animation that is used is there', () => {
  const there = new Set(sheets.flatMap(({ text }) => [...text.matchAll(/@keyframes\s+([\w-]+)/g)].map(([, name]) => name!)));
  const missing = sheets.flatMap(({ file, text }) =>
    [...text.matchAll(/[\s;{]animation(?:-name)?:\s*([^;}]+)/g)].flatMap(([, value]) => {
      // cubic-bezier(…), steps(…), var(…), calc(var(…)): no names.
      let words = value!;
      for (let before = ''; before !== words; ) words = (before = words).replace(/[\w-]*\([^()]*\)/g, ' ');
      return words.split(/[\s,!]+/).filter((word) => /^[a-z][\w-]*$/i.test(word) && !WORDS.test(word) && !there.has(word)).map((word) => `${file}: ${word}`);
    }),
  );
  assert.deepEqual(missing, []);
});
