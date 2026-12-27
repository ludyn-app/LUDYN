import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { DEV_BUILD } from './dev-build.ts';

// For finding out where keys a CLI did not expect come from (waiting list, smoke-design 2.5): with LUDYN_LOG_INPUT=1
// (smokes set it), every write into a member's terminal is recorded with its time, the session, the member, where it
// came from and its bytes, in <home>/state/input-log.txt. Normally nothing is written: what the user types is private.
// For diagnosis only: it records every character typed (passwords included). Delete the file after use
// (docs/diagnostics.md). A formal build has none of this (dev-build.ts), so nobody can turn it on in a LUDYN given to
// others.

export type InputLog = (entry: { sessionId: string; memberId: string; source: string; data: string }) => void;

export function inputLog(home: string, env: NodeJS.ProcessEnv = process.env): InputLog {
  return DEV_BUILD && env['LUDYN_LOG_INPUT'] === '1' ? logTo(path.join(home, 'state', 'input-log.txt')) : () => {};
}

function logTo(file: string): InputLog {
  return ({ sessionId, memberId, source, data }) => {
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      const hex = Buffer.from(data, 'utf8').toString('hex').replace(/(..)/g, '$1 ').trim();
      appendFileSync(file, `${new Date().toISOString()} ${sessionId} ${memberId} ${source} ${hex}\n`);
    } catch {
      // A log that cannot be written must not stop the input.
    }
  };
}
