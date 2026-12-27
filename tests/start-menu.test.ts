import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { identityOf, keepShortcut, shortcutFile, type Link, type Links } from '../src/main/start-menu.ts';

// LUDYN's Start menu shortcut. No real Start menu here: the disk is a Map.
const root = path.resolve(import.meta.dirname, '..');
const appData = 'C:\\Users\\friend\\AppData\\Roaming';
const programs = `${appData}\\Microsoft\\Windows\\Start Menu\\Programs`;
const { appId, clsid, name } = identityOf({ packaged: true, testPackage: false, execPath: 'D:\\LUDYN\\LUDYN.exe' });
const file = shortcutFile(appData, name!);
const at = (folder: string): Link => ({ target: `${folder}\\LUDYN.exe`, cwd: folder, icon: `${folder}\\LUDYN.exe`, iconIndex: 0, appUserModelId: appId, toastActivatorClsid: clsid });

function disk(start: Record<string, Link | 'broken'> = {}) {
  const files = new Map(Object.entries(start));
  const written: string[] = [];
  const links: Links = {
    exists: (one) => files.has(one),
    read: (one) => {
      const found = files.get(one);
      if (!found || found === 'broken') throw new Error('cannot be read');
      return found;
    },
    write: (one, link, operation) => {
      assert.equal(operation, files.has(one) ? 'replace' : 'create');
      files.set(one, link);
      written.push(one);
      return true;
    },
  };
  return { files, written, links };
}

test('who it is to Windows: packaged, development and tests each their own; no two share an id', () => {
  const dev = identityOf({ packaged: false, testPackage: false, execPath: 'C:\\r\\node_modules\\.ludyn-electron\\45.3.2\\electron.exe' });
  const plain = identityOf({ packaged: false, testPackage: false, execPath: 'C:\\r\\node_modules\\electron\\dist\\electron.exe' });
  const update = identityOf({ packaged: true, testPackage: true, execPath: 'D:\\x\\LUDYN-UPDATE-TEST.exe' });
  assert.equal(name, 'LUDYN');
  assert.equal(dev.name, 'LUDYN 開發版');
  assert.equal(plain.name, null, 'smokes run this one: no shortcut, no notification');
  assert.equal(update.name, null);
  assert.equal(new Set([appId, dev.appId, update.appId]).size, 3);
  assert.notEqual(dev.clsid, clsid);
});

test('the first start makes it, in a folder of LUDYN\'s own, with the icon, the id and the CLSID', () => {
  const old: Link = { target: 'E:\\other\\LUDYN.exe', appUserModelId: 'com.example.other' };
  const { files, written, links } = disk({ [`${programs}\\LUDYN.lnk`]: old });
  assert.equal(keepShortcut(links, file, at('D:\\LUDYN'), true), true);
  assert.deepEqual(written, [`${programs}\\LUDYN\\LUDYN.lnk`]);
  assert.deepEqual(files.get(file), at('D:\\LUDYN'));
  assert.equal(files.get(`${programs}\\LUDYN.lnk`), old, 'another program\'s LUDYN.lnk is not touched');
  assert.equal(keepShortcut(links, file, at('D:\\LUDYN'), true), true);
  assert.equal(written.length, 1, 'the next start writes nothing');
});

test('the folder moved: pointed at where LUDYN is now', () => {
  const { files, links } = disk({ [file]: at('D:\\LUDYN') });
  assert.equal(keepShortcut(links, file, at('F:\\apps\\LUDYN'), true), true);
  assert.deepEqual(files.get(file), at('F:\\apps\\LUDYN'));
});

test('another program\'s, or one that cannot be read, is left alone, and no notification is made', () => {
  for (const there of [{ target: 'E:\\other.exe', appUserModelId: 'some.one' }, { target: 'E:\\other.exe' }, 'broken'] as const) {
    const { files, written, links } = disk({ [file]: there });
    assert.equal(keepShortcut(links, file, at('D:\\LUDYN'), true), false);
    assert.equal(written.length, 0);
    assert.equal(files.get(file), there);
  }
});

test('a run with its own profile writes nothing: it may notify only when the shortcut is already this program\'s', () => {
  const none = disk();
  assert.equal(keepShortcut(none.links, file, at('D:\\LUDYN'), false), false);
  const elsewhere = disk({ [file]: at('D:\\LUDYN') });
  assert.equal(keepShortcut(elsewhere.links, file, at('C:\\test\\LUDYN'), false), false);
  assert.equal(none.written.length + elsewhere.written.length, 0);
  assert.equal(keepShortcut(elsewhere.links, file, at('d:\\ludyn'), false), true);
});

test('a disk that refuses: LUDYN starts all the same, without notifications', () => {
  const { links } = disk();
  assert.equal(keepShortcut({ ...links, write: () => false }, file, at('D:\\LUDYN'), true), false);
  assert.equal(keepShortcut({ ...links, write: () => { throw new Error('EPERM'); } }, file, at('D:\\LUDYN'), true), false);
});

test('both exe names agree with the shortcut, so Electron never writes another; only call-toast.ts touches its Notification', () => {
  const says = (one: string) => readFileSync(path.join(root, one), 'utf8');
  assert.ok(says('scripts/package-app.mjs').includes(String.raw`ProductName: 'LUDYN\\LUDYN'`));
  assert.ok(says('scripts/dev-electron.mjs').includes(String.raw`productName: 'LUDYN\\LUDYN 開發版'`));
  assert.ok(!/\bNotification\b/.test(says('src/main/index.ts')));
});
