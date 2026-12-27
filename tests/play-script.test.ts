import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { pageScript, threwIn } from '../src/main/play-script.ts';

const run = async (code: string, page: object = {}): Promise<unknown> => {
  const script = pageScript(code);
  if ('problem' in script) return script;
  return runInNewContext(script.run, { document: { title: '星星' }, setTimeout, ...page });
};
/** An object made in the page's world, as this one's. */
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

test('play_script takes an expression, statements, and the inside of a function', async () => {
  assert.equal(await run('document.title'), '星星');
  assert.equal(await run('document.title;'), '星星');
  assert.equal(await run('return document.title'), '星星', 'as two members wrote it');
  assert.equal(await run('const a = 1;\nawait new Promise((r) => setTimeout(r, 5));\nreturn a + 1;'), 2);
  assert.equal(await run('const a = 2; a * 3'), 6, 'the last value counts');
  assert.deepEqual(plain(await run('{ a: 1 }')), { a: 1 }, 'an object, not a block');
  assert.equal(await run('// a note\ndocument.title // the title'), '星星');
  const world = { x: 0 };
  const twice = pageScript('const again = 1; again') as { run: string };
  const { createContext, runInContext } = await import('node:vm');
  createContext(world);
  assert.deepEqual([runInContext(twice.run, world), runInContext(twice.run, world)], [1, 1], 'the same const in two calls');
});

test('what does not run says why', async () => {
  const bad = pageScript('const a = ;');
  assert.match('problem' in bad ? bad.problem : '', /^SyntaxError: Unexpected token/);
  assert.match(threwIn(plain(await run('nothing.here'))) ?? '', /ReferenceError: nothing is not defined/);
  assert.match(threwIn(plain(await run('const a = 1; nothing.here'))) ?? '', /ReferenceError/);
  assert.match(threwIn(plain(await run('await null; throw new Error("no star")'))) ?? '', /Error: no star/);
  assert.equal(threwIn({ a: 1 }), null);
  assert.equal(threwIn(null), null);
});
