import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { DesignDocs } from '../../src/core/design/docs.ts';
import { DesignStore, PATH_SEPARATOR, checkFolderName, designFolderPlace } from '../../src/core/design/store.ts';
import { markdownToHtml } from '../../src/core/design/export.ts';
import { codeLayout, hasConflictMarkers } from '../../src/core/design/format.ts';

// The design doc folder is always inside the project. "..\outside" got past the name check (a lost backslash) and
// the first confirmation wrote front matter into a file outside the project. Now every entry point checks the name
// and then the folder's real place. Core only; the overview and the guard hook through a real core are in
// design-routes and design-guard-route.

const BS = String.fromCharCode(92);
const win = (...parts: string[]) => parts.join(BS);

let dir: string;
let project: string;
let outside: string;
let db: ReturnType<typeof openDatabase>;
let store: DesignStore;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-design-r99d1c26-'));
  project = path.join(dir, 'game');
  outside = path.join(dir, 'outside');
  mkdirSync(project);
  // A folder next to the project that looks like a design doc: a chapter without front matter (what got a header).
  mkdirSync(path.join(outside, 'y'), { recursive: true });
  writeFileSync(path.join(outside, '使用者的筆記.md'), '# 使用者的筆記\r\n\r\n不能被動到。\r\n');
  writeFileSync(path.join(outside, 'y', '另一份.md'), '前言\n# 另一份\n');
  // A file with conflict markers: if the folder were read before being refused, the answer would name it (a refusal
  // for the files, not for the folder).
  writeFileSync(path.join(outside, '衝突.md'), '# 衝突\n\n<<<<<<< a\nx\n=======\ny\n>>>>>>> b\n');
  // A junction inside the project that leads out of it.
  symlinkSync(outside, path.join(project, 'link-out'), 'junction');
  db = openDatabase(path.join(dir, 'studio.sqlite'));
  const at = '2026-11-28T00:00:00.000Z';
  db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run(at);
  db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'game', project, 'k', at, at);
  store = new DesignStore(db, () => project);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Every file and folder under `root` with its size and modified time, to show nothing was made or changed. */
function snapshot(root: string): string[] {
  const out: string[] = [];
  const walk = (folder: string) => {
    for (const name of readdirSync(folder).sort()) {
      const full = path.join(folder, name);
      const stat = statSync(full);
      out.push(`${path.relative(root, full)} ${stat.isDirectory() ? 'dir' : `${stat.size} ${stat.mtimeMs} ${readFileSync(full, 'utf8')}`}`);
      if (stat.isDirectory()) walk(full);
    }
  };
  walk(root);
  return out;
}

const refused = (error: unknown) => (error as { code?: string }).code === 'invalid_folder';

/** Names Windows reads another way. */
const ESCAPES = (): Array<[string, string]> => [
  [win('..', 'outside'), '..\\outside'],
  ['../outside', '../outside'],
  [win('x', '..', '..', 'outside', 'y'), 'x\\..\\..\\outside\\y'],
  ['x/../../outside', 'x/../../outside'],
  [outside, 'a full path'],
  ['C:outside', 'a drive letter without a slash (relative to that drive)'],
  [win('D:', 'design'), 'another drive'],
  [win('', '', 'fileserver', 'share', 'design'), 'a share'],
  [win('', '', 'localhost', 'C$', 'design'), 'a share pointing back at this computer'],
  [win('.. ', 'outside'), '".. " (Windows drops the space)'],
  [win('...', 'outside'), '"..."'],
  ['link-out', 'a junction in the project leading out'],
  [win('link-out', 'y'), 'a folder under that junction'],
  ['design:stream', 'a stream name'],
  ['', 'empty'],
];

