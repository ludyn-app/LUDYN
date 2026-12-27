import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { CODE_LIMITS, CodeMap, listCode } from '../../src/core/knowledge/code-map.ts';
import { bare, codeFiles, read } from '../../src/core/knowledge/code-read.ts';
import { CODE_FOLD, codeMarks } from '../../src/core/knowledge/graph.ts';
import { untilGitEnds } from './helpers.ts';

// The knowledge graph's code layer.

const files = (all: Record<string, string>) => codeFiles(Object.entries(all).map(([name, text]) => read(name, text)!));
const of = (list: ReturnType<typeof files>, name: string) => list.find((one) => one.path === name)!;

test('C#: functions with their parameters, and what is used of another file, not from comments or strings', () => {
  const list = files({
    'Save/SaveManager.cs': `using UnityEngine;
public class SaveManager : MonoBehaviour {
    // Toast.Hide() is not called here
    public void Save() { Toast.Show("SaveData.Fake()"); }
    public async Task<bool> Load(int slot, string name = "x")
    {
        if (slot > 0) { var d = SaveData.FromJson(Read()); }
        return new SaveData().Ok;
    }
    IEnumerator Wait() { yield return null; }
}`,
    'Save/SaveData.cs': 'public class SaveData { public static SaveData FromJson(string s) => null; }',
    'UI/Toast.cs': 'public static class Toast { public static void Show(string s) { } }',
    'UI/Lonely.cs': 'public partial class Both { }',
    'UI/Lonely2.cs': 'public partial class Both { void Use() { Both.X(); } }',
  });
  assert.deepEqual(of(list, 'Save/SaveManager.cs').functions, ['Save()', 'Load(slot, name)', 'Wait()']);
  assert.deepEqual(of(list, 'Save/SaveManager.cs').uses, [{ path: 'Save/SaveData.cs', names: ['SaveData.FromJson()', 'SaveData()'] }, { path: 'UI/Toast.cs', names: ['Toast.Show()'] }]);
  assert.deepEqual(of(list, 'UI/Lonely2.cs').uses, [], 'a type in two files: not known which');
});

test('TypeScript and JavaScript: imports of the project, by the files they mean', () => {
  const list = files({
    'src/app.tsx': "import React from 'react';\nimport { shop, type Price as Cost } from './shop';\nimport * as util from '../lib/util.js';\nexport function App(props: Props) { shop(1); util.round(2); return null; }\nconst go = async (a: number) => a;\n// import { gone } from './gone';\n",
    'src/shop/index.ts': 'export const shop = (n: number) => n;\nclass Till {\n  ring(coin: number): void {\n    if (coin) return;\n  }\n}\n',
    'lib/util.ts': 'export function round(n: number) { return n; }',
    'lib/old.cjs': "const { round } = require('./util');\nround(1);",
  });
  assert.deepEqual(of(list, 'src/app.tsx').functions, ['App(props)', 'go(a)']);
  assert.deepEqual(of(list, 'src/app.tsx').uses, [{ path: 'lib/util.ts', names: ['util.round()'] }, { path: 'src/shop/index.ts', names: ['shop()'] }]);
  assert.deepEqual(of(list, 'src/shop/index.ts').functions, ['shop(n)', 'ring(coin)']);
  assert.deepEqual(of(list, 'lib/old.cjs').uses.map((use) => use.path), ['lib/util.ts']);
});

test('Python and GDScript', () => {
  const list = files({
    'game/main.py': 'import os\nfrom game.save import load, dump as d\nfrom . import shop\n"""from game.gone import x"""\nasync def run(self, speed=1):\n    load()\n    shop.open()\n    # d()\n',
    'game/save.py': 'def load():\n    pass\n',
    'game/shop.py': 'def open():\n    pass\n',
    'player.gd': 'extends "res://body.gd"\nclass_name Player\nconst Gun = preload("res://gun.gd")\nfunc _ready():\n\tGun.new()\nstatic func make(size: int, name = "x"): pass\n',
    'body.gd': 'func move(d): pass',
    'gun.gd': 'func fire(): pass',
    'enemy.gd': 'func hit(): Player.make(1)',
  });
  assert.deepEqual(of(list, 'game/main.py').functions, ['run(speed)']);
  assert.deepEqual(of(list, 'game/main.py').uses, [{ path: 'game/save.py', names: ['load()'] }, { path: 'game/shop.py', names: ['shop.open()'] }]);
  assert.deepEqual(of(list, 'player.gd').functions, ['_ready()', 'make(size, name)']);
  assert.deepEqual(of(list, 'player.gd').uses, [{ path: 'body.gd', names: [] }, { path: 'gun.gd', names: ['Gun.new()'] }]);
  assert.deepEqual(of(list, 'enemy.gd').uses, [{ path: 'player.gd', names: ['Player.make()'] }]);
});

