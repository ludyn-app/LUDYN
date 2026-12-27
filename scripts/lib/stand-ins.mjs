// Stand-ins for all three CLIs: a smoke that starts the app points Claude Code, Codex and the Antigravity CLI at
// tests/fixtures/fake-cli.mjs, whatever this computer has installed. The launcher (lib/electron.mjs) refuses to start a
// smoke that could still reach a real one.
//   import { standInClis } from './lib/stand-ins.mjs';
//   standInClis(workFolder, profileFolder);   // before electron.launch
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..', '..');
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const CLIS = [
  ['claude', 'claude', 'cli.claudeCodePath'],
  ['codex', 'codex', 'cli.codexPath'],
  ['agy', 'agy', 'cli.antigravityPath'],
];

/** Writes the three stand-ins into <work>/stand-ins and sets the profile's CLI paths to them (keeping its other settings). */
export function standInClis(work, profile) {
  const bin = path.join(work, 'stand-ins');
  mkdirSync(bin, { recursive: true });
  mkdirSync(profile, { recursive: true });
  const file = path.join(profile, 'settings.jsonc');
  const settings = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8').replace(/^\s*\/\/.*$/gm, '')) : {};
  for (const [name, persona, key] of CLIS) {
    const cmd = path.join(bin, `${name}.cmd`);
    writeFileSync(cmd, ['@echo off', `set "FAKECLI_PERSONA=${persona}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
    settings[key] = cmd;
  }
  writeFileSync(file, JSON.stringify(settings, null, 2));
  return bin;
}
