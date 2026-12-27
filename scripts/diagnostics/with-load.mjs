// Diagnostic: runs a script with N busy processes alongside. node scripts/diagnostics/with-load.mjs 11
// scripts/diagnostics/conpty-1000-lines.mjs
import { spawn, spawnSync } from 'node:child_process';
const n = Number(process.argv[2]);
const load = Array.from({ length: n }, () => spawn(process.execPath, ['-e', 'for(;;){}'], { stdio: 'ignore' }));
const r = spawnSync(process.execPath, [process.argv[3]], { encoding: 'utf8' });
console.log(`burners ${n}: ${r.stdout.trim()}`);
for (const c of load) c.kill();
