import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, describe, test } from 'node:test';
import { asAddress, ownFile } from '../../src/core/play/own-files.ts';
import { OwnPorts } from '../../src/core/play/own-ports.ts';
import { AnswerWithPicture } from '../../src/core/teamwork/tool-answer.ts';
import { ToolServer } from '../../src/core/teamwork/tools.ts';
import { asCommand, keyFacts } from '../../src/main/play-unseen.ts';
import { mayWorkUnseen, ownPlace, shownAddress, withoutQuery } from '../../src/shared/play-places.ts';

// The project's own pages in the play window: which file an address means, what is never given, how it is written and
// shown, and where members may work unseen.

let dir: string;
let folder: string;
let branch: string;
const shortName = (file: string) => path.basename(execFileSync('cmd.exe', ['/d', '/c', `for %I in ("${file}") do @echo %~sI`], { encoding: 'utf8', windowsVerbatimArguments: true } as { encoding: 'utf8' }).trim());

before(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-own-files-'));
  folder = path.join(dir, 'game');
  branch = path.join(dir, 'branch');
  for (const one of [path.join(folder, 'levels'), path.join(folder, '.git'), path.join(dir, 'outside'), path.join(dir, 'game-2'), branch]) mkdirSync(one, { recursive: true });
  for (const file of ['index.html', 'levels/index.html', 'levels/第 1 關.html', '.env', '.env.local', '.git/config', 'a#b.html']) writeFileSync(path.join(folder, file), file);
  writeFileSync(path.join(folder, 'index.html:hidden'), 'stream');
  writeFileSync(path.join(dir, 'outside', 'secret.txt'), 'no');
  writeFileSync(path.join(dir, 'game-2', 'secret.txt'), 'no');
  writeFileSync(path.join(branch, 'index.html'), 'branch');
  writeFileSync(path.join(branch, '.git'), 'gitdir: elsewhere');
  symlinkSync(path.join(dir, 'outside'), path.join(folder, 'linked'), 'junction');
});
after(() => rmSync(dir, { recursive: true, force: true }));

describe('the file an address means', () => {
  const at = (pathname: string) => {
    const found = ownFile(folder, pathname);
    return 'file' in found ? path.basename(found.file) : found.refused;
  };
  test('a file, a folder by its index.html, names in other letters', () => {
    assert.deepEqual(['/index.html', '/', '/levels', '/levels/', '/INDEX.HTML', '/levels/%E7%AC%AC%201%20%E9%97%9C.html', '/a%23b.html', '//index.html'].map(at), ['index.html', 'index.html', 'index.html', 'index.html', 'index.html', '第 1 關.html', 'a#b.html', 'index.html']);
    assert.deepEqual(['/nothing.html', '/%E0%A4%A'].map(at), ['missing', 'missing']);
  });
  test('nothing outside the folder, however it is written', () => {
    for (const pathname of ['/../outside/secret.txt', '/%2e%2e/outside/secret.txt', '/%2e%2e%2foutside%2fsecret.txt', '/..%5coutside%5csecret.txt', '/levels/..%2f..%2foutside%2fsecret.txt', '/../game-2/secret.txt', '/linked/secret.txt', '/LINKED/SECRET.TXT', `/${encodeURIComponent(path.join(dir, 'outside', 'secret.txt'))}`, '/C:/Windows/win.ini', '/%5C%5C?%5CC:%5CWindows%5Cwin.ini']) {
      assert.ok('refused' in ownFile(folder, pathname), pathname);
    }
  });
  test('nothing Windows could read as another file: streams, a dot or space at the end, short names, devices', () => {
    for (const pathname of ['/index.html:hidden', '/index.html%3Ahidden', '/index.html::$DATA', '/index.html.', '/index.html%20', '/NUL', '/con.txt', `/${shortName(path.join(folder, '.env.local'))}`, `/${shortName(path.join(folder, '.git'))}/config`]) {
      assert.ok('refused' in ownFile(folder, pathname), pathname);
    }
  });
  test('git and .env files stay kept, in any letters, in a branch folder too', () => {
    for (const pathname of ['/.env', '/.ENV', '/.env.local', '/.git/config', '/.GIT/config', '/levels/../.env']) assert.ok('refused' in ownFile(folder, pathname), pathname);
    assert.deepEqual(ownFile(branch, '/.git'), { refused: 'kept' });
  });
});

describe('what is written for play_open', () => {
  const folders = () => [{ place: 'prj_a', folder }, { place: 'prj_a--qst_1', folder: branch }];
  test('a path means the member\'s own folder; the query and fragment stay', () => {
    assert.equal(asAddress('index.html', folders(), 'prj_a'), 'ludyn-play://prj_a/index.html');
    assert.equal(asAddress('./levels\\第 1 關.html?hard=1#top', folders(), 'prj_a'), 'ludyn-play://prj_a/levels/%E7%AC%AC%201%20%E9%97%9C.html?hard=1#top');
    assert.equal(asAddress('/', folders(), 'prj_a'), 'ludyn-play://prj_a/');
    assert.equal(asAddress('index.html', folders(), 'prj_a--qst_1'), 'ludyn-play://prj_a--qst_1/index.html');
    for (const written of ['nothing.html', '../outside/secret.txt', '.env', 'www.example.com']) assert.equal(asAddress(written, folders(), 'prj_a'), null, written);
  });
  test('a whole path or a file: address inside a folder is that page; outside it stays as written, for the fence to refuse', () => {
    assert.equal(asAddress(path.join(folder, 'index.html'), folders(), 'prj_a'), 'ludyn-play://prj_a/index.html');
    assert.equal(asAddress(`${pathToFileURL(path.join(branch, 'index.html')).href}?x=1`, folders(), 'prj_a'), 'ludyn-play://prj_a--qst_1/index.html?x=1');
    const outside = path.join(dir, 'outside', 'secret.txt');
    assert.equal(asAddress(outside, folders(), 'prj_a'), outside);
    assert.equal(asAddress('http://localhost:5173/', folders(), 'prj_a'), 'http://localhost:5173/');
  });
});

