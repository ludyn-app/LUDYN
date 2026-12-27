// Starts a test core, stops it, and leaves the process to end by itself (tests/core/core-stop-exit.test.ts). Prints
// what is still holding the process right after core.stop and when it ended, as one JSON line each.
import { startTestCore } from '../core/helpers.ts';

const core = await startTestCore();
await core.stop();
const stoppedAt = Date.now();
// Ours: stdin/stdout/stderr of this process. Anything else (a timer, a socket, a child) is core's.
console.log(JSON.stringify({ left: process.getActiveResourcesInfo() }));
process.on('exit', () => console.log(JSON.stringify({ exitedAfterMs: Date.now() - stoppedAt })));
