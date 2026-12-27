import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { ART_FOLDER, ArtReferences, SOURCES_FILE, SUGGESTION_WHY_MAX, sketchfabUid } from '../../src/core/art/art.ts';

// Art references, first version. Core only.

let dir: string;
let project: string;
let outside: string;
let dbFile: string;
let db: ReturnType<typeof openDatabase>;
let art: ArtReferences;
const open = () => {
  db = openDatabase(dbFile);
  art = new ArtReferences(db, { projectFolder: (id) => (id === 'prj_a' ? project : undefined) });
};
const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-art-'));
  project = path.join(dir, 'game');
  outside = path.join(dir, 'downloads');
  mkdirSync(project);
  mkdirSync(outside);
  dbFile = path.join(dir, 'studio.sqlite');
  open();
  const at = '2026-12-05T00:00:00.000Z';
  db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run(at);
  db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'game', project, 'k', at, at);
  for (const name of ['光.png', '配色.png', '筆觸.webp']) writeFileSync(path.join(outside, name), png);
  writeFileSync(path.join(outside, 'house.obj'), 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('boards, references and their sources', () => {
  test('three pictures, an address and a 3D file; two directions; one chosen; all still there after reopening', () => {
    const board = art.createBoard('prj_a', '角色');
    let view = art.view(board.id);
    assert.deepEqual(view.directions.map((one) => one.letter), ['A', 'B'], 'a new board has directions A and B');
    const [a, b] = view.directions;
    const pictures = ['光.png', '配色.png', '筆觸.webp'].map((name) => art.addFile(board.id, path.join(outside, name)));
    const link = art.addLink(board.id, 'https://art.example.org/works/1203?from=feed');
    const model = art.addFile(board.id, path.join(outside, 'house.obj'));
    assert.deepEqual([...pictures, link, model].map((one) => one.kind), ['image', 'image', 'image', 'link', 'model']);
    art.update(pictures[0]!.id, { directionId: a!.id });
    art.update(pictures[1]!.id, { directionId: a!.id });
    art.update(pictures[2]!.id, { directionId: b!.id });
    art.update(link.id, { directionId: b!.id });
    art.choose(board.id, a!.id);
    db.close();
    open();
    view = art.view(board.id);
    assert.equal(view.board.chosen, a!.id, 'the choice is kept');
    assert.equal(view.refs.length, 5);
    assert.deepEqual(view.refs.filter((one) => one.directionId === a!.id).map((one) => one.url), ['光.png', '配色.png']);
    assert.deepEqual(view.refs.filter((one) => one.directionId === null).map((one) => one.kind), ['model'], 'the 3D file not grouped yet');
  });

  test('a file is copied into art-reference under its own name (never moved); its source keeps the name, not the path', () => {
    const board = art.createBoard('prj_a', '角色');
    const first = art.addFile(board.id, path.join(outside, '光.png'));
    const second = art.addFile(board.id, path.join(outside, '光.png'));
    assert.deepEqual([first.file, second.file], ['光.png', '光 (2).png'], 'a taken name gets a number');
    assert.ok(existsSync(path.join(outside, '光.png')), 'the original stays where it was');
    assert.ok(existsSync(path.join(project, ART_FOLDER, '光 (2).png')));
    assert.deepEqual([first.origin, first.url, first.site, first.author, first.license, first.usable, first.addedBy], ['computer', '光.png', '', '', 'unknown', false, 'user']);
    assert.ok(!JSON.stringify(first).includes(outside), 'the path on this computer is not kept');
    assert.deepEqual(art.readFile(first.id), { contentType: 'image/png', bytes: png });
    assert.throws(() => art.addFile(board.id, path.join(outside, 'note.txt')), (error: unknown) => (error as { code?: string }).code === 'unsupported_file');
    assert.throws(() => art.addFile(board.id, path.join(outside, 'gone.png')), (error: unknown) => (error as { code?: string }).code === 'unsupported_file' || (error as { code?: string }).code === 'file_not_found');
  });

  test('a pasted address is a link only: nothing fetched, its site from the address; other schemes refused', () => {
    const board = art.createBoard('prj_a', '角色');
    const link = art.addLink(board.id, '  https://portfolio.example.com/item/42  ');
    assert.deepEqual([link.kind, link.file, link.origin, link.url, link.site], ['link', null, 'web', 'https://portfolio.example.com/item/42', 'portfolio.example.com']);
    for (const bad of ['javascript:alert(1)', 'file:///C:/x.png', 'not an address']) assert.throws(() => art.addLink(board.id, bad), (error: unknown) => (error as { code?: string }).code === 'invalid_url');
    assert.throws(() => art.readFile(link.id), (error: unknown) => (error as { code?: string }).code === 'no_file');
  });

  test('"usable" needs a known licence; choosing "not known" takes it off', () => {
    const board = art.createBoard('prj_a', '角色');
    const ref = art.addFile(board.id, path.join(outside, '光.png'));
    assert.throws(() => art.update(ref.id, { usable: true }), (error: unknown) => (error as { code?: string }).code === 'license_unknown');
    assert.equal(art.update(ref.id, { license: 'ccby', usable: true }).usable, true);
    assert.equal(art.update(ref.id, { license: 'unknown' }).usable, false);
    assert.throws(() => art.update(ref.id, { license: 'mit' }), (error: unknown) => (error as { code?: string }).code === 'invalid_license');
  });

  test('moved, copied to another board and written to sources.md, the source, licence and what to take go along', () => {
    const board = art.createBoard('prj_a', '角色');
    const other = art.createBoard('prj_a', '場景');
    const ref = art.addLink(board.id, 'https://art.example.org/works/1203');
    const before = art.update(ref.id, { take: '取它的配色：低彩度加一個亮點', author: 'Mei', license: 'ccby', usable: true });
    const moved = art.update(ref.id, { directionId: art.view(board.id).directions[1]!.id });
    const copied = art.copy(ref.id, other.id);
    const provenance = (one: typeof moved) => [one.origin, one.url, one.site, one.author, one.license, one.usable, one.take, one.addedAt, one.addedBy];
    assert.deepEqual(provenance(moved), provenance(before), 'moving keeps the source');
    assert.deepEqual(provenance(copied), provenance(moved), 'the copy carries the same source');
    assert.notEqual(copied.id, ref.id);
    assert.equal(copied.directionId, null, 'not grouped yet on the other board');
    const sources = readFileSync(path.join(project, ART_FOLDER, SOURCES_FILE), 'utf8');
    for (const part of ['## 角色', '## 場景', 'https://art.example.org/works/1203', 'author / 作者: Mei', 'license / 授權: ccby; usable itself / 可以用', '取它的配色：低彩度加一個亮點']) assert.ok(sources.includes(part), `${part} in sources.md`);
    // The counter-case: a copy that lost its source is not the same.
    assert.notDeepEqual(provenance({ ...copied, url: '', site: '', author: '' }), provenance(moved), 'a copy without its source would fail');
  });

  test('removing asks nothing and is undone; the file stays; a direction with nothing in it cannot be chosen; 改選 clears it', () => {
    const board = art.createBoard('prj_a', '角色');
    const [a, b] = art.view(board.id).directions;
    const ref = art.addFile(board.id, path.join(outside, '光.png'));
    art.update(ref.id, { directionId: a!.id });
    assert.throws(() => art.choose(board.id, b!.id), (error: unknown) => (error as { code?: string }).code === 'direction_empty');
    art.remove(ref.id);
    assert.equal(art.view(board.id).refs.length, 0);
    assert.ok(existsSync(path.join(project, ART_FOLDER, '光.png')), 'the user\'s file is not deleted');
    assert.throws(() => art.choose(board.id, a!.id), (error: unknown) => (error as { code?: string }).code === 'direction_empty', 'only removed references: still empty');
    art.restore(ref.id);
    assert.equal(art.choose(board.id, a!.id).chosen, a!.id);
    assert.equal(art.choose(board.id, null).chosen, null);
    assert.equal(art.addDirection(board.id).letter, 'C');
  });

  test('part 2: a 3D reference saves an angle (a PNG next to it, on its card, carried by a copy); only PNGs, only 3D', () => {
    const board = art.createBoard('prj_a', '場景');
    const other = art.createBoard('prj_a', '道具');
    const house = art.addFile(board.id, path.join(outside, 'house.obj'));
    const light = art.addFile(board.id, path.join(outside, '光.png'));
    assert.equal(house.angleFile, null);
    const saved = art.saveAngle(house.id, png);
    assert.equal(saved.angleFile, 'house angle.png');
    assert.deepEqual(readFileSync(path.join(project, ART_FOLDER, 'house angle.png')), png);
    assert.deepEqual(art.readFile(house.id, 'angle'), { contentType: 'image/png', bytes: png });
    assert.equal(art.saveAngle(house.id, png).angleFile, 'house angle (2).png', 'a new save is a new file; the earlier one stays');
    assert.ok(existsSync(path.join(project, ART_FOLDER, 'house angle.png')));
    assert.equal(art.copy(house.id, other.id).angleFile, 'house angle (2).png', 'the copy shows the same angle');
    assert.throws(() => art.saveAngle(light.id, png), (error: unknown) => (error as { code?: string }).code === 'not_a_model');
    assert.throws(() => art.saveAngle(house.id, Buffer.from('not a png')), (error: unknown) => (error as { code?: string }).code === 'not_a_png');
    assert.throws(() => art.readFile(light.id, 'angle'), (error: unknown) => (error as { code?: string }).code === 'no_file');
    assert.ok(readFileSync(path.join(project, ART_FOLDER, SOURCES_FILE), 'utf8').includes('saved angle / 存下的角度: house angle (2).png'));
  });

  test('part 2: ArtStation and DeviantArt addresses are marked as not agreeing to AI use; kept all the same', () => {
    const board = art.createBoard('prj_a', '角色');
    const marked = ['https://www.artstation.com/artwork/abc', 'https://artstation.com/x', 'https://someone.deviantart.com/art/1', 'https://www.deviantart.com/someone/art/2'].map((url) => art.addLink(board.id, url));
    const plain = ['https://itch.io/game-assets/tag-no-ai', 'https://notartstation.com/x', 'https://artstation.com.example.net/x'].map((url) => art.addLink(board.id, url));
    assert.deepEqual(marked.map((one) => one.noAi), [true, true, true, true]);
    assert.deepEqual(plain.map((one) => one.noAi), [false, false, false], 'itch.io\'s No AI tag is not a reservation; look-alike hosts are not the sites');
    assert.equal(art.view(board.id).refs.length, 7, 'kept all the same');
    assert.equal(art.addFile(board.id, path.join(outside, '光.png')).noAi, false, 'a file from this computer has no site');
    assert.ok(readFileSync(path.join(project, ART_FOLDER, SOURCES_FILE), 'utf8').includes('這個網站預設不同意 AI 使用'));
  });

  test('round 47 item 4: no writing through a link (the folder, sources.md); no reading a file whose real place is outside', () => {
    const board = art.createBoard('prj_a', '角色');
    const ref = art.addFile(board.id, path.join(outside, '光.png'));
    const folder = path.join(project, ART_FOLDER);
    // sources.md made a link (a junction, which needs no rights on Windows): not written through.
    rmSync(path.join(folder, SOURCES_FILE));
    mkdirSync(path.join(outside, 'elsewhere'));
    symlinkSync(path.join(outside, 'elsewhere'), path.join(folder, SOURCES_FILE), 'junction');
    assert.throws(() => art.addLink(board.id, 'https://art.example.org/1'), (error: unknown) => (error as { code?: string }).code === 'invalid_folder');
    rmSync(path.join(folder, SOURCES_FILE), { recursive: false, force: true });
    // A file whose real place is outside the folder (a junction inside it): not read.
    symlinkSync(outside, path.join(folder, 'escape'), 'junction');
    db.prepare('UPDATE art_refs SET file = ? WHERE id = ?').run('escape/光.png', ref.id);
    assert.throws(() => art.readFile(ref.id), (error: unknown) => (error as { code?: string }).code === 'no_file');
    // The whole folder a junction to somewhere outside the project: refused before anything is written.
    rmSync(path.join(folder, 'escape'), { force: true });
    rmSync(folder, { recursive: true, force: true });
    symlinkSync(outside, folder, 'junction');
    assert.throws(() => art.addFile(board.id, path.join(outside, '配色.png')), (error: unknown) => (error as { code?: string }).code === 'invalid_folder');
    assert.ok(!existsSync(path.join(outside, SOURCES_FILE)), 'nothing written outside');
    // A junction to a folder inside the project passes the place check; it is still a link, so nothing goes through it.
    rmSync(folder, { force: true, recursive: false });
    mkdirSync(path.join(project, 'inner'));
    symlinkSync(path.join(project, 'inner'), folder, 'junction');
    assert.throws(() => art.addFile(board.id, path.join(outside, '配色.png')), (error: unknown) => (error as { code?: string }).code === 'invalid_folder');
    assert.ok(!existsSync(path.join(project, 'inner', '配色.png')));
  });

  test('part 3: rename; delete asks nothing, keeps the files and is undone; export HTML and folder carry every source', () => {
    const board = art.createBoard('prj_a', '角色');
    const [a] = art.view(board.id).directions;
    const light = art.addFile(board.id, path.join(outside, '光.png'));
    const link = art.addLink(board.id, 'https://www.artstation.com/artwork/abc');
    art.update(light.id, { take: '取它的光', license: 'own', directionId: a!.id });
    assert.equal(art.renameBoard(board.id, '主角').name, '主角');
    assert.throws(() => art.renameBoard(board.id, ''), (error: unknown) => (error as { code?: string }).code === 'invalid_board_name');
    assert.throws(() => art.exportBoard(board.id, { format: 'html', onlyChosen: true }), (error: unknown) => (error as { code?: string }).code === 'nothing_chosen');
    const html = art.exportBoard(board.id, { format: 'html', onlyChosen: false }).html!;
    for (const part of ['<h1>主角</h1>', 'from this computer (光.png) / 從你的電腦', '取它的光', 'license / 授權</dt><dd>own', 'https://www.artstation.com/artwork/abc', 'not known / 不知道', '這個網站預設不同意 AI 使用', '<img src="data:image/png;base64,']) assert.ok(html.includes(part), `${part} in the HTML`);
    art.choose(board.id, a!.id);
    const only = art.exportBoard(board.id, { format: 'html', onlyChosen: true });
    assert.equal(only.count, 1);
    assert.ok(!only.html!.includes('artstation'), 'only the chosen direction');
    const into = path.join(dir, 'exports');
    mkdirSync(into);
    const made = art.exportBoard(board.id, { format: 'folder', onlyChosen: false, folder: into });
    assert.equal(made.folder, path.join(into, '主角'));
    assert.deepEqual(readFileSync(path.join(into, '主角', '光.png')), png);
    const list = readFileSync(path.join(into, '主角', SOURCES_FILE), 'utf8');
    for (const part of ['# 主角', '- 光.png', 'license / 授權: own', 'what to take / 取它的哪一點: 取它的光', '- https://www.artstation.com/artwork/abc', 'author / 作者: not known / 不知道']) assert.ok(list.includes(part), `${part} in the exported sources.md`);
    assert.equal(art.exportBoard(board.id, { format: 'folder', onlyChosen: false, folder: into }).folder, path.join(into, '主角 (2)'), 'a second export is a new folder');
    assert.throws(() => art.exportBoard(board.id, { format: 'folder', onlyChosen: false, folder: 'relative' }), (error: unknown) => (error as { code?: string }).code === 'invalid_folder');
    art.deleteBoard(board.id);
    assert.deepEqual(art.boards('prj_a'), []);
    assert.ok(existsSync(path.join(project, ART_FOLDER, '光.png')), 'the pictures stay in the folder');
    assert.throws(() => art.view(board.id), (error: unknown) => (error as { code?: string }).code === 'board_not_found');
    assert.equal(art.restoreBoard(board.id).name, '主角');
    assert.equal(art.view(board.id).refs.length, 2, 'back with its references');
    assert.equal(link.noAi, true);
  });

  test('part 3: no hint for another engine: nothing of LUDYN could be done about it', () => {
    const board = art.createBoard('prj_a', '角色');
    art.addFile(board.id, path.join(outside, '光.png'));
    assert.deepEqual(art.ignoreHint('prj_a'), { show: false, engine: 'other' });
  });

  test('part 3: a Godot project gets the .gdignore; declining changes nothing', () => {
    writeFileSync(path.join(project, 'project.godot'), '; Engine configuration file.\n');
    const board = art.createBoard('prj_a', '角色');
    art.addFile(board.id, path.join(outside, '光.png'));
    assert.deepEqual(art.ignoreHint('prj_a'), { show: true, engine: 'godot' });
    assert.deepEqual(art.settleIgnoreHint('prj_a', { action: 'add' }), { gdignore: true });
    assert.equal(readFileSync(path.join(project, ART_FOLDER, '.gdignore'), 'utf8'), '');
    assert.ok(!existsSync(path.join(project, '.gitignore')), 'git left alone');
    db.prepare('DELETE FROM art_ignore_hints').run();
    rmSync(path.join(project, ART_FOLDER, '.gdignore'));
    assert.deepEqual(art.settleIgnoreHint('prj_a', { action: 'decline' }), { gdignore: false });
    assert.ok(!existsSync(path.join(project, ART_FOLDER, '.gdignore')) && !existsSync(path.join(project, '.gitignore')), 'declined: no file changed');
    assert.equal(art.ignoreHint('prj_a').show, false);
  });

  test('board names: 1 to 40 characters on one line; an unknown project is not found', () => {
    assert.throws(() => art.createBoard('prj_a', '  '), (error: unknown) => (error as { code?: string }).code === 'invalid_board_name');
    assert.throws(() => art.createBoard('prj_a', '名'.repeat(41)), (error: unknown) => (error as { code?: string }).code === 'invalid_board_name');
    assert.equal(art.createBoard('prj_a', '名'.repeat(40)).name.length, 40);
    assert.throws(() => art.createBoard('prj_nope', '角色'), (error: unknown) => (error as { code?: string }).code === 'project_not_found');
    assert.deepEqual(art.boards('prj_a').map((one) => one.position), [0]);
  });
});

describe('second version: pinning from the play window', () => {
  test('a pinned picture: the file in art-reference, the source as the pane left it, kept after reopening; the page said no AI', () => {
    const board = art.createBoard('prj_a', '角色');
    const [a] = art.view(board.id).directions;
    const ref = art.pin(board.id, { picture: png, fileName: 'forest-keeper.webp', url: 'https://artshelf.example/art/forest-keeper', site: 'ArtShelf', author: 'Mira Lane', license: 'ccby', take: '取它的光', directionId: a!.id, noAiPage: true });
    assert.equal(ref.kind, 'image');
    assert.equal(ref.file, 'forest-keeper.png', 'named by what it really is (its first bytes), not by its address');
    assert.ok(existsSync(path.join(project, ART_FOLDER, 'forest-keeper.png')));
    assert.deepEqual([ref.origin, ref.url, ref.site, ref.author, ref.license, ref.take, ref.directionId, ref.noAi], ['web', 'https://artshelf.example/art/forest-keeper', 'ArtShelf', 'Mira Lane', 'ccby', '取它的光', a!.id, true]);
    db.close();
    open();
    const again = art.view(board.id).refs[0]!;
    assert.deepEqual([again.url, again.author, again.license, again.noAi], ['https://artshelf.example/art/forest-keeper', 'Mira Lane', 'ccby', true]);
    assert.ok(readFileSync(path.join(project, ART_FOLDER, SOURCES_FILE), 'utf8').includes('https://artshelf.example/art/forest-keeper'));
  });

  test('a page without the mark on an ordinary site is not marked; the site default still is; what is not a picture is refused', () => {
    const board = art.createBoard('prj_a', '角色');
    assert.equal(art.pin(board.id, { picture: png, fileName: 'a.png', url: 'https://artshelf.example/a' }).noAi, false);
    const site = art.pin(board.id, { picture: png, fileName: 'b.png', url: 'https://www.artstation.com/artwork/x' });
    assert.equal(site.noAi, true, 'ArtStation by default');
    assert.equal(site.site, 'www.artstation.com', 'no site name given: the host');
    assert.equal(site.license, 'unknown', 'nothing said: not known');
    assert.throws(() => art.pin(board.id, { picture: Buffer.from('<html>'), fileName: 'c.png', url: 'https://artshelf.example/c' }), (error: unknown) => (error as { code?: string }).code === 'not_a_picture');
    assert.throws(() => art.pin(board.id, { picture: png, fileName: 'd.png', url: 'file:///C:/x.png' }), (error: unknown) => (error as { code?: string }).code === 'invalid_url');
  });
});

describe('second version: members suggest, the user takes or not', () => {
  let shots: Map<string, { projectId: string; memberId: string | null; file: string; url: string; sha256: string }>;
  let told: string[];
  let withMembers: ArtReferences;
  beforeEach(() => {
    shots = new Map();
    told = [];
    const shotFile = path.join(dir, 'shot.png');
    writeFileSync(shotFile, png);
    shots.set('shot_a', { projectId: 'prj_a', memberId: 'mbr_he', file: shotFile, url: 'https://artshelf.example/art/forest-keeper', sha256: '' });
    shots.set('shot_other', { projectId: 'prj_a', memberId: 'mbr_someone', file: shotFile, url: 'https://artshelf.example/art/x', sha256: '' });
    shots.set('shot_noai', { projectId: 'prj_a', memberId: 'mbr_he', file: shotFile, url: 'https://www.artstation.com/artwork/y', sha256: '' });
    // Its own shot, but taken in another project (a member moved, or an ID copied from elsewhere).
    shots.set('shot_elsewhere', { projectId: 'prj_other', memberId: 'mbr_he', file: shotFile, url: 'https://artshelf.example/art/z', sha256: '' });
    withMembers = new ArtReferences(db, {
      projectFolder: (id) => (id === 'prj_a' ? project : id === 'prj_other' ? path.join(dir, 'other-game') : undefined),
      member: (id) => (id === 'mbr_he' ? { name: '小禾', projectId: 'prj_a' } : undefined),
      shot: (id) => shots.get(id),
      questOf: () => ({ id: 'qst_1', title: '主角的造型' }),
      readSitesNow: () => ['artshelf.example'],
      onSuggestions: (boardId) => told.push(boardId),
    });
  });

  test('the pair: a suggestion not taken is never on the board; taken, it is, in 還沒分組, with its source', () => {
    const board = withMembers.createBoard('prj_a', '角色');
    const kept = withMembers.suggest('mbr_he', { board: '角色', shotId: 'shot_a', why: '光的方向和我們要的一樣', site: 'ArtShelf', author: 'Mira Lane', license: 'ccby' });
    const dropped = withMembers.suggest('mbr_he', { shotId: 'shot_a', why: '配色可以參考' });
    assert.deepEqual([kept.memberName, kept.questTitle, kept.url, kept.site, kept.readSites, kept.state], ['小禾', '主角的造型', 'https://artshelf.example/art/forest-keeper', 'ArtShelf', ['artshelf.example'], 'waiting']);
    assert.equal(dropped.site, 'artshelf.example', 'no site name given: the host');
    assert.equal(withMembers.view(board.id).refs.length, 0, 'suggested is not on the board');
    assert.equal(withMembers.suggestions(board.id).length, 2);
    // Not taken: never on the board.
    assert.equal(withMembers.refuseSuggestion(dropped.id).state, 'refused');
    assert.equal(withMembers.view(board.id).refs.length, 0, 'not taken: still not on the board');
    // Taken: on the board, in 還沒分組, with the page as its source and the member as who suggested it.
    const ref = withMembers.takeSuggestion(kept.id);
    const refs = withMembers.view(board.id).refs;
    assert.deepEqual(refs.map((one) => one.id), [ref.id], 'taken: on the board, and only that one');
    assert.deepEqual([ref.origin, ref.url, ref.site, ref.author, ref.license, ref.directionId, ref.addedBy], ['web', 'https://artshelf.example/art/forest-keeper', 'ArtShelf', 'Mira Lane', 'ccby', null, 'member:mbr_he']);
    assert.ok(existsSync(path.join(project, ART_FOLDER, ref.file!)), 'its picture in art-reference');
    assert.deepEqual(withMembers.suggestions(board.id), [], 'nothing waits any more');
    assert.throws(() => withMembers.takeSuggestion(kept.id), (error: unknown) => (error as { code?: string }).code === 'suggestion_decided');
    assert.throws(() => withMembers.takeSuggestion(dropped.id), (error: unknown) => (error as { code?: string }).code === 'suggestion_decided', 'not taken stays not taken');
    assert.ok(told.length >= 4, 'the window is told each time');
  });

  test('only its own screenshot of a page; not from a site that does not agree to AI use; a why; a board of its project', () => {
    withMembers.createBoard('prj_a', '角色');
    withMembers.createBoard('prj_a', '場景');
    const code = (work: () => unknown) => {
      try {
        work();
      } catch (error) {
        return (error as { code?: string }).code;
      }
      return 'none';
    };
    assert.equal(code(() => withMembers.suggest('mbr_he', { board: '角色', shotId: 'shot_other', why: 'x' })), 'not_your_shot');
    assert.equal(code(() => withMembers.suggest('mbr_he', { board: '角色', shotId: 'shot_nope', why: 'x' })), 'not_your_shot');
    assert.equal(code(() => withMembers.suggest('mbr_he', { board: '角色', shotId: 'shot_noai', why: 'x' })), 'no_ai_site');
    assert.equal(code(() => withMembers.suggest('mbr_he', { board: '角色', shotId: 'shot_elsewhere', why: 'x' })), 'not_your_shot', 'its own, but from another project');
    assert.equal(code(() => withMembers.suggest('mbr_he', { board: '角色', shotId: 'shot_a', why: '  ' })), 'invalid_why');
    assert.equal(code(() => withMembers.suggest('mbr_he', { board: '角色', shotId: 'shot_a', why: '光'.repeat(SUGGESTION_WHY_MAX + 1) })), 'invalid_why', 'over the limit');
    assert.equal(code(() => withMembers.suggest('mbr_he', { board: '角色', shotId: 'shot_a', why: '光'.repeat(SUGGESTION_WHY_MAX) })), 'none', 'at the limit');
    assert.equal(code(() => withMembers.suggest('mbr_he', { shotId: 'shot_a', why: 'x' })), 'board_not_found', 'two boards: it must say which');
    const otherFolder = path.join(dir, 'other-game');
    mkdirSync(otherFolder);
    db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_other', 'other', otherFolder, 'k2', 'x', 'x');
    const elsewhere = withMembers.createBoard('prj_other', '別的專案');
    assert.equal(code(() => withMembers.suggest('mbr_he', { board: elsewhere.id, shotId: 'shot_a', why: 'x' })), 'board_not_found', "another project's board");
    assert.equal(withMembers.suggestions(elsewhere.id).length, 0, 'nothing went there');
    assert.equal(code(() => withMembers.suggest('mbr_nope', { board: '角色', shotId: 'shot_a', why: 'x' })), 'member_not_found');
  });
});

describe('second version, batch 3: a Sketchfab work in its own embed viewer', () => {
  const UID = '0123456789abcdef0123456789abcdef';

  test('which addresses are a Sketchfab work, and its ID', () => {
    assert.equal(sketchfabUid(`https://sketchfab.com/3d-models/stone-guard-${UID}`), UID);
    assert.equal(sketchfabUid(`https://www.sketchfab.com/models/${UID}`), UID);
    assert.equal(sketchfabUid('https://sketchfab.com/3d-models/old-tower-7w7pAfrCfjovwykkEeRFLGw5SXS'), '7w7pAfrCfjovwykkEeRFLGw5SXS');
    for (const not of [`http://sketchfab.com/models/${UID}`, `https://sketchfab.com:8443/models/${UID}`, `https://evil.example/models/${UID}`, `https://sketchfab.com.evil.example/models/${UID}`, `https://evilsketchfab.com/models/${UID}`, `https://static.sketchfab.com/models/${UID}`, `https://sketchfab.com/models/${UID}/embed`, 'https://sketchfab.com/3d-models/short-abc123', 'https://sketchfab.com/search?q=guard', 'https://sketchfab.com/', 'not an address']) {
      assert.equal(sketchfabUid(not), null, not);
    }
  });

  test('a pasted work page is a link shown with the viewer; nothing known about it until the user says; other links unchanged', () => {
    const board = art.createBoard('prj_a', '角色');
    const work = art.addLink(board.id, `https://sketchfab.com/3d-models/stone-guard-${UID}`);
    assert.deepEqual([work.kind, work.file, work.embedUid, work.site, work.author, work.license, work.angleFile], ['link', null, UID, 'sketchfab.com', '', 'unknown', null]);
    const plain = art.addLink(board.id, 'https://art.example.org/works/1');
    assert.equal(plain.embedUid, null);
    const folderNow = path.join(project, ART_FOLDER);
    assert.deepEqual(existsSync(folderNow) ? readdirSync(folderNow) : [], existsSync(folderNow) ? [SOURCES_FILE] : [], 'nothing downloaded: at most the sources list');
    db.close();
    open();
    assert.equal(art.view(board.id).refs.find((one) => one.id === work.id)!.embedUid, UID, 'kept after reopening');
    const copied = art.copy(work.id, art.createBoard('prj_a', '場景').id);
    assert.equal(copied.embedUid, UID, 'a copy on another board is the same embed');
  });

  test('存這個角度: a PNG named after the work, next to the board pictures, its source the work; a plain link has no angle', () => {
    const board = art.createBoard('prj_a', '角色');
    const work = art.addLink(board.id, `https://sketchfab.com/3d-models/stone-guard-${UID}`);
    const saved = art.saveAngle(work.id, png);
    assert.equal(saved.angleFile, 'stone-guard angle.png');
    assert.deepEqual(readFileSync(path.join(project, ART_FOLDER, 'stone-guard angle.png')), png);
    assert.equal(art.saveAngle(work.id, png).angleFile, 'stone-guard angle (2).png', 'a new save is a new file');
    const bare = art.addLink(board.id, `https://sketchfab.com/models/${UID}`);
    assert.equal(art.saveAngle(bare.id, png).angleFile, `sketchfab ${UID} angle.png`, 'no name in the address: sketchfab and the ID');
    const plain = art.addLink(board.id, 'https://art.example.org/works/1');
    assert.throws(() => art.saveAngle(plain.id, png), (error: unknown) => (error as { code?: string }).code === 'not_a_model');
    assert.throws(() => art.saveAngle(work.id, Buffer.from('not a png')), (error: unknown) => (error as { code?: string }).code === 'not_a_png');
    const sources = readFileSync(path.join(project, ART_FOLDER, SOURCES_FILE), 'utf8');
    assert.ok(sources.includes(`- https://sketchfab.com/3d-models/stone-guard-${UID}`) && sources.includes('saved angle / 存下的角度: stone-guard angle (2).png'), sources);
    // Exported: the address as the item, the angle as its saved angle; the HTML shows the angle.
    const into = path.join(dir, 'exports');
    mkdirSync(into);
    art.exportBoard(board.id, { format: 'folder', onlyChosen: false, folder: into });
    const list = readFileSync(path.join(into, '角色', SOURCES_FILE), 'utf8');
    assert.ok(list.includes(`- https://sketchfab.com/3d-models/stone-guard-${UID}\n`), list);
    assert.ok(list.includes('  - saved angle / 存下的角度: stone-guard angle (2).png'), list);
    assert.ok(existsSync(path.join(into, '角色', 'stone-guard angle (2).png')));
    assert.ok(art.exportBoard(board.id, { format: 'html', onlyChosen: false }).html!.includes('<img src="data:image/png;base64,'));
  });
});
