import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { DesignDocs } from '../../src/core/design/docs.ts';
import { chapterForExport, markdownToHtml } from '../../src/core/design/export.ts';
import { codeKinds, serializeChapter } from '../../src/core/design/format.ts';
import { DesignRedrafts } from '../../src/core/design/redrafts.ts';
import { DesignStore } from '../../src/core/design/store.ts';

// Core only.

const codeOf = (run: () => unknown) => {
  try {
    run();
    return 'ok';
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
};

const BACKSLASH = String.fromCharCode(92);
const BACKTICK = String.fromCharCode(96);
const OPENING = `new RegExp(${BACKTICK}`;

/**
 * The literal parts of every RegExp built from a template string in a source, with the ${…} expressions (which may hold
 * strings, even backticks) skipped. A first version matched up to the next backtick and missed a bug whose template
 * held a backtick inside ${…}.
 */
export function regExpTemplates(source: string): string[] {
  const found: string[] = [];
  let at = source.indexOf(OPENING);
  while (at >= 0) {
    let i = at + OPENING.length;
    let literal = '';
    while (i < source.length && source[i] !== BACKTICK) {
      if (source[i] === BACKSLASH) {
        literal += source.slice(i, i + 2);
        i += 2;
      } else if (source[i] === '$' && source[i + 1] === '{') {
        let depth = 1;
        i += 2;
        while (i < source.length && depth > 0) {
          const c = source[i]!;
          if (c === "'" || c === '"' || c === BACKTICK) {
            i += 1;
            while (i < source.length && source[i] !== c) i += source[i] === BACKSLASH ? 2 : 1;
          } else if (c === '{') depth += 1;
          else if (c === '}') depth -= 1;
          i += 1;
        }
        literal += ' ';
      } else {
        literal += source[i];
        i += 1;
      }
    }
    found.push(literal);
    at = source.indexOf(OPENING, i);
  }
  return found;
}

/** Single backslashes before a letter in those literal parts (in a template string they are lost). */
export function lostEscapes(source: string): string[] {
  const lost: string[] = [];
  for (const body of regExpTemplates(source)) {
    for (let i = 0; i < body.length; i += 1) {
      if (body[i] !== BACKSLASH) continue;
      if (body[i + 1] === BACKSLASH) {
        i += 1;
        continue;
      }
      if (/[a-zA-Z]/.test(body[i + 1] ?? '')) lost.push(`${BACKSLASH}${body[i + 1]} in ${body.slice(0, 60)}`);
    }
  }
  return lost;
}

describe('1. a closing fence followed by white space closes the block', () => {
  test('the block closes; headings after it still go down a level', () => {
    const text = '# 章\n\n```\n# 程式\n```   \n\n## 之後的小標\n';
    assert.deepEqual(codeKinds(text.split('\n')), [null, null, 'fence', 'fence', 'fence', null, null, null]);
    assert.ok(chapterForExport(`---\nchapter: c00001\n---\n${text}`, '章', null).includes('### 之後的小標'));
  });

  test('the guard sees a lost escape, also in a template holding a backtick inside ${…}', () => {
    const bad = `const r = ${OPENING}^ {0,3}\${fence[0] === '${BACKTICK}' ? '${BACKTICK}' : '~'}{3,}${BACKSLASH}s*$${BACKTICK});`;
    assert.equal(lostEscapes(bad).length, 1);
    const good = `const r = ${OPENING}^a${BACKSLASH}${BACKSLASH}s*$${BACKTICK});`;
    assert.deepEqual(lostEscapes(good), []);
  });

  test('every RegExp built from a template string under src: no single backslash before a letter', () => {
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.(ts|tsx|mjs|js)$/.test(name)) for (const lost of lostEscapes(readFileSync(full, 'utf8'))) found.push(`${path.relative(process.cwd(), full)}: ${lost}`);
      }
    };
    walk(path.join(import.meta.dirname, '..', '..', 'src'));
    assert.deepEqual(found, []);
  });
});