describe('the address elsewhere', () => {
  test('each folder is a place of its own', () => {
    assert.equal(ownPlace('prj_A'), 'prj_a');
    assert.notEqual(new URL(`ludyn-play://${ownPlace('prj_a')}/`).host, new URL(`ludyn-play://${ownPlace('prj_a', 'qst_1')}/`).host);
  });
  test('shown to the user by its path; without the query it keeps its place', () => {
    assert.equal(shownAddress('ludyn-play://prj_a/levels/%E7%AC%AC%201%20%E9%97%9C.html?x=1'), 'levels/第 1 關.html?x=1');
    assert.equal(shownAddress('ludyn-play://prj_a/'), 'index.html');
    assert.equal(shownAddress('http://localhost:5173/a?b'), 'http://localhost:5173/a?b');
    assert.equal(withoutQuery('ludyn-play://prj_a/index.html?token=1#x'), 'ludyn-play://prj_a/index.html');
  });
  test('worked in unseen: the project\'s pages and local addresses, nothing else', () => {
    for (const address of ['ludyn-play://prj_a/', 'http://localhost:5173/', 'https://game.localhost/', 'http://127.0.0.9:1/', 'http://[::1]:80/']) assert.equal(mayWorkUnseen(address), true, address);
    for (const address of ['https://example.com/', 'http://192.168.1.20/', 'http://localhost.example.com/', 'about:blank', 'file:///C:/a.html', 'data:text/html,x', '']) assert.equal(mayWorkUnseen(address), false, address);
  });
});

describe('LUDYN\'s own ports', () => {
  test('the extension\'s door from the start, each port once, and whoever listens is told', () => {
    const ports = new OwnPorts();
    const told: number[][] = [];
    ports.onChange = (now) => told.push(now);
    ports.add(50_123);
    ports.add(50_123);
    assert.deepEqual(ports.list(), [47_852, 50_123]);
    assert.deepEqual(told, [[47_852, 50_123]]);
  });
  test('every place that opens a port is known here: a new one must add its port to OwnPorts in src/core/index.ts', () => {
    const files = readdirSync(path.resolve('src'), { recursive: true, encoding: 'utf8' }).filter((file) => /\.ts$/.test(file));
    const listening = files.filter((file) => /\bserver\.listen\(|\.listen\((\d|port|deps\.port|\{)/.test(readFileSync(path.resolve('src', file), 'utf8'))).map((file) => file.replaceAll('\\', '/')).sort();
    assert.deepEqual(listening, ['core/browser-ext/gate.ts', 'core/http/server.ts', 'core/index.ts']);
    assert.equal(readFileSync(path.resolve('src/core/index.ts'), 'utf8').split('ownPorts.add(').length - 1, 2);
  });
});

describe('input for a page nobody sees', () => {
  test('keys as a page is told them', () => {
    assert.deepEqual(keyFacts('Left', false), { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
    assert.deepEqual(keyFacts('a', true), { key: 'A', code: 'KeyA', windowsVirtualKeyCode: 65 });
    assert.deepEqual(keyFacts('1', true), { key: '!', code: 'Digit1', windowsVirtualKeyCode: 49 });
    assert.deepEqual(keyFacts('?', false), { key: '?', code: 'Slash', windowsVirtualKeyCode: 191 });
    assert.deepEqual(keyFacts('字', false), { key: '字', code: '', windowsVirtualKeyCode: 0 });
    assert.equal(keyFacts('F5', false).windowsVirtualKeyCode, 116);
  });
  test('a wheel turns the same way as on the screen', () => {
    assert.deepEqual(asCommand({ type: 'mouseWheel', x: 5, y: 6, deltaX: 0, deltaY: -120 } as Electron.MouseWheelInputEvent), ['Input.dispatchMouseEvent', { type: 'mouseWheel', x: 5, y: 6, deltaX: -0, deltaY: 120, modifiers: 0 }]);
  });
});

test('a tool answers with words and a picture: both reach the member, the plain call has the words only', async () => {
  const server = new ToolServer([{ name: 'look', description: '', inputSchema: {}, run: () => new AnswerWithPicture({ width: 2 }, new Uint8Array([1, 2, 3])) }]);
  const reply = await server.answer('mbr_x', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'look', arguments: {} } });
  assert.deepEqual((reply!['result'] as { content: unknown[] }).content, [{ type: 'text', text: JSON.stringify({ width: 2 }, null, 2) }, { type: 'image', data: 'AQID', mimeType: 'image/png' }]);
  assert.deepEqual((await server.call('mbr_x', 'look', {})).value, { width: 2 });
});