describe('1. folders outside the project are refused everywhere, and nothing outside is made or changed', () => {
  test('the name and real-place checks themselves', () => {
    for (const [bad, label] of ESCAPES()) assert.throws(() => designFolderPlace(project, bad), refused, label);
    assert.equal(designFolderPlace(project, 'design-doc'), path.join(project, 'design-doc'));
    assert.equal(designFolderPlace(project, 'docs/design'), path.join(project, 'docs', 'design'));
    assert.equal(designFolderPlace(project, win('docs', 'design')), path.join(project, 'docs', 'design'));
  });

  test('creating a doc: refused, nothing recorded, nothing made outside', () => {
    const before = snapshot(dir);
    const docs = new DesignDocs(store, path.join(dir, 'trash'));
    for (const [bad, label] of ESCAPES()) {
      if (bad === '') continue; // empty means "the default folder" here
      assert.throws(() => docs.create('prj_a', { folder: bad, title: '書', chapters: [{ title: '一', numbers: false }], readingLine: '照順序讀。' }), refused, label);
      assert.equal(store.doc('prj_a'), undefined, label);
    }
    assert.deepEqual(snapshot(dir).filter((line) => !line.startsWith('studio.sqlite')), before.filter((line) => !line.startsWith('studio.sqlite')));
    assert.equal(existsSync(path.join(process.cwd(), 'outside')), false, '"C:outside" made nothing next to the working folder');
  });

  test('the first confirmation: refused before any file is read or written; the user\'s files outside are untouched', () => {
    const before = snapshot(dir);
    const docs = new DesignDocs(store, path.join(dir, 'trash'));
    for (const [bad, label] of ESCAPES()) {
      if (bad === '') continue; // empty means "the default folder" here
      assert.throws(() => docs.confirmExisting('prj_a', bad), refused, label);
      assert.equal(store.doc('prj_a'), undefined, label);
    }
    assert.deepEqual(snapshot(dir).filter((line) => !line.startsWith('studio.sqlite')), before.filter((line) => !line.startsWith('studio.sqlite')));
    assert.equal(readFileSync(path.join(outside, '使用者的筆記.md'), 'utf8'), '# 使用者的筆記\r\n\r\n不能被動到。\r\n');
  });

  test('a folder recorded earlier and replaced by a junction out of the project since: every read and write refuses', () => {
    const docs = new DesignDocs(store, path.join(dir, 'trash'));
    docs.create('prj_a', { title: '書', chapters: [{ title: '一', numbers: false }], readingLine: '照順序讀。' });
    rmSync(path.join(project, 'design-doc'), { recursive: true });
    symlinkSync(outside, path.join(project, 'design-doc'), 'junction');
    const before = snapshot(outside);
    assert.throws(() => store.folderPath('prj_a'), refused);
    assert.throws(() => store.folderPath('prj_a', true), refused);
    assert.throws(() => docs.contents('prj_a'), refused);
    assert.deepEqual(snapshot(outside), before);
  });

  test('a row written by an older version with "..\\outside" is refused when used, not followed', () => {
    db.prepare('INSERT INTO design_docs (project_id, folder, created_at) VALUES (?, ?, ?)').run('prj_a', win('..', 'outside'), '2026-11-28T00:00:00.000Z');
    assert.throws(() => store.folderPath('prj_a'), refused);
  });

  test('a normal folder, one level and two levels down, works as before', () => {
    const docs = new DesignDocs(store, path.join(dir, 'trash'));
    mkdirSync(path.join(project, 'docs', 'design'), { recursive: true });
    writeFileSync(path.join(project, 'docs', 'design', '甲.md'), '# 甲\n');
    assert.equal(docs.confirmExisting('prj_a', win('docs', 'design')).length, 1);
    assert.equal(store.folderPath('prj_a'), path.join(project, 'docs', 'design'));
    assert.match(readFileSync(path.join(project, 'docs', 'design', '甲.md'), 'utf8'), /^---\nchapter: /);
  });
});

