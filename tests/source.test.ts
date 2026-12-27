import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const root = path.resolve(import.meta.dirname, '..');

function textFiles(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const relative = `${dir}/${entry.name}`;
    if (entry.isDirectory()) textFiles(relative, found);
    else if (/\.(ts|tsx|mjs|css|json|html)$/.test(entry.name)) found.push(relative);
  }
  return found;
}

// A regular expression once reached the repo with a backspace character where "\b" was meant
// (a shell ate the backslash). It is invisible in an editor and silently never matches.
test('no source file contains an invisible control character', () => {
  const offenders: string[] = [];
  for (const file of [...textFiles('src'), ...textFiles('scripts'), ...textFiles('tests')]) {
    const text = readFileSync(path.join(root, file), 'utf8');
    for (let index = 0; index < text.length; index++) {
      const code = text.charCodeAt(index);
      if (code < 32 && code !== 9 && code !== 10 && code !== 13) {
        offenders.push(`${file}: character ${code} at line ${text.slice(0, index).split('\n').length}`);
        break;
      }
    }
  }
  assert.deepEqual(offenders, []);
});

// LUDYN asks with its own card (src/renderer/Ask.tsx): the system's grey box says nothing about what the button does.
test('no screen uses the system confirm, alert or prompt box', () => {
  const offenders = textFiles('src').flatMap((file) =>
    /\.(ts|tsx|html)$/.test(file) ? readFileSync(path.join(root, file), 'utf8').split('\n').flatMap((line, at) => (/\b(?:window|globalThis|self)\s*\.\s*(?:confirm|alert|prompt)\b|(?<![\w.#$]|function )(?:alert|prompt)\(/.test(line) ? [`${file}:${at + 1}: ${line.trim().slice(0, 80)}`] : [])) : [],
  );
  assert.deepEqual(offenders, []);
});

// Build tools stay out of what ships: @electron/asar is a devDependency for packaging and the update test package
// only; nothing under src/ may load it.
test('nothing under src/ imports a build tool (@electron/asar, @electron/packager)', () => {
  const offenders = textFiles('src').filter((file) => /['"]@electron\/(asar|packager)['"/]/.test(readFileSync(path.join(root, file), 'utf8')));
  assert.deepEqual(offenders, []);
});

test('@electron/asar is a devDependency, never a dependency', () => {
  const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(manifest.dependencies?.['@electron/asar'], undefined);
  assert.ok(manifest.devDependencies?.['@electron/asar']);
});

// A made-up key in the shape of a real one stops a push, and somebody has to say of each that it is none. A test that
// needs one puts it together as it runs: 'gh' + 'p_…'.
const KEY_SHAPES = [
  /sk-ant-[A-Za-z0-9_-]{16}/, /sk-proj-[A-Za-z0-9_-]{16}/, /\bgh[pousr]_[A-Za-z0-9]{20}/, /github_pat_[A-Za-z0-9_]{16}/, /AIza[A-Za-z0-9_-]{20}/, /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\bgl(?:pat|dt)-[A-Za-z0-9_-]{16}/, /\bnpm_[A-Za-z0-9]{30}/, /\bxox[abprs]-\d{6}/, /\bxapp-\d-[A-Z0-9]{8}/, /\b[sr]k_(?:live|test)_[A-Za-z0-9]{16}/, /\bhf_[A-Za-z0-9]{25}/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

test('no file holds the whole of something that looks like a real key', () => {
  const root = path.join(import.meta.dirname, '..');
  const found: string[] = [];
  let read = 0;
  const inside = (folder: string) => readdirSync(path.join(root, folder), { recursive: true, withFileTypes: true });
  // Everything but pictures, sounds, models and fonts, so that a new kind of file is looked at too. A .env stays on its computer.
  const passed = /(?:\.(?:png|webp|ico|icns|glb|ttf|otf|woff2?|wasm|mp3|ogg|wav|zip|log)|^\.git|^\.env.*)$/i;
  for (const entry of [...readdirSync(root, { withFileTypes: true }), ...['src', 'tests', 'scripts', 'cloud', 'release', 'resources', 'docs', 'assets', 'licenses'].flatMap(inside)]) {
    if (!entry.isFile() || passed.test(entry.name)) continue;
    const file = path.join(entry.parentPath, entry.name);
    if (/[\\/](?:node_modules|dist|\.wrangler)[\\/]/.test(file.slice(root.length))) continue;
    read += 1;
    const text = readFileSync(file, 'utf8');
    for (const shape of KEY_SHAPES) if (shape.test(text)) found.push(`${path.relative(root, file)}: ${shape.source.slice(0, 24)}`);
  }
  assert.ok(read > 500, `${read} files read`);
  assert.deepEqual(found, []);
});