test('speed: text that is not code after all does no harm: an open quote ends with its line, very long lines are passed over, and it is quick', () => {
  assert.equal(bare("it's\nfunction a() {}", 'js').code.split('\n')[1], 'function a() {}');
  const before = Date.now();
  const list = files({ 'a.ts': `${'const x = (a, '.repeat(20_000)}\nfunction ok() {}`, 'b.cs': `public ${'a '.repeat(50_000)}\npublic void Ok() {}`, 'c.ts': `import { ${'a, '.repeat(50_000)}` });
  assert.ok(Date.now() - before < 3000, String(Date.now() - before));
  assert.deepEqual([of(list, 'a.ts').functions, of(list, 'b.cs').functions], [['ok()'], ['Ok()']]);
});

const folder = () => mkdtempSync(path.join(os.tmpdir(), 'ludyn-code-'));
const put = (root: string, name: string, text = '') => {
  mkdirSync(path.join(root, path.dirname(name)), { recursive: true });
  writeFileSync(path.join(root, name), text);
};
const ready = async (map: CodeMap) => {
  for (let tries = 0; tries < 400; tries++) {
    const now = map.look('p');
    if (now.state !== 'reading') return now;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('still reading');
};

test('which files: not what git ignores; without git, not what is made or downloaded', async () => {
  const root = folder();
  for (const name of ['src/a.ts', 'src/b.d.ts', 'made/c.ts', 'node_modules/x/d.js', 'lib/e.min.js', 'notes.md']) put(root, name);
  assert.deepEqual(await listCode(root), ['made/c.ts', 'src/a.ts']);
  put(root, '.gitignore', 'made/\nnode_modules/\n');
  execFileSync('git', ['init', '-q'], { cwd: root });
  assert.deepEqual(await listCode(root), ['src/a.ts']);
  rmSync(root, { recursive: true, force: true });
});

test('never through a link, never a big file or one that is not text: only a mark', async () => {
  const root = folder();
  const away = folder();
  put(away, 'secret.ts', 'export function secret() {}');
  put(root, 'a.ts', 'function a() {}');
  put(root, 'big.ts', `function big() {}\n${'x'.repeat(CODE_LIMITS.fileBytes)}`);
  put(root, 'bin.ts', 'function bin() {}\0');
  symlinkSync(away, path.join(root, 'link'), 'junction');
  execFileSync('git', ['init', '-q'], { cwd: root });
  const map = new CodeMap(() => root);
  const { files: found } = await ready(map);
  assert.ok(!found.some((file) => file.functions.includes('secret()')), JSON.stringify(found));
  assert.deepEqual(found.filter((file) => !file.path.startsWith('link')).map((file) => [file.path, file.functions]), [['a.ts', ['a()']], ['big.ts', []], ['bin.ts', []]]);
  // Stopped: nothing is kept, and a reading under way goes no further.
  map.stop('p');
  assert.deepEqual(map.files('p'), []);
  map.look('p');
  map.stop('p');
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(map.files('p'), []);
  // The last look's git runs in the folder; while it does, the folder cannot be deleted.
  await untilGitEnds();
  rmSync(path.join(root, 'link'));
  for (const one of [root, away]) rmSync(one, { recursive: true, force: true });
});

test('many files: each folder is one mark until it is opened', () => {
  const some = (count: number) => Array.from({ length: count }, (_, n) => ({ path: n % 2 ? `a/f${n}.ts` : `f${n}.ts`, functions: [], uses: [] }));
  assert.equal(codeMarks(some(CODE_FOLD), new Set()).size, CODE_FOLD);
  const many = codeMarks(some(CODE_FOLD + 2), new Set());
  assert.deepEqual([...many.keys()].sort(), ['code:/', 'code:/a']);
  assert.equal(codeMarks(some(CODE_FOLD + 2), new Set(['a'])).size, 1 + (CODE_FOLD + 2) / 2);
});

test('speed: KM-01: a file full of text, imports or names is read in a moment', () => {
  const blank = `${'x'.repeat(60)}\n`.repeat(8000);
  const many = (n: number, line: (n: number) => string) => Array.from({ length: n }, (_, at) => line(at)).join('\n');
  const heavy: Record<string, string> = {
    'a.py': `${many(40, (n) => `import mod${n}`)}\n"""${blank}"""\n`,
    'b.py': `${many(9000, (n) => `from pkg${n} import name${n}, other${n}`)}\n`,
    'c.gd': `"""${blank}"""\nclass_name C\n${many(3000, (n) => `const G${n} = preload("res://x.gd")`)}`,
    'x.gd': 'func go(): pass',
    'd.ts': many(9000, (n) => `import { name${n} } from './e';`),
    'e.ts': `/* ${blank} */ export const a = 1;`,
    'f.cs': many(9000, (n) => `class T${n} { U${n} u; }`),
    'g.cs': many(9000, (n) => `class U${n} { T${n} t; }`),
  };
  const began = Date.now();
  for (const [name, text] of Object.entries(heavy)) {
    const at = Date.now();
    files({ [name]: text, 'x.gd': 'func go(): pass' });
    assert.ok(Date.now() - at < 2000, `${name}: ${Date.now() - at} ms`);
  }
  files(heavy);
  assert.ok(Date.now() - began < 12_000, String(Date.now() - began));
});
