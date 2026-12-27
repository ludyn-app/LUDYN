// NOT FOR NOW: the LUDYN that is given out has no search by meaning (src/core/dev-build.ts MEANING_SEARCH), so this
// fails until it is put back. Kept for then. The packaged app (npm run build) makes vectors on the CPU without
// DirectML.dll and dxcompiler.dll, which it leaves out. Needs the model, which is outside the repository:
//   LUDYN_EMBED_MODEL_DIR=<folder> node scripts/check-packaged-embedding.mjs
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MODEL_FOLDER } from '../src/core/knowledge/embedder.ts';
import { electron } from './lib/electron.mjs';
import { standInClis } from './lib/stand-ins.mjs';

const root = path.resolve(import.meta.dirname, '..');
const unpacked = path.join(root, 'out', 'LUDYN-win32-x64', 'resources', 'app.asar.unpacked', 'node_modules', 'onnxruntime-node', 'bin', 'napi-v6', 'win32', 'x64');
assert.ok(process.env.LUDYN_EMBED_MODEL_DIR, 'LUDYN_EMBED_MODEL_DIR names the folder with the model');
assert.deepEqual(readdirSync(unpacked).sort(), ['onnxruntime.dll', 'onnxruntime_binding.node'], 'no GPU libraries in the package');
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-embedding-'));
for (const folder of ['profile', 'game', 'local']) mkdirSync(path.join(work, folder));
standInClis(work, path.join(work, 'profile'));
// Where LUDYN itself looks for the model: a formal build takes no other folder from the environment.
const models = path.join(work, 'profile', MODEL_FOLDER);
mkdirSync(models, { recursive: true });
for (const name of readdirSync(process.env.LUDYN_EMBED_MODEL_DIR)) {
  const from = path.join(process.env.LUDYN_EMBED_MODEL_DIR, name);
  if (statSync(from).isFile()) copyFileSync(from, path.join(models, name));
}
const env = { ...process.env, LOCALAPPDATA: path.join(work, 'local') };
delete env.LUDYN_EMBED_MODEL_DIR;
delete env.ELECTRON_RENDERER_URL;
const app = await electron.launch({ executablePath: path.join(root, 'out', 'LUDYN-win32-x64', 'LUDYN.exe'), args: [`--profile=${path.join(work, 'profile')}`], env, timeout: 60_000 });
let failed = true;
try {
  const win = await app.firstWindow({ timeout: 30_000 });
  await win.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
  const access = await win.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  const project = await api('POST', '/projects', { folderPath: path.join(work, 'game') });
  const claims = ['存檔要在背景執行緒序列化，不然畫面會卡住半秒。', '主選單的按鈕要支援手把，用十字鍵移動。', '敵人的血量照關卡成長，每關多一成。', '背景音樂切換時要淡出，不然會有爆音。', '跳躍要有土狼時間，離開平台後一小段時間還能跳。'];
  for (const claim of claims) await api('POST', `/projects/${project.id}/lessons`, { claim, detail: claim, sources: [{ kind: 'user_said', ref: 'check' }] });
  const began = Date.now();
  let map;
  for (;;) {
    map = await api('GET', `/projects/${project.id}/lesson-map/meaning`);
    if (Object.keys(map.points).length === claims.length) break;
    assert.ok(Date.now() - began < 300_000, `no vectors after 5 minutes: ${JSON.stringify(map)}`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  console.log(`ok  ${claims.length} lessons had their vectors ${Math.round((Date.now() - began) / 1000)} s after they were written`);
  const asked = Date.now();
  const found = await api('GET', `/projects/${project.id}/shelf?q=${encodeURIComponent('為什麼按儲存的時候遊戲會頓一下')}`);
  console.log(`ok  asked in other words: ${(found.lessons ?? found.items)[0]?.claim} (${Date.now() - asked} ms)`);
  assert.equal((found.lessons ?? found.items)[0]?.claim, claims[0]);
  failed = false;
} finally {
  await app.close().catch(() => undefined);
  if (!failed) rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log('The packaged app makes vectors on the CPU without the GPU libraries.');
