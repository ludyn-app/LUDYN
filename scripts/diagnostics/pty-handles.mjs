// Diagnostic: with LUDYN's terminal host (src/main/pty-host.ts), open and close many terminals and watch whether this
// process's Windows handle count keeps growing. Half the terminals end by themselves, half are ended by LUDYN while
// still printing (kill → endTree).
//   node scripts/diagnostics/pty-handles.mjs [batches] [per-batch] [host-module|-] [cmd]
// cmd: each terminal runs the way a run sheet entry does (#31): cmd.exe /d /s /c "<node ...>". '-' keeps the
// host-module default.
// host-module: another copy of pty-host.ts to compare with (for example the version before a change), given as a path
// inside the repository so that it finds node-pty.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const viaCmd = process.argv[5] === 'cmd';
const hostModule = process.argv[4] && process.argv[4] !== '-' ? pathToFileURL(path.resolve(process.argv[4])).href : new URL('../../src/main/pty-host.ts', import.meta.url).href;
const { NodePtyHost, outputThreadErrors } = await import(hostModule);
const batches = Number(process.argv[2] ?? 4);
const perBatch = Number(process.argv[3] ?? 10);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const handles = () => Number(execFileSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${process.pid}).HandleCount`], { encoding: 'utf8' }).trim());
const host = new NodePtyHost();
const printer = 'let n = 0; setInterval(() => process.stdout.write("line " + (n++) + " " + "x".repeat(60) + "\\n"), 1);';

console.log(`handles at start: ${handles()}`);
for (let batch = 1; batch <= batches; batch++) {
  const ends = [];
  for (let index = 0; index < perBatch; index++) {
    const byItself = index % 2 === 0;
    const terminal = host.spawn({
      file: viaCmd ? (process.env.ComSpec ?? 'cmd.exe') : process.execPath,
      args: viaCmd ? `/d /s /c ""${process.execPath}" -e "${byItself ? 'console.log(1)' : printer.replace(/"/g, "'")}""` : byItself ? ['-e', 'console.log("hello")'] : ['-e', printer],
      columns: 80,
      rows: 24,
      cwd: process.cwd(),
      env: process.env,
    });
    const exited = new Promise((resolve) => terminal.onExit(resolve));
    terminal.onData(() => {});
    ends.push(exited);
    if (!byItself) {
      await sleep(300);
      terminal.kill();
    }
  }
  await Promise.all(ends);
  await sleep(3000);
  console.log(`after batch ${batch} (${batch * perBatch} terminals opened and closed): handles ${handles()}; active resources ${JSON.stringify(process.getActiveResourcesInfo().filter((name) => name !== 'TTYWrap'))}`);
}
await sleep(5000);
console.log(`after 5 s more: handles ${handles()}; output-thread errors caught: ${outputThreadErrors?.count ?? '(not in this version)'}`);
process.exit(0);
