import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { folderProblem } from '../../src/core/outside/folder.ts';
import { LIMITS, listProjectFiles, ReadConsent, readProjectFile } from '../../src/core/outside/reading.ts';

// What keeps the member outside every project out of the projects' files on LUDYN's own side. What the real CLI does
// with the settings LUDYN gives it is checked by hand.

describe('reading a project for the member outside every project', () => {
  let work: string;
  let root: string;
  let elsewhere: string;
  const code = (run: () => unknown): string => {
    try {
      run();
      return 'read';
    } catch (error) {
      return (error as { code?: string }).code ?? String(error);
    }
  };
  const read = (relative: string) => code(() => readProjectFile(root, relative));

  before(() => {
    work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-outside-'));
    root = path.join(work, 'game');
    elsewhere = path.join(work, 'elsewhere');
    for (const folder of [path.join(root, '.git'), path.join(root, 'sub', '.GIT'), path.join(root, 'src'), elsewhere]) mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(root, 'src', 'a.txt'), 'hello');
    writeFileSync(path.join(root, '.git', 'config'), 'secret');
    writeFileSync(path.join(root, 'sub', '.GIT', 'config'), 'secret');
    writeFileSync(path.join(root, '.env'), 'KEY=1');
    writeFileSync(path.join(root, '.env.local'), 'KEY=1');
    writeFileSync(path.join(root, 'server.pem'), 'key');
    writeFileSync(path.join(root, 'picture.bin'), Buffer.from([1, 0, 2]));
    writeFileSync(path.join(root, 'big.txt'), 'x'.repeat(LIMITS.fileBytes + 1));
    writeFileSync(path.join(root, 'long.txt'), 'y'.repeat(LIMITS.charsAtOnce + 10));
    writeFileSync(path.join(elsewhere, 'private.txt'), 'private');
    linkSync(path.join(elsewhere, 'private.txt'), path.join(root, 'hard.txt'));
    symlinkSync(elsewhere, path.join(root, 'way-out'), 'junction');
    symlinkSync(path.join(root, '.git'), path.join(root, 'innocent'), 'junction');
  });
  after(() => rmSync(work, { recursive: true, force: true }));

  test('an ordinary file is read, a long one in parts', () => {
    assert.deepEqual(readProjectFile(root, 'src/a.txt'), { path: 'src/a.txt', text: 'hello', from: 0, to: 5, total: 5 });
    assert.equal(readProjectFile(root, String.raw`src\a.txt`).text, 'hello');
    const first = readProjectFile(root, 'long.txt');
    assert.deepEqual([first.text.length, first.to, first.total], [LIMITS.charsAtOnce, LIMITS.charsAtOnce, LIMITS.charsAtOnce + 10]);
    assert.equal(readProjectFile(root, 'long.txt', first.to).text.length, 10);
  });

  test('nothing outside the project: up, absolute, network, device, stream, a link, a junction, a second name', () => {
    for (const way of ['../elsewhere/private.txt', 'src/../../elsewhere/private.txt', path.join(elsewhere, 'private.txt'), '/Windows/win.ini', 'C:/Windows/win.ini', 'C:win.ini', String.raw`\\localhost\c$\Windows\win.ini`, String.raw`\\?\C:\Windows\win.ini`, 'NUL', 'con.txt', 'src/a.txt:hidden', 'src/a.txt::$DATA', 'way-out/private.txt', 'hard.txt']) {
      assert.equal(read(way), 'path_not_allowed', way);
    }
  });

  test("version control's own folder at any depth, in any spelling, and through a link", () => {
    for (const way of ['.git/config', '.GIT/config', '.git./config', '.git /config', 'sub/.git/config', 'innocent/config']) assert.equal(read(way), 'path_not_allowed', way);
    // The short (8.3) name Windows may have given it.
    let short = '';
    try {
      short = /(\S+~\d)\s+\.git/i.exec(execFileSync('cmd.exe', ['/c', 'dir', '/x', '/ad', root], { encoding: 'utf8' }))?.[1] ?? '';
    } catch {
      short = '';
    }
    if (short) assert.equal(read(`${short}/config`), 'path_not_allowed', short);
  });

  test('keys and passwords by name, big files, files that are not text', () => {
    for (const way of ['.env', '.ENV', '.env.local', 'server.pem']) assert.equal(read(way), 'path_not_allowed', way);
    assert.equal(read('big.txt'), 'file_too_big');
    assert.equal(read('picture.bin'), 'not_text');
    assert.notEqual(read('src'), 'read');
    assert.equal(read('not-there.txt'), 'file_not_found');
  });

  test('the list: no links, no .git, no keys; capped', () => {
    const listed = listProjectFiles(root);
    assert.deepEqual([...listed.files].sort(), ['big.txt', 'hard.txt', 'long.txt', 'picture.bin', 'src/a.txt']);
    assert.equal(listed.more, false);
    assert.deepEqual(listProjectFiles(root, 'src').files, ['src/a.txt']);
    assert.equal(code(() => listProjectFiles(root, 'way-out')), 'path_not_allowed');
    const many = path.join(work, 'many');
    mkdirSync(many);
    for (let index = 0; index < LIMITS.entries + 5; index++) writeFileSync(path.join(many, `f${index}.txt`), '');
    const cut = listProjectFiles(many);
    assert.deepEqual([cut.files.length, cut.more], [LIMITS.entries, true]);
  });

  test('a part is as long as it is inside JSON, and never ends in half a character', () => {
    writeFileSync(path.join(root, 'quotes.txt'), '"\n'.repeat(LIMITS.charsAtOnce));
    let from = 0;
    let parts = 0;
    let text = '';
    for (;;) {
      const part = readProjectFile(root, 'quotes.txt', from);
      assert.ok(JSON.stringify(part.text).length - 2 <= LIMITS.charsAtOnce && part.to > from);
      text += part.text;
      from = part.to;
      parts++;
      if (part.to === part.total) break;
    }
    assert.equal(text, '"\n'.repeat(LIMITS.charsAtOnce));
    assert.ok(parts < 12, String(parts));
    writeFileSync(path.join(root, 'faces.txt'), 'a' + '😀'.repeat(LIMITS.charsAtOnce));
    assert.ok(!/[\uD800-\uDBFF]$/.test(readProjectFile(root, 'faces.txt').text));
  });

  test('the consent: one conversation, one project, half an hour, closed for good', () => {
    let now = 0;
    const consent = new ReadConsent(() => now);
    assert.equal(consent.projectFor('ses_a'), null);
    consent.grant('ses_a', 'prj_a');
    assert.equal(consent.projectFor('ses_a'), 'prj_a');
    assert.equal(consent.projectFor('ses_b'), null, 'another conversation');
    assert.equal(consent.projectFor(null), null, 'no conversation');
    consent.close();
    assert.equal(consent.projectFor('ses_a'), null);
    consent.grant('ses_a', 'prj_a');
    now = LIMITS.consentMs - 1;
    assert.equal(consent.projectFor('ses_a'), 'prj_a');
    now = LIMITS.consentMs;
    assert.equal(consent.projectFor('ses_a'), null, 'after half an hour');
  });

  test('which folder she may work in', () => {
    const home = path.join(work, 'home');
    const places = { projectFolders: [root], home, cliSettings: [path.join(home, '.claude')], ludynHome: path.join(work, 'ludyn') };
    for (const folder of [path.join(home, '.claude', 'x'), path.join(home, 'Documents', 'LUDYN'), path.join(work, 'ludyn', 'x')]) mkdirSync(folder, { recursive: true });
    symlinkSync(root, path.join(home, 'alias'), 'junction');
    const problem = (folder: string) => folderProblem(folder, places);
    assert.equal(problem(path.join(home, 'Documents', 'LUDYN', '專案以外')), null, 'not there yet is fine');
    assert.equal(problem(path.join(home, 'AppData', 'Roaming', 'x')), 'app_data');
    assert.equal(problem(path.join(home, '.config', 'x')), 'settings_folder');
    assert.equal(problem(path.join(home, 'Documents')), 'documents');
    assert.equal(folderProblem(path.join(work, 'docs'), { ...places, documents: path.join(work, 'docs') }), 'documents');
    assert.equal(folderProblem(path.join(work, 'docs', 'x'), { ...places, documents: path.join(work, 'docs') }), null);
    assert.equal(problem(root), 'project');
    assert.equal(problem(root.toUpperCase()), 'project');
    assert.equal(problem(path.join(root, 'src')), 'project');
    assert.equal(problem(path.join(root, 'new', 'folder')), 'project');
    assert.equal(problem(path.join(home, 'alias', 'src')), 'project', 'through a link');
    assert.equal(problem(home), 'home');
    assert.equal(problem(work), 'home', 'above home');
    assert.equal(problem(path.join(home, '.claude', 'x')), 'cli_settings');
    assert.equal(problem(path.join(work, 'ludyn')), 'ludyn_data');
    assert.equal(problem(path.join(work, 'ludyn', 'x')), 'ludyn_data');
    assert.equal(problem(path.parse(work).root), 'drive_root');
    assert.equal(problem(String.raw`\\server\share`), 'network');
    assert.equal(folderProblem(path.join(work, 'above'), { ...places, projectFolders: [path.join(work, 'above', 'game')] }), 'project', 'a folder with a project in it');
    assert.equal(problem(`${root}-other`), null, 'a name that only begins the same');
  });
});
