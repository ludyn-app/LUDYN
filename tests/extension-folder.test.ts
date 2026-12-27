import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { extensionFolderFor } from '../src/main/extension-folder.ts';

// An installed LUDYN shows the folder installed with it (process.resourcesPath\browser-extension), never the source
// folder; a run from source says it is the development copy.
const root = path.resolve(import.meta.dirname, '..');

test('installed: resourcesPath\\browser-extension, marked installed', () => {
  const resourcesPath = path.join('C:\\', 'Program Files', 'LUDYN', 'resources');
  const where = extensionFolderFor({ packaged: true, resourcesPath, appPath: path.join(resourcesPath, 'app.asar') });
  assert.deepEqual(where, { extensionFolder: path.join(resourcesPath, 'browser-extension'), extensionFolderInstalled: true });
  assert.ok(!where.extensionFolder.includes('app.asar'), 'not inside the archive');
});

test('from source: the repository folder, marked as the development copy', () => {
  const where = extensionFolderFor({ packaged: false, resourcesPath: path.join(root, 'node_modules', 'electron', 'dist', 'resources'), appPath: root });
  assert.deepEqual(where, { extensionFolder: path.join(root, 'resources', 'browser-extension'), extensionFolderInstalled: false });
});

test('the package puts the folder where an installed LUDYN looks for it', () => {
  const packaging = readFileSync(path.join(root, 'scripts', 'package-app.mjs'), 'utf8');
  assert.match(packaging, /extraResource: \[[^\]]*path\.join\(root, 'resources', 'browser-extension'\)[^\]]*\]/);
});

test('both labels exist in zh-TW and en, and only the installed one says it was installed with LUDYN', () => {
  for (const language of ['zh-TW', 'en']) {
    const words = JSON.parse(readFileSync(path.join(root, 'src', 'renderer', 'locales', `${language}.json`), 'utf8'));
    assert.ok(words['name.ext.folder'] && words['name.ext.folderDev'], language);
  }
  const zh = JSON.parse(readFileSync(path.join(root, 'src', 'renderer', 'locales', 'zh-TW.json'), 'utf8'));
  assert.match(zh['name.ext.folderDev'], /^插件的資料夾（開發用/);
});
