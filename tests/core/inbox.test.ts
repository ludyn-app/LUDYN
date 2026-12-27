import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, openSync, closeSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { FILE_BYTES_LIMIT, FILES_LIMIT, Inbox, type InboxView } from '../../src/core/service/inbox.ts';
import { canRun, INBOX_FOLDER, letInboxIntoGit, partName, shownName } from '../../src/core/service/inbox-files.ts';
import { pngBytes } from '../fixtures/picture.mjs';

// Taking in what the user made by hand: a real folder and real files, with the clock moved by hand instead of waiting
// the seconds out.

/** A GLB of the given length with nothing in it but a right header. */
const glb = (length = 64, fill = 1): Buffer => {
  const bytes = Buffer.alloc(length, fill);
  bytes.write('glTF', 0, 'latin1');
  bytes.writeUInt32LE(2, 4);
  bytes.writeUInt32LE(length, 8);
  return bytes;
};
const emptyZip = () => Buffer.concat([Buffer.from([0x50, 0x4b, 5, 6]), Buffer.alloc(18)]);

describe('inbox', () => {
  let dir: string;
  let project: string;
  let inbox: Inbox;
  let now: number;
  let changed: string[];
  const start = () => new Inbox({ home: path.join(dir, 'home'), folderOfProject: (id) => (id === 'prj' ? project : undefined), changed: (id) => void changed.push(id), now: () => now, lookEveryMs: null });
  /** Looks every 2 s for this long, as the timer would. */
  const pass = async (seconds: number) => {
    for (let t = 0; t < seconds; t += 2) {
      await inbox.look();
      now += 2000;
    }
    await inbox.look();
  };
  const put = (order: InboxView, name: string, bytes: Buffer | string) => {
    const file = path.join(order.folder, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, bytes);
    return file;
  };
  const names = (view: InboxView) => view.files.map((file) => file.name).sort();
  const picks = (view: InboxView) => view.files.filter((file) => !file.proof).map(({ id, sha256 }) => ({ id, sha256 }));
  const open = (title = 'lowpoly hero', id = 'ord_1') => inbox.open({ id, projectId: 'prj', title });

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-inbox-'));
    project = path.join(dir, 'game');
    mkdirSync(project);
    now = Date.parse('2026-12-19T08:00:00Z');
    changed = [];
    inbox = start();
  });
  afterEach(async () => {
    await inbox.dispose();
    rmSync(dir, { recursive: true, force: true });
  });

  test('a GLB and a picture go to review by themselves after the quiet, and then into the project; the originals stay', async () => {
    const order = open();
    assert.equal(order.folder, path.join(project, INBOX_FOLDER, '0001-lowpoly-hero', '交件'));
    put(order, 'hero.glb', glb());
    put(order, 'hero.png', pngBytes(64, 64));
    await pass(4);
    assert.deepEqual([inbox.view('ord_1').files.length, inbox.view('ord_1').waiting.map((one) => one.why)], [0, ['writing', 'writing']]);
    await pass(4);
    assert.deepEqual([names(inbox.view('ord_1')), inbox.view('ord_1').phase], [['hero.glb', 'hero.png'], 'collecting']);
    await pass(16);
    const view = inbox.view('ord_1');
    assert.equal(view.phase, 'review');
    assert.ok(view.files.every((file) => file.checked && !file.renamed && file.version === 1));
    const placed = await inbox.place('ord_1', { files: picks(view), folder: 'assets/models' });
    assert.deepEqual(placed.map((file) => file.path).sort(), ['assets/models/hero.glb', 'assets/models/hero.png']);
    assert.deepEqual(readFileSync(path.join(project, 'assets/models/hero.glb')), glb());
    assert.ok(existsSync(path.join(order.folder, 'hero.glb')), 'the original is left');
    assert.deepEqual(readdirSync(path.dirname(order.folder)), ['交件'], 'nothing of the move is left');
    // Exported again after it was accepted: a reminder, and the project's file stays.
    assert.deepEqual(inbox.changedSince('ord_1'), []);
    put(order, 'hero.glb', glb(80));
    assert.deepEqual(inbox.changedSince('ord_1'), ['hero.glb']);
    await pass(30);
    assert.equal(readFileSync(path.join(project, 'assets/models/hero.glb')).length, 64);
  });

  test('a file written slowly is not taken before it is done, and half a GLB never is', async () => {
    const order = open();
    const whole = glb(400);
    const slow = put(order, 'slow.glb', whole.subarray(0, 100));
    for (let part = 1; part < 4; part++) {
      await pass(4);
      assert.equal(inbox.view('ord_1').files.length, 0);
      appendFileSync(slow, whole.subarray(part * 100, (part + 1) * 100));
    }
    const half = put(order, 'half.glb', whole.subarray(0, 200));
    put(order, 'half.png', pngBytes(64, 64).subarray(0, 60));
    put(order, 'half.zip', Buffer.concat([Buffer.from('PK\u0003\u0004'), Buffer.alloc(40)]));
    put(order, 'whole.zip', emptyZip());
    put(order, 'empty.fbx', '');
    await pass(40);
    const view = inbox.view('ord_1');
    assert.deepEqual(names(view), ['slow.glb', 'whole.zip']);
    assert.deepEqual(view.waiting, [{ shown: 'empty.fbx', why: 'empty' }, { shown: 'half.glb', why: 'incomplete' }, { shown: 'half.png', why: 'incomplete' }, { shown: 'half.zip', why: 'incomplete' }]);
    assert.equal(view.phase, 'collecting', 'an unfinished file holds the batch back');
    // The user can go on with what is whole.
    assert.equal(inbox.thatIsAll('ord_1').phase, 'needs_picture');
    // And when the half one is finished, it comes as a late one.
    appendFileSync(half, whole.subarray(200));
    await pass(8);
    assert.deepEqual(inbox.view('ord_1').late.map((file) => file.name), ['half.glb']);
    assert.deepEqual(names(inbox.thatIsAll('ord_1')), ['half.glb', 'slow.glb', 'whole.zip']);
  });

  test('no picture: it waits for one; what is pasted is a proof and does not go into the project', async () => {
    const order = open();
    put(order, 'hero.fbx', 'mesh');
    await pass(24);
    assert.equal(inbox.view('ord_1').phase, 'needs_picture');
    assert.equal(inbox.view('ord_1').files[0]!.checked, false);
    assert.throws(() => inbox.addPicture('ord_1', Buffer.from('not a picture')), { code: 'not_picture' });
    assert.throws(() => inbox.addPicture('ord_1', pngBytes(10, 10)), { code: 'not_picture' });
    const view = inbox.addPicture('ord_1', pngBytes(64, 64));
    assert.equal(view.phase, 'review');
    assert.equal(inbox.pictureFiles('ord_1').length, 1);
    const proof = view.files.find((file) => file.proof)!;
    assert.deepEqual(inbox.pictureBytes('ord_1', proof.id), pngBytes(64, 64));
    await assert.rejects(inbox.place('ord_1', { files: [{ id: proof.id, sha256: proof.sha256 }], folder: 'assets' }), { code: 'asset_file_not_found' });
    await inbox.place('ord_1', { files: picks(view), folder: 'assets' });
    assert.deepEqual(readdirSync(path.join(project, 'assets')), ['hero.fbx']);
  });

  test('exported again before it is accepted: version 2, the one looked at before cannot be accepted by mistake', async () => {
    const order = open();
    put(order, 'hero.glb', glb(64, 1));
    put(order, 'hero.png', pngBytes(64, 64));
    await pass(24);
    const looked = inbox.view('ord_1');
    put(order, 'hero.glb', glb(64, 2));
    utimesSync(path.join(order.folder, 'hero.glb'), new Date(now + 1000), new Date(now + 1000));
    await pass(8);
    const view = inbox.view('ord_1');
    assert.equal(view.files.find((file) => file.name === 'hero.glb')!.version, 2);
    await assert.rejects(inbox.place('ord_1', { files: picks(looked), folder: 'assets' }), { code: 'asset_file_changed' });
    assert.equal(existsSync(path.join(project, 'assets', 'hero.png')), false, 'all or none');
    await inbox.place('ord_1', { files: picks(view), folder: 'assets' });
    assert.deepEqual(readFileSync(path.join(project, 'assets', 'hero.glb')), glb(64, 2));
  });

  test('not ready yet: waits until the folder changes; a wrong file taken out of the folder is gone from the order', async () => {
    const order = open();
    put(order, 'wrong.png', pngBytes(64, 64));
    await pass(24);
    assert.equal(inbox.view('ord_1').phase, 'review');
    inbox.notYet('ord_1');
    await pass(40);
    assert.equal(inbox.view('ord_1').phase, 'collecting');
    rmSync(path.join(order.folder, 'wrong.png'));
    put(order, 'right.png', pngBytes(64, 64));
    await pass(24);
    assert.deepEqual([inbox.view('ord_1').phase, names(inbox.view('ord_1'))], ['review', ['right.png']]);
  });

  test('passing files are never taken, but the batch waits while one grows', async () => {
    const order = open();
    put(order, 'hero.png', pngBytes(64, 64));
    for (let n = 1; n < 20; n++) {
      put(order, 'big.zip.crdownload', Buffer.alloc(n));
      await pass(2);
    }
    assert.equal(inbox.view('ord_1').phase, 'collecting');
    renameSync(path.join(order.folder, 'big.zip.crdownload'), path.join(order.folder, 'big.zip'));
    writeFileSync(path.join(order.folder, 'big.zip'), emptyZip());
    put(order, '~$hero.blend', 'lock');
    await pass(24);
    assert.deepEqual(names(inbox.view('ord_1')), ['big.zip', 'hero.png']);
    assert.equal(inbox.view('ord_1').phase, 'review');
  });

  test('links are not followed, programs are marked, odd names are shown as they are and made plain', async () => {
    const order = open();
    const outside = path.join(dir, 'outside');
    mkdirSync(outside);
    writeFileSync(path.join(outside, 'secret.txt'), 'secret');
    symlinkSync(outside, path.join(order.folder, 'shortcut'), 'junction');
    put(order, 'hero\u202Egnp.exe', 'MZ');
    put(order, 'textures/wood.png', pngBytes(64, 64));
    put(order, 'a\u200Bb.obj', 'v 0 0 0');
    put(order, 'a_b.obj', 'v 0 0 0');
    await pass(24);
    const view = inbox.view('ord_1');
    assert.deepEqual(view.waiting, [{ shown: 'shortcut', why: 'link' }]);
    assert.equal(view.phase, 'review', 'a link does not hold the batch back');
    const program = view.files.find((file) => file.runs)!;
    assert.deepEqual([program.shown, program.name, program.renamed], ['hero‹U+202E›gnp.exe', 'hero_gnp.exe', true]);
    assert.deepEqual(names(view), ['a_b-2.obj', 'a_b.obj', 'hero_gnp.exe', 'textures/wood.png'].sort());
    const copies = readdirSync(path.join(dir, 'home', 'asset-inbox', 'ord_1'));
    assert.ok(copies.every((name) => name === 'order.json' || /^f\d+$/.test(name)), copies.join());
  });

  test('a same name in the project is asked about; a folder by that name is never replaced', async () => {
    mkdirSync(path.join(project, 'assets'));
    writeFileSync(path.join(project, 'assets', 'b.png'), 'old');
    const order = open();
    put(order, 'a.png', pngBytes(64, 64));
    put(order, 'b.png', pngBytes(65, 65));
    await pass(24);
    const view = inbox.view('ord_1');
    await assert.rejects(inbox.place('ord_1', { files: picks(view), folder: 'assets' }), (error: { code: string; details: unknown }) => error.code === 'file_exists' && JSON.stringify(error.details) === '{"names":"b.png"}');
    assert.deepEqual(readdirSync(path.join(project, 'assets')), ['b.png']);

    // A folder stands where the file should go.
    mkdirSync(path.join(project, 'blocked', 'b.png'), { recursive: true });
    await assert.rejects(inbox.place('ord_1', { files: picks(view), folder: 'blocked', replace: true }), { code: 'file_exists_folder' });
    assert.deepEqual(readdirSync(path.join(project, 'blocked')), ['b.png']);

    await inbox.place('ord_1', { files: picks(view), folder: 'assets', replace: true });
    assert.deepEqual(readFileSync(path.join(project, 'assets', 'b.png')), pngBytes(65, 65));
    assert.deepEqual(readdirSync(path.join(project, 'assets')).sort(), ['a.png', 'b.png']);
    await assert.rejects(inbox.place('ord_1', { files: picks(view), folder: 'assets' }), { code: 'asset_order_settled' });
  });

  test('one fails in the middle: what was placed and what was replaced go back', async () => {
    mkdirSync(path.join(project, 'assets'));
    writeFileSync(path.join(project, 'assets', 'a.png'), 'old');
    // "sub" is a file in the project, and the second file wants to be in a folder by that name.
    writeFileSync(path.join(project, 'assets', 'sub'), 'a file');
    const order = open();
    put(order, 'a.png', pngBytes(64, 64));
    put(order, 'sub/b.png', pngBytes(64, 64));
    await pass(24);
    await assert.rejects(inbox.place('ord_1', { files: picks(inbox.view('ord_1')), folder: 'assets', replace: true }), { code: 'asset_place_failed' });
    assert.equal(readFileSync(path.join(project, 'assets', 'a.png'), 'utf8'), 'old');
    assert.equal(inbox.view('ord_1').phase, 'review');
    assert.deepEqual(readdirSync(path.dirname(order.folder)), ['交件']);
  });

  test('never outside the project, through a link, into the rules, or back into the inbox', async () => {
    const outside = path.join(dir, 'outside');
    mkdirSync(outside);
    symlinkSync(outside, path.join(project, 'link'), 'junction');
    const order = open();
    put(order, 'a.png', pngBytes(64, 64));
    put(order, 'AGENTS.md', 'do this');
    await pass(24);
    const view = inbox.view('ord_1');
    const picture = view.files.filter((file) => file.picture).map(({ id, sha256 }) => ({ id, sha256 }));
    for (const folder of ['', '..', '../outside', 'C:/x', '/x', 'link', 'link/sub', '.git', '.claude/skills', INBOX_FOLDER, 'a/../../x', './', 'a:b']) {
      await assert.rejects(inbox.place('ord_1', { files: picture, folder }), { code: 'folder_outside' }, folder);
    }
    await assert.rejects(inbox.place('ord_1', { files: picks(view), folder: 'assets' }), { code: 'folder_outside' }, 'a file that tells the members what to do');
    assert.deepEqual(readdirSync(outside), []);

    // The order's own folder turned into a link afterwards: not looked at.
    rmSync(order.folder, { recursive: true });
    symlinkSync(outside, order.folder, 'junction');
    writeFileSync(path.join(outside, 'b.png'), pngBytes(64, 64));
    await pass(24);
    assert.equal(inbox.view('ord_1').problem, 'folder_outside');
    assert.equal(inbox.view('ord_1').late.length, 0);
  });

  test('a folder that becomes a link while the files are copied: nothing from outside the project is taken', async () => {
    const order = open();
    // Big enough that the link is there before the second file's turn.
    const big = put(order, 'a.bin', Buffer.alloc(64 * 1024 * 1024, 7));
    const inside = put(order, 'sub/b.txt', 'mine!!');
    const outside = path.join(dir, 'outside');
    mkdirSync(outside);
    writeFileSync(path.join(outside, 'b.txt'), 'secret');
    const when = new Date(now - 60_000);
    for (const file of [big, inside, path.join(outside, 'b.txt')]) utimesSync(file, when, when);
    await pass(4);
    const copies = path.join(dir, 'home', 'asset-inbox', 'ord_1');
    now += 2000;
    let over = false;
    const looking = inbox.look().finally(() => (over = true));
    while (!over && !readdirSync(copies).some((name) => /^f\d+$/.test(name))) await new Promise((resolve) => setImmediate(resolve));
    assert.ok(!over && !existsSync(path.join(copies, 'f2')), 'the second file has not had its turn');
    renameSync(path.join(order.folder, 'sub'), path.join(dir, 'moved'));
    symlinkSync(outside, path.join(order.folder, 'sub'), 'junction');
    await looking;
    assert.deepEqual(names(inbox.view('ord_1')), ['a.bin']);
    for (const name of readdirSync(copies)) assert.ok(!readFileSync(path.join(copies, name)).subarray(0, 64).includes('secret'), name);
    now += 2000;
    await inbox.look();
    assert.deepEqual(inbox.view('ord_1').waiting, [{ shown: 'sub', why: 'link' }]);
  });

  test('LUDYN closed and opened again: what came meanwhile is found, what was in review still is', async () => {
    const first = open();
    const second = open('second', 'ord_2');
    assert.ok(second.folder.includes('0002-second'));
    put(first, 'a.png', pngBytes(64, 64));
    await pass(24);
    await inbox.dispose();
    put(second, 'b.png', pngBytes(64, 64));
    inbox = start();
    assert.equal(inbox.view('ord_1').phase, 'review');
    await pass(24);
    assert.deepEqual([inbox.view('ord_2').phase, names(inbox.view('ord_2'))], ['review', ['b.png']]);
    assert.equal(inbox.view('ord_1').files[0]!.version, 1, 'not taken twice');
    assert.deepEqual(inbox.list('prj').map((one) => one.id), ['ord_1', 'ord_2']);
  });

  test('too many files, or too big a one: it stops and asks', async () => {
    const order = open();
    for (let n = 0; n <= FILES_LIMIT; n++) put(order, `f${n}.txt`, 'x');
    await pass(24);
    assert.deepEqual([inbox.view('ord_1').tooMany, inbox.view('ord_1').files.length], [true, 0]);
    inbox.allow('ord_1');
    await pass(24);
    assert.deepEqual([inbox.view('ord_1').tooMany, inbox.view('ord_1').files.length], [false, FILES_LIMIT + 1]);

    const big = open('big', 'ord_2');
    // Only its length: the file holds no data, and is not copied.
    execFileSync('fsutil', ['file', 'createnew', path.join(big.folder, 'big.bin'), '1']);
    execFileSync('fsutil', ['sparse', 'setflag', path.join(big.folder, 'big.bin')]);
    const handle = openSync(path.join(big.folder, 'big.bin'), 'r+');
    closeSync(handle);
    truncateSync(path.join(big.folder, 'big.bin'), FILE_BYTES_LIMIT + 1);
    await pass(24);
    assert.deepEqual(inbox.view('ord_2').waiting, [{ shown: 'big.bin', why: 'too_big' }]);
  });

  test('a file put beside the folders is given to an order by the user', async () => {
    const order = open();
    writeFileSync(path.join(project, INBOX_FOLDER, 'where.png'), pngBytes(64, 64));
    assert.deepEqual(inbox.strays('prj').map((stray) => stray.shown), ['where.png']);
    assert.throws(() => inbox.give('prj', '../x', 'ord_1'), { code: 'asset_file_not_found' });
    inbox.give('prj', 'where.png', 'ord_1');
    assert.deepEqual(inbox.strays('prj'), []);
    await pass(24);
    assert.deepEqual(names(inbox.view('ord_1')), ['where.png']);
    assert.ok(existsSync(path.join(order.folder, 'where.png')));
  });

  test('closing an order clears the copies, and the folder only when nothing was put there; references are beside it', async () => {
    const reference = path.join(dir, 'ref.png');
    writeFileSync(reference, pngBytes(64, 64));
    const order = inbox.open({ id: 'ord_1', projectId: 'prj', title: '低模 主角', language: 'en', references: [{ name: 'ref.png', file: reference }, { name: 'ref.png', file: reference }] });
    assert.ok(order.folder.endsWith(path.join('0001-低模-主角', 'finished')));
    assert.deepEqual(readdirSync(path.join(path.dirname(order.folder), 'reference')).sort(), ['2-ref.png', 'ref.png']);
    await pass(24);
    assert.equal(inbox.view('ord_1').files.length, 0, 'references are not finished files');
    await inbox.close('ord_1');
    assert.equal(existsSync(path.dirname(order.folder)), false);
    const second = open('x', 'ord_2');
    put(second, 'a.png', pngBytes(64, 64));
    await pass(24);
    await inbox.close('ord_2');
    assert.ok(existsSync(path.join(second.folder, 'a.png')));
    assert.deepEqual(readdirSync(path.join(dir, 'home', 'asset-inbox')), []);
    assert.throws(() => inbox.view('ord_2'), { code: 'asset_order_not_found' });
  });

  test('the line an earlier LUDYN kept the folder out of git with goes, and no other', () => {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    const exclude = path.join(dir, '.git', 'info', 'exclude');
    writeFileSync(exclude, '# mine\n*.log\n# LUDYN: files waiting to be accepted (remove the asset maker in LUDYN to take this out)\n/game/ludyn-inbox/\n');
    letInboxIntoGit(project);
    assert.equal(readFileSync(exclude, 'utf8'), '# mine\n*.log\n');
  });

  test('the inbox may be outside the project: the project gets the accepted files and nothing else', async () => {
    const away = path.join(dir, 'away');
    mkdirSync(away);
    const apart = new Inbox({ home: path.join(dir, 'home-2'), folderOfProject: () => project, inboxBase: () => away, changed: () => {} });
    const order = apart.open({ id: 'ord_9', projectId: 'prj_a', title: '守衛' });
    assert.ok(order.folder.startsWith(away));
    assert.deepEqual(readdirSync(project), []);
    await apart.dispose();
  });

  test('names', () => {
    assert.equal(shownName('a\u0007b\u2066c\u{e0041}.png'), 'a‹U+0007›b‹U+2066›c‹U+E0041›.png');
    assert.equal(shownName('低模角色 (2).glb'), '低模角色 (2).glb');
    for (const [given, name] of [['CON.png', 'file'], ['..', 'file'], ['.mcp.json', 'mcp.json'], ['a:b.png', 'a_b.png'], ['x. ', 'x'], ['低模.glb', '低模.glb']] as const) assert.equal(partName(given, 'file'), name);
    assert.equal(partName(`${'x'.repeat(300)}.glb`, 'f').length, 120);
    assert.ok(partName(`${'x'.repeat(300)}.glb`, 'f').endsWith('.glb'));
    assert.deepEqual(['a.EXE', 'a.cs', 'a.png.lnk', 'a.glb', 'a.blend'].map(canRun), [true, true, true, false, false]);
  });
});
