import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { memoryVault } from '../fixtures/memory-vault.ts';
import { addMember, call, startTestCore, type TestCore } from './helpers.ts';

// A project's own tools and skill cards shared with a teammate, all the way: chosen into the project, committed, pushed,
// cloned on another computer (another profile), and there in nobody's hands until read and allowed.

// Git here, LUDYN's own included, knows nothing of the user's: no settings, no credential helper, no question for a
// password, and no protocol but a folder on this disk, so nothing can reach a real remote.
for (const name of ['GIT_ASKPASS', 'SSH_ASKPASS', 'GIT_SSH', 'GIT_SSH_COMMAND']) delete process.env[name];
Object.assign(process.env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ALLOW_PROTOCOL: 'file' });

const vault = () => memoryVault(new Map());
let mine: TestCore;
let theirs: TestCore;
let bare: string;
let folder: string;
let projectId: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'credential.helper=', '-c', 'core.askPass=', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8', windowsHide: true });
const CARD = ['# 改場景前先存檔', '', ...[['何時用', '要動場景之前'], ['前置條件', '無'], ['步驟', '1. 先 commit'], ['做完要附什麼證據', '截圖'], ['常見錯誤', '忘了存'], ['出處', '程式']].flatMap(([head, text]) => [`## ${head}`, '', text!, ''])].join('\n');

beforeEach(async () => {
  mine = await startTestCore({ ownToolsVault: vault() });
  theirs = await startTestCore({ ownToolsVault: vault() });
  bare = mine.makeFolder('bare');
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  folder = mine.makeFolder('game');
  git(folder, 'init', '-q', '-b', 'main');
  git(folder, 'remote', 'add', 'origin', bare);
  projectId = (await call(mine, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id;
});
afterEach(async () => {
  await mine.stop();
  await theirs.stop();
});
const register = (inProject: boolean) =>
  call(mine, '/own-tools', { method: 'POST', body: { name: 'Engine', scope: 'project', projectId, inProject, kind: 'command', connection: { command: 'engine-bridge.exe', args: ['--port', '7001'], env: { ENGINE_TOKEN: 'secret-value-1' } }, secretFields: { ENGINE_TOKEN: 'engine-token' } } });
const card = (inProject: boolean) => call(mine, '/skill-cards', { method: 'POST', body: { layer: 'project', projectId, inProject, text: CARD } });
const pushAll = () => {
  git(folder, 'add', '-A');
  git(folder, 'commit', '-q', '--allow-empty', '-m', 'game');
  git(folder, 'push', '-q', 'origin', 'main');
};
const cloned = async () => {
  const at = path.join(theirs.makeFolder('theirs'), 'game');
  git(path.dirname(at), 'clone', '-q', '-b', 'main', bare, at);
  const id = (await call(theirs, '/projects', { method: 'POST', body: { folderPath: at } })).body.id as string;
  return { at, id, member: await addMember(theirs, id, { roleId: 'tech-artist', name: '技美' }) };
};

test('git here can reach nothing but a folder, and has no credential helper', () => {
  assert.throws(() => git(folder, 'ls-remote', 'https://example.invalid/x.git'), /transport 'https' not allowed/);
  assert.throws(() => git(folder, 'config', '--get-all', 'credential.helper', '.'));
  assert.equal(git(folder, 'remote', 'get-url', '--push', 'origin').trim(), bare);
});

test('chosen into the project, although a team had left .ludyn out of git: a teammate gets it through git, and allows it first', async () => {
  writeFileSync(path.join(folder, '.git', 'info', 'exclude'), '/.ludyn/\n');
  const tool = (await register(true)).body;
  const saved = await card(true);
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  pushAll();
  const there = await cloned();
  assert.ok(existsSync(path.join(there.at, '.ludyn', 'own-tools', `${tool.code}.json`)));
  assert.ok(existsSync(path.join(there.at, '.ludyn', 'skills', saved.body.code, 'card.md')));
  assert.ok(!readFileSync(path.join(there.at, '.ludyn', 'own-tools', `${tool.code}.json`), 'utf8').includes('secret-value-1'), 'never the secret');

  const [listed] = (await call(theirs, `/own-tools?projectId=${there.id}`)).body.items;
  assert.deepEqual([listed.name, listed.origin, listed.state], ['Engine', 'project-file', 'needs_confirmation']);
  const [brought] = (await call(theirs, `/skill-cards?projectId=${there.id}`)).body.items.filter((one: { layer: string }) => one.layer === 'project');
  assert.equal(brought.confirmed, false);
  // In nobody's hands, even handed out, until it is allowed.
  await call(theirs, `/projects/${there.id}/skill-mounts`, { method: 'POST', body: { code: brought.code, target: 'member', targetId: there.member } });
  assert.equal((await call(theirs, `/members/${there.member}/skill-cards/${brought.code}/open`, { method: 'POST' })).status, 404);
  assert.deepEqual((await call(theirs, `/members/${there.member}/own-tools`)).body.items, []);
  const read = (await call(theirs, `/skill-cards/${brought.id}`)).body;
  assert.equal((await call(theirs, `/skill-cards/${brought.id}/confirm`, { method: 'POST', body: { seen: read.version } })).status, 200);
  assert.equal((await call(theirs, `/skill-cards/${brought.id}`)).body.confirmed, true);
});

test('left with LUDYN, as it is unless the user says otherwise: nothing in the project, and a teammate gets nothing', async () => {
  await register(false);
  await card(false);
  assert.equal(git(folder, 'status', '--porcelain', '-uall'), '');
  pushAll();
  const there = await cloned();
  assert.deepEqual((await call(theirs, `/own-tools?projectId=${there.id}`)).body.items, []);
  assert.ok(!existsSync(path.join(there.at, '.ludyn')));
});

test('decided later, in the settings: moved into the project and shared, still allowed here', async () => {
  const tool = (await register(false)).body;
  const before = (await call(mine, `/own-tools/${tool.id}`)).body;
  const moved = await call(mine, `/projects/${projectId}/places/move`, { method: 'POST', body: { kinds: ['own-tools'], to: 'project' } });
  assert.deepEqual([moved.status, moved.body], [200, { files: 1, left: [] }]);
  assert.match(git(folder, 'status', '--porcelain', '-uall'), /\.ludyn\/own-tools\/[0-9a-f]{6}\.json/);
  const after = (await call(mine, `/own-tools?projectId=${projectId}`)).body.items;
  assert.deepEqual([after.length, after[0].confirmed, after[0].state], [1, before.confirmed, before.state], 'the same registration, not to be looked at again');
  // The second one goes where the first is, whatever is said.
  await register(false);
  assert.equal(git(folder, 'status', '--porcelain', '-uall').trim().split('\n').length, 2);
});
