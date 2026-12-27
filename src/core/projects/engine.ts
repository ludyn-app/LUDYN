import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { runGit } from '../people/git.ts';

// What engine a project's folder is made with, and the folder's fingerprint. Read from the files each engine's own
// documentation names:
// - Unity: ProjectSettings/ProjectVersion.txt, `m_EditorVersion: 6000.0.23f1` (6000 and up is Unity 6; before that the
//   year, 2022.3.1f1 → Unity 2022).
// - Godot: project.godot, `config/features=PackedStringArray("4.3", …)`; without it, `config_version=5` is Godot 4 and
//   `config_version=4` Godot 3.
// - Unreal: a *.uproject (JSON) at the top, `"EngineAssociation": "5.3"`.
// - Cocos Creator: package.json with `"creator": { "version": "3.8.2" }` (3.x); project.json with `"engine":
//   "cocos-creator-js"` and `"version": "2.4.x"` (2.x).
// The code is `<engine>-<major>`: unity-6, unity-2022, godot-4, unreal-5, cocos-3. '' when nothing is recognised.

const CODE = /^(unity|godot|unreal|cocos)-(\d{1,4})$/;

/** A code the user may choose: one of the engines with a major version, or '' for "not recognised". */
export function validEngine(input: unknown): string | null {
  if (input === '') return '';
  return typeof input === 'string' && CODE.test(input) ? input : null;
}

function readText(file: string): string | null {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function readJson(file: string): Record<string, unknown> | null {
  const text = readText(file);
  if (text === null) return null;
  try {
    const value: unknown = JSON.parse(text.replace(/^﻿/, ''));
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const major = (version: string) => /^(\d{1,4})/.exec(version.trim())?.[1] ?? '';

export function detectEngine(folder: string): string {
  const unity = readText(path.join(folder, 'ProjectSettings', 'ProjectVersion.txt'));
  if (unity !== null) {
    const version = /m_EditorVersion:\s*([0-9][^\s]*)/.exec(unity)?.[1] ?? '';
    const number = Number(major(version));
    if (number >= 6000) return 'unity-6';
    if (number > 0) return `unity-${number}`;
  }
  const godot = readText(path.join(folder, 'project.godot'));
  if (godot !== null) {
    const features = /config\/features\s*=\s*PackedStringArray\(\s*"(\d+)\./.exec(godot)?.[1];
    if (features) return `godot-${features}`;
    const config = /^config_version\s*=\s*(\d+)/m.exec(godot)?.[1];
    if (config === '5') return 'godot-4';
    if (config === '4') return 'godot-3';
  }
  let entries: string[] = [];
  try {
    entries = readdirSync(folder);
  } catch {
    return '';
  }
  const uproject = entries.find((name) => name.toLowerCase().endsWith('.uproject'));
  if (uproject) {
    const association = readJson(path.join(folder, uproject))?.['EngineAssociation'];
    const number = typeof association === 'string' ? major(association) : '';
    if (number) return `unreal-${number}`;
  }
  const creator = readJson(path.join(folder, 'package.json'))?.['creator'];
  const creatorVersion = creator && typeof creator === 'object' ? (creator as Record<string, unknown>)['version'] : undefined;
  if (typeof creatorVersion === 'string' && major(creatorVersion)) return `cocos-${major(creatorVersion)}`;
  const cocos = readJson(path.join(folder, 'project.json'));
  if (cocos && typeof cocos['engine'] === 'string' && cocos['engine'].startsWith('cocos-creator') && typeof cocos['version'] === 'string' && major(cocos['version'])) return `cocos-${major(cocos['version'])}`;
  return '';
}

/**
 * The first commit of the folder's git, when the folder is the top of its own git ('' otherwise: a folder inside
 * another project's git would share its first commit). With several roots, the smallest hash.
 */
export async function firstCommit(folder: string): Promise<string> {
  const read = (args: string[]) => runGit(folder, ['--no-optional-locks', ...args], { profile: 'user', timeoutMs: 15_000 });
  const top = await read(['rev-parse', '--show-toplevel']);
  if (top.code !== 0) return '';
  if (path.resolve(top.stdout.toString('utf8').trim()).toLowerCase() !== path.resolve(folder).toLowerCase()) return '';
  const roots = await read(['rev-list', '--max-parents=0', 'HEAD']);
  if (roots.code !== 0) return '';
  return roots.stdout.toString('utf8').split('\n').map((line) => line.trim()).filter((line) => /^[0-9a-f]{40,64}$/.test(line)).sort()[0] ?? '';
}
