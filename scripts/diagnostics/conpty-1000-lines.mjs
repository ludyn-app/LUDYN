// Diagnostic: how long ConPTY itself takes to pass 1,000 lines, without LUDYN. node
// scripts/diagnostics/conpty-1000-lines.mjs
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pty = require('node-pty');
const t = pty.spawn(process.execPath, ['-e', 'for (let i = 1; i <= 1000; i++) console.log("line " + i)'], { cols: 80, rows: 24, cwd: process.cwd(), env: process.env });
const start = Date.now();
let out = '';
t.onData((d) => {
  out += d;
  if (/line 1000\r?\n/.test(out)) {
    console.log(`ConPTY alone: line 1000 after ${Date.now() - start} ms, ${out.length} characters`);
    process.exit(0);
  }
});
setTimeout(() => { console.log(`ConPTY alone: not done after 20 s, ${out.length} characters`); process.exit(1); }, 20000);
