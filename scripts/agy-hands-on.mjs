// The hands-on check with the real agy. One line starts it:
//   node scripts/agy-hands-on.mjs
// It opens the development build (npm run compile first) on a data folder of its own, never on the user's own LUDYN
// (%LOCALAPPDATA%\LUDYN). The first time it makes a small git project with one 64×64 picture, an agy member, a Claude
// Code member, and a direct line each way. It starts no CLI and presses nothing: that is the user's part.
//   --base=<folder>   somewhere else than <home>\LUDYN-agy-test
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');

/** The data folder and the project, made once; a second call finds them and changes nothing. */
export async function prepare(base, settings = {}) {
  const profile = path.join(base, 'data');
  const project = path.join(base, 'agy-game');
  const usual = path.join(process.env.LOCALAPPDATA ?? '', 'LUDYN');
  if (path.resolve(profile).toLowerCase().startsWith(path.resolve(usual).toLowerCase())) throw new Error('This would be the data of your own LUDYN. Choose another --base.');
  const ready = path.join(base, 'ready.txt');
  if (existsSync(ready)) return { profile, project, made: false };
  if (existsSync(profile) || existsSync(project)) throw new Error(`${base} holds something that was not finished. Use another --base, or look at it and delete it yourself.`);
  mkdirSync(profile, { recursive: true });
  mkdirSync(project, { recursive: true });
  // The key for notes belongs to the user's own LUDYN, which may be open at the same time.
  writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'drawer.key': '', 'language.interface': 'zh-TW', ...settings }, null, 2));
  const git = (...args) => execFileSync('git', args, { cwd: project, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'agy test');
  git('config', 'user.email', 'test@example.invalid');
  const { makePicture } = await import(pathToFileURL(path.join(root, 'tests', 'fixtures', 'picture.mjs')).href);
  makePicture(project, 'proof.png');
  writeFileSync(path.join(project, 'notes.txt'), '這是測試用的檔案。\n');
  git('add', '.');
  git('commit', '-q', '-m', 'start');

  const { startCore } = await import(pathToFileURL(path.join(root, 'src', 'core', 'index.ts')).href);
  const token = randomBytes(32).toString('base64url');
  const core = await startCore({ home: profile, token, allowedOrigins: [], robotsFetch: null });
  try {
    const api = async (method, route, body) => {
      const response = await fetch(core.baseUrl + route, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!response.ok) throw new Error(`${method} ${route}: ${response.status} ${await response.text()}`);
      return response.json();
    };
    const { id } = await api('POST', '/projects', { folderPath: project });
    const agy = await api('POST', `/projects/${id}/members`, { roleId: 'artist', cli: 'antigravity', name: '彩芽' });
    const claude = await api('POST', `/projects/${id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '栩行' });
    for (const [fromMemberId, toMemberId] of [[agy.id, claude.id], [claude.id, agy.id]]) await api('PUT', '/lines', { fromMemberId, toMemberId, mode: 'direct' });
  } finally {
    await core.close();
  }
  writeFileSync(ready, 'Made by scripts/agy-hands-on.mjs. Delete this whole folder when the check is over.\n');
  return { profile, project, made: true };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const named = process.argv.find((argument) => argument.startsWith('--base='))?.slice('--base='.length);
  const base = path.resolve(named ?? path.join(os.homedir(), 'LUDYN-agy-test'));
  if (!existsSync(path.join(root, 'dist', 'main', 'index.cjs'))) throw new Error('Build it first: npm run compile');
  const { profile, project, made } = await prepare(base);
  // Its own test licence (development builds only), and the account left out of agy's header, for pictures.
  const env = { ...process.env, AGY_CLI_HIDE_ACCOUNT_INFO: '1' };
  for (const name of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[name];
  spawn(createRequire(import.meta.url)('electron'), [root, `--profile=${profile}`], { env, detached: true, stdio: 'ignore' }).unref();
  console.log(`${made ? '已建好' : '沿用'}測試專案：${project}\nLUDYN（測試用）正在開啟。`);
}
