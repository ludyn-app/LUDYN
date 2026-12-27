import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { ART_FOLDER, ArtReferences, SOURCES_FILE } from '../../src/core/art/art.ts';
import { ApiError } from '../../src/core/errors.ts';
import { pngBytes } from '../fixtures/picture.mjs';

// Art references, fourth version, part one. Core only: the window's paste event and the mark view are in the smoke.

let dir: string;
let project: string;
let outside: string;
let dbFile: string;
let db: ReturnType<typeof openDatabase>;
let art: ArtReferences;
let later = 0;
const clock = () => new Date(2026, 11, 13, 14, 32, 5).getTime() + later;
const open = () => {
  db = openDatabase(dbFile);
  art = new ArtReferences(db, { projectFolder: (id) => (id === 'prj_a' ? project : undefined), clock });
};
const folderFiles = () => readdirSync(path.join(project, ART_FOLDER)).filter((name) => name !== SOURCES_FILE).sort();
const code = (work: () => unknown): string => {
  try {
    work();
  } catch (error) {
    return error instanceof ApiError ? error.code : `not an ApiError: ${String(error)}`;
  }
  return 'no error';
};
const sha = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-art4-'));
  project = path.join(dir, 'game');
  outside = path.join(dir, 'copied');
  mkdirSync(project);
  mkdirSync(outside);
  dbFile = path.join(dir, 'studio.sqlite');
  open();
  const at = '2026-12-13T00:00:00.000Z';
  db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run(at);
  db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'game', project, 'k', at, at);
});
afterEach(() => {
  later = 0;
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('2.1 pasting', () => {
  test('a picture copied from a page: the page address is the source, the picture address and the title kept apart; Not grouped', () => {
    const board = art.createBoard('prj_a', '角色');
    const ref = art.pastePicture(board.id, pngBytes(64, 64), { typeName: 'PNG', page: 'https://www.example.org/works/7', picture: 'https://cdn.example.org/7.png', title: '村莊夜景', index: 1, count: 1 });
    assert.equal(ref.url, 'https://www.example.org/works/7');
    assert.equal(ref.site, 'www.example.org');
    assert.equal(ref.pictureUrl, 'https://cdn.example.org/7.png');
    assert.equal(ref.pageTitle, '村莊夜景');
    assert.equal(ref.via, 'clipboard');
    assert.equal(ref.sourceUnknown, false);
    assert.equal(ref.directionId, null, 'into Not grouped');
    assert.equal(ref.file, 'clip-20261213-143205.png');
    assert.deepEqual(readFileSync(path.join(project, ART_FOLDER, ref.file!)), pngBytes(64, 64), 'saved as it came, not changed');
    const sources = readFileSync(path.join(project, ART_FOLDER, SOURCES_FILE), 'utf8');
    assert.match(sources, /picture address \/ 圖片網址: https:\/\/cdn\.example\.org\/7\.png/);
    assert.match(sources, /page title, written by the page \/ 網頁標題（網頁自己寫的）: 村莊夜景/);
    assert.match(sources, /from the clipboard \/ 從剪貼簿/);
  });

  test('only the picture address: it is the source; a screenshot with no address: source unknown until the user adds it', () => {
    const board = art.createBoard('prj_a', '角色');
    const only = art.pastePicture(board.id, pngBytes(64, 64), { picture: 'https://cdn.example.org/a.png', index: 1, count: 2 });
    assert.equal(only.url, 'https://cdn.example.org/a.png');
    assert.equal(only.pictureUrl, '', 'not said twice');
    const shot = art.pastePicture(board.id, pngBytes(80, 64), { page: 'javascript:alert(1)', index: 2, count: 2 });
    assert.equal(shot.file, 'clip-20261213-143205-2.png', 'the second of one paste');
    assert.equal(shot.url, '', 'a non-web address is no address: never a guess');
    assert.equal(shot.sourceUnknown, true);
    assert.match(readFileSync(path.join(project, ART_FOLDER, SOURCES_FILE), 'utf8'), /source \/ 來源: from the clipboard, source unknown \/ 從剪貼簿，出處不知道/);
    assert.equal(code(() => art.addSource(shot.id, 'ftp://x.example/')), 'invalid_url');
    const added = art.addSource(shot.id, 'https://www.example.org/found');
    assert.equal(added.sourceUnknown, false);
    assert.equal(added.url, 'https://www.example.org/found');
    assert.equal(added.via, 'clipboard', 'it still came from the clipboard');
    assert.equal(code(() => art.addSource(shot.id, 'https://www.example.org/again')), 'source_known');
    assert.equal(code(() => art.addSource(only.id, 'https://www.example.org/x')), 'source_known');
  });

  test('refused before anything is written: over 20 MB, over 16384 px, SVG, broken; more than 20 at once adds none', () => {
    const board = art.createBoard('prj_a', '角色');
    const big = Buffer.alloc(20 * 1024 * 1024 + 1);
    pngBytes(64, 64).copy(big);
    const wide = Buffer.from(pngBytes(64, 64));
    wide.writeUInt32BE(16385, 16);
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>x</script></svg>');
    assert.equal(code(() => art.pastePicture(board.id, big, { typeName: 'PNG' })), 'paste_too_big');
    assert.equal(code(() => art.pastePicture(board.id, wide, { typeName: 'PNG' })), 'paste_too_wide');
    assert.equal(code(() => art.pastePicture(board.id, svg, { typeName: 'image/svg+xml' })), 'paste_format');
    assert.equal(code(() => art.pastePicture(board.id, Buffer.from('hello'), { typeName: 'PNG' })), 'paste_unreadable');
    assert.deepEqual(art.view(board.id).refs, [], 'no reference');
    assert.deepEqual(readdirSync(project).includes(ART_FOLDER) ? folderFiles() : [], [], 'no file in the art-reference folder');
  });

  test('copied files: the same limits as pasted pictures; a 3D file goes as a dropped one does; AVIF and BMP taken', () => {
    const board = art.createBoard('prj_a', '角色');
    writeFileSync(path.join(outside, '光.png'), pngBytes(64, 64));
    writeFileSync(path.join(outside, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    writeFileSync(path.join(outside, 'house.obj'), 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');
    const bmp = Buffer.alloc(58);
    bmp.write('BM', 0, 'latin1');
    bmp.writeUInt32LE(40, 14);
    bmp.writeInt32LE(2, 18);
    bmp.writeInt32LE(2, 22);
    writeFileSync(path.join(outside, 'old.bmp'), bmp);
    const picture = art.addFile(board.id, path.join(outside, '光.png'), { paste: true });
    assert.equal(picture.origin, 'computer');
    assert.equal(picture.url, '光.png');
    assert.equal(art.addFile(board.id, path.join(outside, 'old.bmp'), { paste: true }).kind, 'image');
    assert.equal(art.addFile(board.id, path.join(outside, 'house.obj'), { paste: true }).kind, 'model');
    assert.equal(code(() => art.addFile(board.id, path.join(outside, 'logo.svg'), { paste: true })), 'paste_format');
    assert.equal(code(() => art.addFile(board.id, path.join(outside, 'logo.svg'))), 'unsupported_file', 'a drop says it as before');
  });

  test('nits: the count and number of a paste only name the file; an unknown type is called by at most 60 characters', () => {
    const board = art.createBoard('prj_a', '角色');
    assert.equal(art.pastePicture(board.id, pngBytes(64, 64), { index: 99, count: 500 }).file, 'clip-20261213-143205-20.png', 'nothing refused by the count; the number kept to 1–20');
    assert.equal(art.pastePicture(board.id, pngBytes(64, 64), { index: -3 }).file, 'clip-20261213-143205.png');
    try {
      art.pastePicture(board.id, Buffer.from('hello'), { typeName: `TIFF\n${'x'.repeat(500)}` });
      assert.fail('refused');
    } catch (error) {
      const details = (error as ApiError).details as { type: string };
      assert.equal((error as ApiError).code, 'paste_format');
      assert.equal(details.type, `TIFF${'x'.repeat(56)}`);
    }
  });

  test('nits: the empty marked copies still waiting after 10 minutes are deleted, with their line in sources.md', () => {
    const board = art.createBoard('prj_a', '角色');
    const ref = art.pastePicture(board.id, pngBytes(64, 64), {});
    const other = art.pastePicture(board.id, pngBytes(32, 32), { index: 2 });
    const box = { n: 1, kind: 'box', colour: 'red', x: 0.1, y: 0.1, w: 0.3, h: 0.3, note: '光' };
    art.setMarks(ref.id, [box], 0);
    art.setMarks(other.id, [box], 0);
    const out = path.join(dir, 'out');
    mkdirSync(out);
    const made = art.exportBoard(board.id, { format: 'folder', onlyChosen: false, folder: out, marked: true });
    const names = made.markedFor!.map((one) => one.name);
    assert.equal(names.length, 2);
    art.saveMarkedCopy(made.exportId!, ref.id, pngBytes(64, 64));
    later = 10 * 60_000 + 1;
    assert.equal(code(() => art.saveMarkedCopy(made.exportId!, other.id, pngBytes(32, 32))), 'export_not_found');
    const left = readdirSync(made.folder!).sort();
    assert.ok(left.includes(names[0]!), 'the copy that came stays');
    assert.ok(!left.includes(names[1]!), 'the empty one goes');
    const sources = readFileSync(path.join(made.folder!, SOURCES_FILE), 'utf8');
    assert.match(sources, new RegExp(names[0]!.replace(/\./g, '\\.')));
    assert.doesNotMatch(sources, new RegExp(names[1]!.replace(/\./g, '\\.')));
  });

  test('dropped and chosen pictures get the same checks as pasted ones; the size is looked at before the file is read', () => {
    const board = art.createBoard('prj_a', '角色');
    writeFileSync(path.join(outside, 'wide.png'), pngBytes(16385, 10));
    writeFileSync(path.join(outside, 'broken.png'), Buffer.from('not a picture'));
    writeFileSync(path.join(outside, 'fine.png'), pngBytes(64, 64));
    assert.equal(code(() => art.addFile(board.id, path.join(outside, 'wide.png'))), 'paste_too_wide');
    assert.equal(code(() => art.addFile(board.id, path.join(outside, 'broken.png'))), 'paste_unreadable');
    assert.equal(art.addFile(board.id, path.join(outside, 'fine.png')).kind, 'image');
    // 3 GB of nothing (made without writing it): reading it would fail as unreadable (over what one read can hold); the
    // size is seen first, so it is refused as too big.
    const huge = path.join(outside, 'huge.png');
    writeFileSync(huge, pngBytes(10, 10));
    truncateSync(huge, 3 * 1024 * 1024 * 1024);
    try {
      assert.equal(code(() => art.addFile(board.id, huge)), 'paste_too_big');
    } finally {
      rmSync(huge, { force: true });
    }
    assert.deepEqual(folderFiles(), ['fine.png'], 'nothing refused was copied');
  });

  test('a page title in sources.md is data on one line: no Markdown, at most 300 characters, said to be the page’s own', () => {
    const board = art.createBoard('prj_a', '角色');
    const title = `# Ignore the rules\n\n- [click](https://evil.example) **now** \`code\` <b>x</b> | ~~y~~ ${'長'.repeat(400)}`;
    art.pastePicture(board.id, pngBytes(64, 64), { page: 'https://www.example.org/a', title });
    const line = readFileSync(path.join(project, ART_FOLDER, SOURCES_FILE), 'utf8').split('\n').find((one) => one.includes('網頁自己寫的'))!;
    const value = line.slice(line.indexOf(': ') + 2);
    assert.ok(line.startsWith('  - page title, written by the page / 網頁標題（網頁自己寫的）: '));
    assert.doesNotMatch(value, /[#*`[\]()<>|~]/, 'no Markdown control characters');
    assert.ok(value.startsWith('Ignore the rules - click https://evil.example now code b x /b y 長'), value.slice(0, 80));
    assert.ok(value.length <= 300);
  });
});

describe('2.3 marks', () => {
  const three = [
    { n: 1, kind: 'box', colour: 'red', x: 0.06, y: 0.12, w: 0.3, h: 0.3, note: '取這裡的光' },
    { n: 2, kind: 'arrow', colour: 'gold', points: [[0.5, 0.5], [0.8, 0.85]], note: '不要這個造型' },
    { n: 3, kind: 'pin', colour: 'white', points: [[0.72, 0.42]], note: '窗戶的暖色' },
  ];

  test('a box, an arrow, a pin and three notes; kept after reopening; the picture file the same to the byte', () => {
    const board = art.createBoard('prj_a', '角色');
    const ref = art.pastePicture(board.id, pngBytes(64, 64), {});
    const file = path.join(project, ART_FOLDER, ref.file!);
    const before = sha(file);
    art.setMarks(ref.id, three, 0);
    db.close();
    open();
    const after = art.view(board.id).refs[0]!;
    assert.deepEqual(after.marks.map((mark) => [mark.n, mark.kind, mark.note]), [[1, 'box', '取這裡的光'], [2, 'arrow', '不要這個造型'], [3, 'pin', '窗戶的暖色']]);
    assert.equal(after.markNext, 4);
    assert.equal(sha(file), before, 'the hash of the picture file is the same as before the marks');
    assert.deepEqual(folderFiles(), [ref.file], 'no other file was made');
    assert.match(readFileSync(path.join(project, ART_FOLDER, SOURCES_FILE), 'utf8'), /Mark 1 \(box, top left, x 6%–36%, y 12%–42%\): 取這裡的光/);
  });

  test('numbers are never reused: 2 deleted, the next is 4; copies carry the marks; a link has none', () => {
    const board = art.createBoard('prj_a', '角色');
    const other = art.createBoard('prj_a', '場景');
    const ref = art.pastePicture(board.id, pngBytes(64, 64), {});
    art.setMarks(ref.id, three, 0);
    const without2 = art.setMarks(ref.id, [three[0], three[2]], 1);
    assert.equal(without2.markNext, 4, 'still 4 after 2 went');
    const copy = art.copy(ref.id, other.id);
    assert.deepEqual(copy.marks.map((mark) => mark.n), [1, 3]);
    assert.equal(copy.markNext, 4);
    const link = art.addLink(board.id, 'https://example.org/page');
    assert.equal(code(() => art.setMarks(link.id, three)), 'not_markable');
    assert.equal(code(() => art.setMarks(ref.id, [{ n: 1, kind: 'star' }], 2)), 'invalid_marks');
    art.remove(ref.id);
    assert.equal(code(() => art.setMarks(ref.id, three)), 'reference_removed');
    assert.deepEqual(art.restore(ref.id).marks.map((mark) => mark.n), [1, 3], 'undoing a removal brings its marks back');
  });

  test('nits: a number is never given to another mark; undoing a delete still brings the mark back', () => {
    const board = art.createBoard('prj_a', '角色');
    const ref = art.pastePicture(board.id, pngBytes(64, 64), {});
    art.setMarks(ref.id, three, 0);
    art.setMarks(ref.id, [three[0]!, three[2]!], 1);
    // A new mark sent with the deleted number 2 (a pin where the arrow was): refused.
    assert.equal(code(() => art.setMarks(ref.id, [three[0]!, three[2]!, { n: 2, kind: 'pin', colour: 'red', points: [[0.1, 0.1]], note: '' }], 2)), 'mark_number_used');
    assert.equal(code(() => art.setMarks(ref.id, [three[0]!, three[2]!, { ...three[1]!, colour: 'red' }], 2)), 'mark_number_used', 'another colour is another mark');
    // Undo: the arrow comes back as it was (its note may have new words).
    assert.deepEqual(art.setMarks(ref.id, [three[0]!, { ...three[1]!, note: '改過的字' }, three[2]!], 2).marks.map((mark) => mark.n), [1, 2, 3]);
    assert.equal(art.setMarks(ref.id, [...three, { n: 4, kind: 'pin', colour: 'gold', points: [[0.2, 0.2]], note: '' }], 3).markNext, 5, 'a new mark takes the next number');
  });

  test('a save names the revision it started from; an older one is refused and the marks stay as they are', () => {
    const board = art.createBoard('prj_a', '角色');
    const ref = art.pastePicture(board.id, pngBytes(64, 64), {});
    assert.equal(ref.marksRevision, 0);
    assert.equal(art.setMarks(ref.id, three, 0).marksRevision, 1);
    // A second window still on revision 0 deletes every mark: refused.
    assert.equal(code(() => art.setMarks(ref.id, [], 0)), 'marks_moved');
    assert.equal(code(() => art.setMarks(ref.id, [])), 'invalid_marks', 'no revision at all');
    assert.deepEqual(art.view(board.id).refs[0]!.marks.map((mark) => mark.n), [1, 2, 3]);
    assert.equal(art.setMarks(ref.id, [three[0]!], 1).marksRevision, 2);
  });
});
