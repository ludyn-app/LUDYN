import assert from 'node:assert/strict';
import cp, { type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import { claudeCodeAdapter } from '../../src/core/adapters/claude-code.ts';
import { SideSeat, type JsonSchema } from '../../src/core/knowledge/side-seat.ts';
import { runGit } from '../../src/core/people/git.ts';
import { runRecipe } from '../../src/core/proofs/run-recipe.ts';
import { until } from './helpers.ts';

// Once a program has ended, Windows may give its process id to another one, and "taskkill" on it would end that one: it
// happened in an experiment. It takes a command that starts something that stays and keeps the output open (a build
// tool's daemon): the command has ended, its output has not. Here no id has to come back: what is checked is that after
// the exit no taskkill is sent at all. A taskkill for a program that has ended is written down and not run, so that a
// failing test ends nothing of anybody's.

describe('a program that has ended is not ended by its process id', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
  const real = { spawn: cp.spawn, execFile: cp.execFile };
  const started = new Map<number, ChildProcess>();
  const running = (child: ChildProcess | undefined) => child !== undefined && child.exitCode === null && child.signalCode === null;
  let kills: Array<{ pid: number; whileRunning: boolean }>;
  let root: string;
  let folder: string;
  let stays: string;
  let env: NodeJS.ProcessEnv;

  before(() => {
    const remember = (child: ChildProcess) => {
      if (child.pid !== undefined) started.set(child.pid, child);
      return child;
    };
    cp.spawn = ((command: string, ...rest: any[]) => {
      if (!/taskkill/i.test(command)) return remember((real.spawn as any)(command, ...rest));
      const pid = Number(rest[0][1]);
      const whileRunning = running(started.get(pid));
      kills.push({ pid, whileRunning });
      return whileRunning ? (real.spawn as any)(command, ...rest) : real.spawn(process.execPath, ['-e', '0'], { stdio: 'ignore', windowsHide: true });
    }) as typeof cp.spawn;
    cp.execFile = ((...all: any[]) => remember((real.execFile as any)(...all))) as unknown as typeof cp.execFile;
    syncBuiltinESMExports();
  });
  after(() => {
    Object.assign(cp, real);
    syncBuiltinESMExports();
  });

  beforeEach(() => {
    kills = [];
    started.clear();
    root = mkdtempSync(path.join(os.tmpdir(), 'ludyn-ended-by-pid-'));
    folder = path.join(root, 'project');
    mkdirSync(folder);
    stays = path.join(root, 'stays.pid');
    // "daemon.cjs <exit code>" prints a line, starts a program that has no window, keeps the output and stays, and ends.
    writeFileSync(path.join(root, 'stay.cjs'), `require('fs').writeFileSync(${JSON.stringify(stays)}, String(process.pid)); setTimeout(() => {}, 40000);`);
    writeFileSync(path.join(root, 'daemon.cjs'), `console.log('said before the end');
const { spawn } = require('child_process');
const child = spawn(process.execPath, [${JSON.stringify(path.join(root, 'stay.cjs'))}], { detached: true, stdio: ['ignore', 'inherit', 'inherit'] });
child.unref();
const wait = setInterval(() => { if (require('fs').existsSync(${JSON.stringify(stays)})) { clearInterval(wait); process.exitCode = Number(process.argv[2] ?? 0); } }, 20);`);
    writeFileSync(path.join(root, 'forever.cjs'), 'setInterval(() => {}, 1000);');
    env = { ...process.env };
  });
  afterEach(async () => {
    // The program that stays is this test's own, and it is still running: the id is its own.
    if (existsSync(stays)) {
      try {
        process.kill(Number(readFileSync(stays, 'utf8')));
      } catch {
        // Already ended.
      }
    }
    await until(() => {
      try {
        rmSync(root, { recursive: true, force: true });
        return true;
      } catch {
        return false;
      }
    }, (gone) => gone, 'the folder to go');
  });

  const node = (script: string, ...args: string[]) => ['node', `"${path.join(root, script)}"`, ...args].join(' ');
  const recipe = (command: string, timeoutMs: number) => runRecipe({ command, cwd: folder, env, timeoutMs, outFile: path.join(root, 'out.log') });
  const past = (since: number, ms: number) => new Promise((resolve) => setTimeout(resolve, Math.max(0, since + ms - Date.now())));

  for (const code of [0, 3]) {
    test(`a check recipe that ended with ${code} and left a program holding its output: its own result, at once, and no taskkill when the time is up`, async () => {
      const since = Date.now();
      const run = await recipe(node('daemon.cjs', String(code)), 8000);
      const took = Date.now() - since;
      await past(since, 8500);
      assert.deepEqual(kills, []);
      assert.ok(took < 8000, `${took} ms: not only when the time was up`);
      assert.equal(run.timedOut, false);
      assert.equal(run.exitCode, code);
      assert.equal(run.outputHeld, true);
      assert.match(readFileSync(path.join(root, 'out.log'), 'utf8'), /said before the end/);
    });
  }

  test('a check recipe still running when the time is up: ended once, while it runs, and it finishes though something else holds the output', async () => {
    const run = await recipe(`${node('daemon.cjs')} & ${node('forever.cjs')}`, 3000);
    assert.doesNotThrow(() => process.kill(Number(readFileSync(stays, 'utf8')), 0), 'what stays is not waited for, and not ended');
    assert.equal(run.timedOut, true);
    assert.equal(run.exitCode, null);
    assert.deepEqual(kills, [{ pid: run.pid, whileRunning: true }]);
  });

  test('a check recipe that prints a lot and ends: all of it is kept, nothing is held', async () => {
    writeFileSync(path.join(root, 'lot.cjs'), "for (let i = 0; i < 40000; i++) process.stdout.write(`line ${i} ${'x'.repeat(90)}\\n`);");
    const run = await recipe(node('lot.cjs'), 30_000);
    assert.equal(run.exitCode, 0);
    assert.equal(run.outputHeld, false);
    const lines = readFileSync(path.join(root, 'out.log'), 'utf8').trimEnd().split('\n');
    assert.deepEqual([lines.length, lines.at(-1)!.slice(0, 10)], [40_000, 'line 39999']);
    assert.deepEqual(kills, []);
  });

  test('LUDYN busy for longer than the wait right after the command ended: what had arrived is still read', async () => {
    writeFileSync(path.join(root, 'some.cjs'), "for (let i = 0; i < 300; i++) process.stdout.write(`line ${i} ${'x'.repeat(90)}\\n`);");
    const running = recipe(node('some.cjs'), 30_000);
    const child = [...started.values()].at(-1)!;
    child.once('exit', () => {
      const until = Date.now() + 2500;
      while (Date.now() < until);
    });
    const run = await running;
    assert.deepEqual([run.exitCode, run.outputHeld, readFileSync(path.join(root, 'out.log'), 'utf8').trimEnd().split('\n').length], [0, false, 300]);
  });

  test('git that ended while a program its hook started holds the output: its own result, and no taskkill when the time is up', async () => {
    await runGit(folder, ['init', '-q', '-b', 'main']);
    writeFileSync(path.join(folder, '.git', 'hooks', 'pre-commit'), `#!/bin/sh\n${node('daemon.cjs').replaceAll('\\', '/')}\n`);
    const since = Date.now();
    const result = await runGit(folder, ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '--allow-empty', '-m', 'start'], { profile: 'user', timeoutMs: 10_000 });
    const took = Date.now() - since;
    await past(since, 10_500);
    assert.deepEqual(kills, []);
    assert.ok(took < 10_000, `${took} ms: not only when the time was up`);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.outputHeld, true);
    assert.match(result.stdout.toString() + result.stderr, /said before the end/);
  });

  describe('the side seat', () => {
    const schema: JsonSchema = { type: 'object', properties: { speech: { type: 'string' } }, required: ['speech'], additionalProperties: false };
    /** A stand-in for the CLI that answers, leaves a program holding the output, and ends. */
    const seat = () => {
      const bin = path.join(root, 'bin');
      mkdirSync(bin);
      writeFileSync(path.join(bin, 'claude.cmd'), `@echo {"structured_output":{"speech":"hello"}}\r\n@node "${path.join(root, 'daemon.cjs')}" 1>&2\r\n`);
      const pathName = Object.keys(env).find((name) => name.toLowerCase() === 'path')!;
      const seats = new SideSeat({ adapters: { 'claude-code': claudeCodeAdapter } as any, signedIn: async () => ({ ...env, [pathName]: `${bin};${env[pathName]}` }), executablePath: () => '', maxAtOnce: () => 1 });
      return { seats, run: (timeoutMs: number, signal?: AbortSignal) => seats.run({ cli: 'claude-code', folder, prompt: 'x', schema, timeoutMs, ...(signal ? { signal } : {}) }) };
    };
    const cli = () => [...started.values()].find((child) => /cmd\.exe$/i.test(child.spawnfile));

    test('the CLI ended while something holds its output: the answer counts, and no taskkill when the time is up', async () => {
      const since = Date.now();
      const run = await seat().run(10_000);
      assert.deepEqual([run.ok, run.output, run.error, run.outputHeld], [true, { speech: 'hello' }, null, true]);
      await past(since, 10_500);
      assert.deepEqual(kills, []);
    });

    for (const how of ['stopped by its own signal', 'all seats stopped'] as const) {
      test(`${how} after the CLI ended: no taskkill`, async () => {
        const { seats, run } = seat();
        const controller = new AbortController();
        const result = run(30_000, controller.signal);
        await until(() => cli()?.exitCode ?? null, (code) => code !== null, 'the CLI to end');
        if (how === 'all seats stopped') seats.stopAll();
        else controller.abort();
        await result;
        assert.deepEqual(kills, []);
      });
    }
  });
});