describe('2. every path that writes or accepts a whole chapter keeps the chapter id (keepsChapterId in the store)', () => {
  let dir: string;
  let project: string;
  let db: ReturnType<typeof openDatabase>;
  let store: DesignStore;
  let docs: DesignDocs;
  const user = { kind: 'user' as const, id: '' };
  const file = () => path.join(project, 'design-doc', '核心循環.md');
  const body = (id: string, text = '採集。') => serializeChapter({ id, ready: false, numbers: false, title: '核心循環', body: text });
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-design-r3d-'));
    project = path.join(dir, 'game');
    mkdirSync(project);
    db = openDatabase(path.join(dir, 'studio.sqlite'));
    const at = '2026-11-28T00:00:00.000Z';
    db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run(at);
    db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'game', project, 'k', at, at);
    store = new DesignStore(db, () => project);
    docs = new DesignDocs(store, path.join(dir, 'trash'));
    docs.create('prj_a', { title: '書', chapters: [], readingLine: '（一句）' });
    store.write('prj_a', 'loop01', '核心循環.md', body('loop01'), 'user', user);
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('a save: a different id, no id, the key twice, conflict markers are all refused; the file is untouched', () => {
    const before = readFileSync(file(), 'utf8');
    assert.equal(codeOf(() => store.write('prj_a', 'loop01', '核心循環.md', body('other1'), 'user', user)), 'invalid_text');
    assert.equal(codeOf(() => store.write('prj_a', 'loop01', '核心循環.md', '# 核心循環\n\n沒有開頭幾行。\n', 'user', user)), 'invalid_text');
    assert.equal(codeOf(() => store.write('prj_a', 'loop01', '核心循環.md', body('loop01').replace('chapter: loop01\n', 'chapter: loop01\nchapter: loop01\n'), 'user', user)), 'invalid_text');
    assert.equal(codeOf(() => store.write('prj_a', 'loop01', '核心循環.md', body('loop01', '<<<<<<< a\nx\n=======\ny\n>>>>>>> b'), 'user', user)), 'conflict_markers');
    assert.equal(readFileSync(file(), 'utf8'), before);
  });

  test('adopting an outside change: a changed id or conflict markers are refused; the accepted version stays', () => {
    writeFileSync(file(), body('zzzzzz', '外面改的。'));
    assert.equal(codeOf(() => store.adoptOutside('prj_a', 'loop01', 'outside')), 'invalid_text');
    writeFileSync(file(), body('loop01', '<<<<<<< a\nx\n=======\ny\n>>>>>>> b'));
    assert.equal(codeOf(() => store.adoptOutside('prj_a', 'loop01', 'git')), 'conflict_markers');
    assert.equal(store.accepted('prj_a', 'loop01')!.revision, 1);
  });

  test('going back writes the accepted version (id kept), whatever the disk had', () => {
    writeFileSync(file(), body('zzzzzz', '外面改的。'));
    store.revertOutside('prj_a', 'loop01');
    assert.equal(readFileSync(file(), 'utf8'), body('loop01'));
  });

  test('restore writes the last accepted version (id kept)', () => {
    docs.remove('prj_a', 'loop01', '（一句）');
    docs.restore('prj_a', 'loop01', '（一句）');
    assert.equal(readFileSync(file(), 'utf8'), body('loop01'));
  });

  test('a redraft taken after the user edited it is a save: the edit cannot change the id; the redraft itself cannot reach it', () => {
    db.prepare("INSERT INTO design_rounds (id, project_id, kind, member_id, quest_id, chapters, created_at) VALUES ('rnd_1', 'prj_a', 'question', 'mbr_x', 'qst_1', ?, 'x')").run(JSON.stringify([{ chapter: 'loop01', revision: 1 }]));
    const redrafts = new DesignRedrafts(db, store, { languageOf: () => 'zh-TW', questOf: () => ({ holderMemberId: 'mbr_x', acceptedAt: null }) });
    assert.equal(codeOf(() => redrafts.propose('mbr_x', { round_id: 'rnd_1', chapter: 'loop01', base_revision: 1, changes: [{ find: 'chapter: loop01', replace: 'chapter: zzzzzz' }], why: 'w' })), 'find_not_found');
    const { proposal_id } = redrafts.propose('mbr_x', { round_id: 'rnd_1', chapter: 'loop01', base_revision: 1, changes: [{ find: '採集。', replace: '採集與合成。' }], why: 'w' });
    const edited = redrafts.text(proposal_id).replace('chapter: loop01', 'chapter: zzzzzz');
    assert.equal(codeOf(() => store.write('prj_a', 'loop01', '核心循環.md', edited, 'user', user)), 'invalid_text');
    assert.equal(codeOf(() => redrafts.accept(proposal_id)), 'ok');
  });
});

describe('5. the HTML export uses the same judgement as the Markdown export', () => {
  test('HTML comments are not exported (a # inside never becomes a heading); indented code is a code block', () => {
    const html = markdownToHtml('# 書\n\n<!--\n# 註解裡的井號\n-->\n\n段落。\n\n    # 縮排的程式\n    let x = 1;\n\n之後。\n', 'b');
    assert.ok(!html.includes('註解裡的井號'), 'the comment is not in the HTML');
    assert.equal((html.match(/<h1>/g) ?? []).length, 1, 'only the real heading');
    assert.ok(html.includes('<pre># 縮排的程式\nlet x = 1;</pre>'));
    assert.ok(html.includes('<p>之後。</p>'));
  });
});
