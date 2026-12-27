import { createHook } from 'node:async_hooks';
import { spawn, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { test } from 'node:test';
import { antigravityAdapter } from '../../src/core/adapters/antigravity.ts';
import type { LaunchRequest } from '../../src/core/adapters/adapter.ts';
import { claudeCodeAdapter } from '../../src/core/adapters/claude-code.ts';
import { codexAdapter } from '../../src/core/adapters/codex.ts';
import { call, makeFakeClis, openTerminal, ptyHost, startTestCore } from '../../tests/core/helpers.ts';

// Diagnostic (yolo-cli-args time-out, 2026-12-15), run by hand:
//   BURNERS=0 ROUNDS=2 node --test scripts/diagnostics/yolo-start-phases.test.ts
//   BURNERS=11 ROUNDS=2 node --test scripts/diagnostics/yolo-start-phases.test.ts
// The same starts as tests/core/yolo-cli-args.test.ts (the three CLIs, real launch path, the stand-in CLI through its
// .cmd file and ConPTY), each timed in phases, with no time limit of its own (each wait gives up after 120 s):
//   post     POST /members/:id/sessions answered
//   running  the member's session reads running
//   written  the stand-in's record file written (its mtime: when the stand-in's own code ran)
//   seen     the test sees that record
//   deleted  DELETE /sessions/:id answered
//   stopped  the session no longer reads running
// All times in ms from the POST. No limit anywhere is changed: this only measures.

const burners = Number(process.env['BURNERS'] ?? '0');
const rounds = Number(process.env['ROUNDS'] ?? '2');
const NAMES = { 'claude-code': 'claude', codex: 'codex', antigravity: 'agy' } as const;

async function waitFor<T>(read: () => Promise<T> | T, accept: (value: T) => boolean, what = '', more: () => unknown = () => null): Promise<T> {
  const giveUp = Date.now() + 120_000;
  for (;;) {
    const value = await read();
    if (accept(value)) return value;
    if (Date.now() > giveUp) throw new Error(`gave up after 120 s waiting for ${what}; last ${JSON.stringify(value)?.slice(0, 300)}; ${JSON.stringify(more())}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

// Long timers and where they were made (what keeps the process alive after the test).
const longTimers = new Map<number, { ms: number; stack: string; resource: { hasRef?: () => boolean } }>();
createHook({
  init(id, type, _trigger, resource) {
    if (type !== 'Timeout') return;
    const ms = (resource as { _idleTimeout?: number })._idleTimeout ?? 0;
    if (ms >= 5000) longTimers.set(id, { ms, stack: new Error().stack!.split('\n').slice(2, 9).join(' | '), resource: resource as { hasRef?: () => boolean } });
  },
  destroy(id) {
    longTimers.delete(id);
  },
}).enable();
const loadedAt = Date.now();
console.log(`modules loaded ${Math.round(performance.now())} ms after this process started`);
/** The processes started from this run's stand-in folder (cmd.exe running a .cmd file, the node under it), with parents. */
function processesUnder(root: string): string {
  const script = `$all = Get-CimInstance Win32_Process; $mine = $all | Where-Object { $_.CommandLine -like '*${root.split('\\').pop()}*' }; $mine + ($all | Where-Object { $mine.ProcessId -contains $_.ParentProcessId -and $_.Name -ne 'conhost.exe' }) | ForEach-Object { '{0} parent {1} {2} started {3}: {4}' -f $_.ProcessId, $_.ParentProcessId, $_.Name, $_.CreationDate.ToString('HH:mm:ss.fff'), $_.CommandLine.Substring(0, [Math]::Min(160, $_.CommandLine.Length)) }`;
  return spawnSync('powershell.exe', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).stdout.trim();
}

test(`yolo-cli-args starts in phases, ${burners} busy processes`, { timeout: 30 * 60_000 }, async () => {
  const load = Array.from({ length: burners }, () => spawn(process.execPath, ['-e', 'for(;;){}'], { stdio: 'ignore' }));
  const clis = makeFakeClis(['claude', 'codex', 'agy']);
  const oneLine = { ...antigravityAdapter, plan: (input: LaunchRequest) => { const plan = antigravityAdapter.plan(input); return { ...plan, args: plan.args.map((arg) => arg.replace(/\n/g, ' ⏎ ')) }; } };
  const coreFrom = Date.now();
  console.log(`test body starts ${coreFrom - loadedAt} ms after the modules`);
  const core = await startTestCore({ terminalHost: ptyHost(), env: { ...clis.env, FAKECLI_FULL_ENV: '1' }, adapters: { 'claude-code': claudeCodeAdapter, codex: codexAdapter, antigravity: oneLine } });
  console.log(`startTestCore ${Date.now() - coreFrom} ms`);
  const rows: string[] = [];
  try {
    const api = async (method: string, route: string, body?: unknown) => (await call(core, route, { method, body })).body;
    const project = (await api('POST', '/projects', { folderPath: core.makeFolder('stardust') })).id as string;
    const members: Array<{ id: string; cli: keyof typeof NAMES }> = [];
    for (const cli of Object.keys(NAMES) as Array<keyof typeof NAMES>) members.push({ id: (await api('POST', `/projects/${project}/members`, { roleId: 'engineer', cli, name: cli })).id, cli });
    const root = clis.env.USERPROFILE.replace(/[\\/]home$/, '');
    // One record per start, found by its session (the stand-in writes started-<name>.<when>-<pid>.json since 2026-12-15).
    const fileOf = (name: string, session: string) =>
      readdirSync(root).filter((file) => file.startsWith(`started-${name}.`) && file.endsWith('.json')).find((file) => JSON.parse(readFileSync(`${root}/${file}`, 'utf8')).env?.LUDYN_SESSION_ID === session);
    for (let round = 1; round <= rounds; round += 1) {
      for (const member of members) {
        const t0 = Date.now();
        await api('POST', `/members/${member.id}/sessions`, { mode: 'fresh' });
        const post = Date.now() - t0;
        await waitFor(() => api('GET', `/members/${member.id}`), (body) => body.session?.state === 'running', `${member.cli} running`);
        const running = Date.now() - t0;
        const sessionNow = (await api('GET', `/members/${member.id}`)).session.id as string;
        let stuck = false;
        const file = await waitFor(async () => {
          const found = fileOf(NAMES[member.cli], sessionNow);
          if (!stuck && Date.now() - t0 > 15_000 && !found) {
            // Late: how things stand now, then keep waiting (to see whether it ever comes).
            stuck = true;
            console.log(`LATE ${member.cli} at ${Date.now() - t0} ms (${new Date().toISOString()}): this session ${sessionNow}; files ${JSON.stringify(readdirSync(root).filter((name) => name.startsWith('started-')))}; processes:\n${processesUnder(root)}`);
            const terminal = await openTerminal(core, sessionNow);
            await new Promise((resolve) => setTimeout(resolve, 1500));
            console.log(`LATE terminal shows: ${JSON.stringify(terminal.text().slice(-600))}`);
            await terminal.close();
          }
          return found;
        }, (found) => found !== undefined, 'late record').catch(() => undefined);
        if (stuck) console.log(`LATE ${member.cli}: the record ${file ? `came at ${Date.now() - t0} ms` : 'never came'}; processes now:\n${processesUnder(root)}`);
        if (!file) throw new Error('no record');
        const seen = Date.now() - t0;
        const written = Math.round(statSync(`${root}/${file}`).mtimeMs) - t0;
        const session = (await api('GET', `/members/${member.id}`)).session.id as string;
        const t1 = Date.now();
        await api('DELETE', `/sessions/${session}`);
        const deleted = Date.now() - t0;
        await waitFor(() => api('GET', `/members/${member.id}`), (body) => body.session?.state !== 'running', `${member.cli} stopped`);
        const stopped = Date.now() - t0;
        rows.push(`round ${round} ${member.cli.padEnd(11)} post ${post} running ${running} written ${written} seen ${seen} | delete→deleted ${deleted - (t1 - t0)} stopped ${stopped - (t1 - t0)} | start ${seen} total ${stopped}`);
        console.log(rows.at(-1));
      }
    }
  } finally {
    const stopFrom = Date.now();
    await core.stop();
    console.log(`core.stop ${Date.now() - stopFrom} ms`);
    for (const child of load) child.kill();
    // What keeps this process alive after the test (node --test waits for it to exit).
    const endedAt = Date.now();
    for (const one of longTimers.values()) if (one.resource.hasRef?.() !== false) console.log(`long timer ${one.ms} ms, still holding: ${one.stack}`);
    console.log(`left after the test: ${JSON.stringify(process.getActiveResourcesInfo())}`);
    process.on('exit', () => console.log(`process exits ${Date.now() - endedAt} ms after the test body`));
    const watch = setInterval(() => console.log(`+${Date.now() - endedAt} ms: ${JSON.stringify(process.getActiveResourcesInfo())}`), 3000);
    watch.unref();
  }
});