describe('3. the separator class and other path character classes, by behaviour', () => {
  test('PATH_SEPARATOR splits on both slashes; checkFolderName refuses ".." behind either', () => {
    assert.deepEqual('a/b'.split(PATH_SEPARATOR), ['a', 'b']);
    assert.deepEqual(win('a', 'b').split(PATH_SEPARATOR), ['a', 'b']);
    for (const bad of [win('..', 'x'), '../x', win('a', '..'), 'a/..']) assert.throws(() => checkFolderName(bad), refused, bad);
  });

  test('no regular expression under src has a character class with an escaped slash and no backslash (a lost escape)', () => {
    // "[\/]" means only "/": the escape before the slash is not needed, so it is most likely what is left of "[\\/]".
    const found: string[] = [];
    const walk = (folder: string) => {
      for (const name of readdirSync(folder)) {
        const full = path.join(folder, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.(ts|tsx|mjs|js)$/.test(name)) {
          const lines = readFileSync(full, 'utf8').split('\n');
          lines.forEach((line, index) => {
            for (const match of line.matchAll(/\[([^\]\n]*)\]/g)) {
              const body = match[1]!;
              // Only what can be a class in a regular expression literal: no white space, quotes or commas (an array
              // of patterns is not one class), and every slash escaped.
              if (/[\s'",`]/.test(body) || /(^|[^\\])\//.test(body)) continue;
              if (body.includes(`${BS}/`) && !body.includes(`${BS}${BS}`)) found.push(`${path.relative(process.cwd(), full)}:${index + 1}: [${body}]`);
            }
          });
        }
      }
    };
    walk(path.join(import.meta.dirname, '..', '..', 'src'));
    assert.deepEqual(found, []);
  });
});

describe('4. a first confirmation that stopped half-way, then run on another folder', () => {
  const put = (folder: string, files: Record<string, string>) => {
    mkdirSync(path.join(project, folder), { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(project, folder, name), text);
  };
  const failingOnSecond = () => {
    let writes = 0;
    return new DesignDocs(store, path.join(dir, 'trash'), {
      write: (file, text) => {
        writes += 1;
        if (writes === 2) throw new Error('disk full (stand-in)');
        writeFileSync(file, text);
      },
    });
  };

  test('the chapters taken in from the first folder are forgotten; only the second folder\'s are the doc', () => {
    put('design-a', { '一.md': '# 一\n', '二.md': '# 二\n', '三.md': '# 三\n' });
    put('design-b', { '甲.md': '# 甲\n', '乙.md': '# 乙\n' });
    assert.throws(() => failingOnSecond().confirmExisting('prj_a', 'design-a'), (error: unknown) => (error as { code?: string }).code === 'confirm_incomplete');
    assert.equal(store.chapters('prj_a').length, 1, 'one chapter from design-a was taken in before the failure');
    const fromA = store.chapters('prj_a')[0]!.chapterId;
    const docs = new DesignDocs(store, path.join(dir, 'trash'));
    docs.confirmExisting('prj_a', 'design-b');
    assert.equal(store.doc('prj_a')!.folder, 'design-b');
    assert.deepEqual(store.chapters('prj_a').map((c) => c.file).sort(), ['乙.md', '甲.md']);
    assert.equal(store.accepted('prj_a', fromA), undefined, 'design-a\'s chapter is not part of the doc');
    assert.equal(store.deleted('prj_a', fromA), undefined, 'nor among deleted chapters to restore');
    assert.match(readFileSync(path.join(project, 'design-a', '一.md'), 'utf8'), /^---\nchapter: /, 'front matter already written in design-a stays (said in the record)');
  });

  test('the same folder again goes on from where it stopped (nothing forgotten); another folder refused for its files changes nothing', () => {
    put('design-a', { '一.md': '# 一\n', '二.md': '# 二\n' });
    put('design-c', { '丙.md': '# 丙\n\n<<<<<<< a\nx\n=======\ny\n>>>>>>> b\n' });
    assert.throws(() => failingOnSecond().confirmExisting('prj_a', 'design-a'), (error: unknown) => (error as { code?: string }).code === 'confirm_incomplete');
    const docs = new DesignDocs(store, path.join(dir, 'trash'));
    assert.throws(() => docs.confirmExisting('prj_a', 'design-c'), (error: unknown) => (error as { code?: string }).code === 'conflict_markers');
    assert.equal(store.doc('prj_a')!.folder, 'design-a', 'refused: the earlier run is kept as it was');
    assert.equal(store.chapters('prj_a').length, 1);
    docs.confirmExisting('prj_a', 'Design-A'); // the same folder written in other case: Windows names ignore case
    assert.deepEqual(store.chapters('prj_a').map((c) => c.file).sort(), ['一.md', '二.md']);
    assert.notEqual(store.doc('prj_a')!.confirmedAt, null);
  });
});

describe('list examples in the HTML export (a code block under a list item)', () => {
  const FENCE = '`'.repeat(3);

  test('(a) a fence indented four spaces under a "-" item is a code block, not a paragraph with the backticks in it', () => {
    const md = ['前言（標題之前的字）', '# 章', '', '- 第一項', `    ${FENCE}`, '    # 不是標題', '    <b>x</b>', `    ${FENCE}`, '- 第二項'].join('\r\n');
    const html = markdownToHtml(md, '書');
    assert.ok(html.includes('<pre># 不是標題\n&lt;b&gt;x&lt;/b&gt;</pre>'), html);
    assert.ok(!html.includes(FENCE), 'no backticks left in the page');
    assert.equal((html.match(/<h1>/g) ?? []).length, 1, 'only the chapter title is a heading');
    assert.ok(html.includes('<li>第一項</li>') && html.includes('<li>第二項</li>'));
  });

  test('(b) eight spaces under a numbered item, after a blank line, is a code block (the item\'s three, then four)', () => {
    const md = ['1. 第一步', '', '        const a = 1;', '        # 註解', '', '2. 第二步'].join('\n');
    const html = markdownToHtml(md, '書');
    assert.ok(html.includes('<pre> const a = 1;\n # 註解</pre>'), html);
    assert.ok(!/<p>[^<]*const a/.test(html), 'not a paragraph');
  });

  test('what stayed as it was: a continuation paragraph under an item, a two-space fence, code outside a list', () => {
    const md = ['- 第一項', '', '    接續的第二段', '- 第二項', `  ${FENCE}`, '  # 程式', `  ${FENCE}`, '', '清單結束。', '', '    真的程式碼'].join('\n');
    assert.deepEqual(codeLayout(md.split('\n')).kinds, [null, null, null, null, 'fence', 'fence', 'fence', null, null, null, 'indented']);
    const html = markdownToHtml(md, '書');
    assert.match(html, /<p> *接續的第二段<\/p>/,'a paragraph (its leading spaces kept in the source, as before)');
    assert.ok(html.includes('<pre># 程式</pre>'), 'the item\'s two spaces are dropped too');
    assert.ok(html.includes('<pre>真的程式碼</pre>'));
    // Outside a list, a fence indented by two spaces takes two spaces off its lines too (as CommonMark does).
    assert.ok(markdownToHtml(['  ' + FENCE, '  x', '    y', '  ' + FENCE].join('\n'), '書').includes('<pre>x\n  y</pre>'));
  });

  test('conflict markers inside such a block are shown, not counted (the known limit holds for list items too)', () => {
    const md = ['# 章', '', '- 例子：', `    ${FENCE}`, '    <<<<<<< HEAD', '    我這邊', '    =======', '    合併進來的', '    >>>>>>> branch', `    ${FENCE}`].join('\n');
    assert.equal(hasConflictMarkers(md), false);
  });
});
