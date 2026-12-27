// A stand-in development server for the run sheet entry tests. Run by LUDYN through cmd.exe, so the tree is three
// deep: cmd → this node → a child node that listens on a port. Writes { cmd, parent, child, port } as JSON to the
// file given as the first argument, then prints "LISTENING <port>" and keeps running until it is ended from
// outside.
//   node tests/fixtures/dev-server.mjs <report-file>
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const report = process.argv[2];
if (process.argv[3] === 'child') {
  const net = await import('node:net');
  const server = net.createServer((socket) => socket.end('hello\n'));
  server.listen(0, '127.0.0.1', () => {
    process.send?.({ port: server.address().port });
  });
} else {
  const child = spawn(process.execPath, [import.meta.filename, report, 'child'], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true });
  child.on('message', ({ port }) => {
    writeFileSync(report, JSON.stringify({ cmd: process.ppid, parent: process.pid, child: child.pid, port }));
    console.log(`LISTENING ${port}`);
  });
  setInterval(() => {}, 1000);
}
