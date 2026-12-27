// Diagnostic ("socket ended by the other party"): runGit ends every git's standard input (and writes the input
// first when there is one) with no error listener on that pipe. What happens when git has already ended by then?
//   node scripts/diagnostics/stdin-after-exit.mjs
import { execFile } from 'node:child_process';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let uncaught = [];
process.on('uncaughtException', (error) => uncaught.push(`${error.code ?? ''} ${error.message}`));

for (const [label, input, wait] of [
  ['end() with nothing, after git ended', undefined, true],
  ['end(input), after git ended', 'some input\n'.repeat(1000), true],
  ['end(input) at once, git that does not read standard input', 'x'.repeat(200_000), false],
]) {
  uncaught = [];
  const child = execFile('git', ['--version'], { windowsHide: true }, () => {});
  if (wait) await new Promise((resolve) => child.on('exit', resolve));
  if (wait) await sleep(100);
  if (input === undefined) child.stdin.end();
  else child.stdin.end(input);
  await sleep(800);
  console.log(`${label}: ${uncaught.length ? `uncaught: ${uncaught.join(' | ')}` : 'no error'}`);
}
process.exit(0);
