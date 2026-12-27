// Diagnostic: runs one test file with N busy processes alongside, to reproduce what happens under load.
//   node scripts/diagnostics/test-with-load.mjs 11 tests/core/people-p5.test.ts
import { spawn } from 'node:child_process';
const [count, file] = process.argv.slice(2);
const load = Array.from({ length: Number(count) }, () => spawn(process.execPath, ['-e', 'for(;;){}'], { stdio: 'ignore' }));
const run = spawn(process.execPath, ['--test', '--test-timeout=60000', file], { stdio: 'inherit' });
run.on('close', (code) => {
  for (const child of load) child.kill();
  process.exit(code ?? 1);
});
