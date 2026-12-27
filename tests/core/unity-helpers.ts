import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { UnityCli } from '../../src/core/engine/engines.ts';

// The stand-in Unity (tests/fixtures/fake-unity-mcp.mjs), for tests: what it is told and what reached it.

export const FAKE_UNITY = path.resolve(import.meta.dirname, '..', 'fixtures', 'fake-unity-mcp.mjs');

export interface FakeUnity {
  cli: UnityCli;
  /** Changes the editor's state, as something in the editor would. */
  set(change: Record<string, unknown>): void;
  get(): Record<string, any>;
  /** The calls that reached the editor, by tool, oldest first. */
  calls(tool?: string): Array<{ tool: string; args: Record<string, unknown> }>;
  starts(): Array<{ projectPath: string; cwd: string; tools: number; track: string }>;
}

/** The stand-in also writes the file, by a rename: Windows refuses for a moment while the other side has it open. */
function patiently<T>(action: () => T): T {
  for (let left = 50; ; left--) {
    try {
      return action();
    } catch (error) {
      if (left === 0) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
}

/** `folder`: somewhere to keep its state. `program`: another file to start than node itself. */
export function fakeUnity(folder: string, program = process.execPath): FakeUnity {
  mkdirSync(folder, { recursive: true });
  const file = path.join(folder, 'unity.json');
  const get = () => (existsSync(file) ? patiently(() => JSON.parse(readFileSync(file, 'utf8'))) : {});
  const matches = (pattern: RegExp) =>
    (existsSync(`${file}.log`) ? readFileSync(`${file}.log`, 'utf8').split('\n') : []).map((line) => pattern.exec(line)).filter((match): match is RegExpExecArray => match !== null);
  return {
    cli: { command: program, prefix: [FAKE_UNITY, '--state', file] },
    set(change) {
      writeFileSync(`${file}.test`, JSON.stringify({ ...get(), ...change }));
      patiently(() => renameSync(`${file}.test`, file));
    },
    get,
    calls: (tool) =>
      matches(/^call (\S+) (.*)$/)
        .filter((match) => tool === undefined || match[1] === tool)
        .map((match) => ({ tool: match[1]!, args: JSON.parse(match[2]!) })),
    starts: () => matches(/^started \d+ (.*)$/).map((match) => JSON.parse(match[1]!)),
  };
}

/** Makes a folder look like a Unity project: the two files LUDYN reads. `pipeline` null: the package is not in it. */
export function unityProject(folder: string, version = '6000.3.24f1', pipeline: string | null = '1.0.1'): void {
  mkdirSync(path.join(folder, 'ProjectSettings'), { recursive: true });
  mkdirSync(path.join(folder, 'Packages'), { recursive: true });
  writeFileSync(path.join(folder, 'ProjectSettings', 'ProjectVersion.txt'), `m_EditorVersion: ${version}\nm_EditorVersionWithRevision: ${version} (abc)\n`);
  writeFileSync(path.join(folder, 'Packages', 'manifest.json'), JSON.stringify({ dependencies: pipeline === null ? {} : { 'com.unity.pipeline': pipeline } }));
}
