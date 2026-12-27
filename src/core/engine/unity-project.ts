import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';

// What a Unity project's own files and this computer say, read only. Nothing is started here. Official pages, read
// 2026-12-19:
// - the package and the Editor versions it needs: https://docs.unity.com/en-us/unity-cli/unity-pipeline/unity-pipeline-package
// - 6000.5.0 to 6000.5.2 cannot load it: https://github.com/Unity-Technologies/skills (skills/unity-cli)
// - where the CLI is installed (UNITY_CLI_HOME/bin): the same skill, environment variables.

export const PIPELINE_PACKAGE = 'com.unity.pipeline';

export interface UnityProject {
  /** The Editor version in full, 6000.3.24f1. */
  version: string;
  /** The Pipeline package as the manifest asks for it; null when it does not. */
  package: string | null;
}

const readText = (file: string): string | null => {
  try {
    return readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  } catch {
    return null;
  }
};

export function readUnityProject(folder: string): UnityProject | null {
  const version = /m_EditorVersion:\s*([0-9]\S*)/.exec(readText(path.join(folder, 'ProjectSettings', 'ProjectVersion.txt')) ?? '')?.[1];
  if (!version) return null;
  let asked: unknown;
  try {
    asked = (JSON.parse(readText(path.join(folder, 'Packages', 'manifest.json')) ?? '{}') as { dependencies?: Record<string, unknown> }).dependencies?.[PIPELINE_PACKAGE];
  } catch {
    asked = undefined;
  }
  return { version, package: typeof asked === 'string' ? asked : null };
}

/** Whether the official package can run in this Editor version: 6000.0 and up, without 6000.5.0 to 6000.5.2. */
export function unitySupported(version: string): boolean {
  const [major = 0, minor = 0, patch = 0] = version.split(/[.abfp]/).map(Number);
  if (major < 6000) return false;
  return !(major === 6000 && minor === 5 && patch < 3);
}

/** A package from before its first full release (0.x) names its commands differently. Anything not a plain version: unknown, so not old. */
export const packageTooOld = (asked: string): boolean => /^0\.\d+/.test(asked);

const isFile = (file: string): boolean => {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
};

/** unity.exe: on the PATH, else where the official installer puts it. Null when it is in neither. */
export function locateUnityCli(env: NodeJS.ProcessEnv): string | null {
  const folders = (env['PATH'] ?? env['Path'] ?? '').split(path.delimiter).filter((folder) => folder.trim() !== '');
  if (env['UNITY_CLI_HOME']) folders.push(path.join(env['UNITY_CLI_HOME'], 'bin'));
  if (env['LOCALAPPDATA']) folders.push(path.join(env['LOCALAPPDATA'], 'Unity', 'bin'));
  for (const folder of folders) {
    const candidate = path.join(folder.replace(/^"|"$/g, ''), 'unity.exe');
    if (isFile(candidate)) return candidate;
  }
  return null;
}
