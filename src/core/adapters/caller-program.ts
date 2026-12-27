import { execFile } from 'node:child_process';
import path from 'node:path';

// Which program is at the other end of a connection on this computer, and whether another program started it. Windows
// itself says both: the owner of the connection's port, and each program's parent. Used where something another program of
// the same Windows account can read (a file) is not enough to say who is asking (agy's seats).

const CHECK_MS = 20_000;
const system32 = (): string => path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32');

const run = (file: string, args: string[]): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: CHECK_MS, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });

/** The process ID that owns the near end of a connection from `port` to `ours`, both on 127.0.0.1, in netstat's list. */
export function ownerIn(list: string, port: number, ours: number): number | null {
  for (const line of list.split('\n')) {
    const [, near, far, , pid] = line.trim().split(/\s+/);
    if (near === `127.0.0.1:${port}` && far === `127.0.0.1:${ours}` && /^[1-9]\d*$/.test(pid ?? '')) return Number(pid);
  }
  return null;
}

/**
 * Whether the program that holds the connection is `ancestor`, or was started by it, however many steps down. A parent
 * younger than its child is another program that was given the old one's number. Anything that cannot be told is a no.
 */
export async function startedBy(ancestor: number, port: number | undefined, ours: number | undefined): Promise<boolean> {
  if (process.platform !== 'win32' || !port || !ours || !Number.isInteger(ancestor)) return false;
  try {
    const caller = ownerIn(await run(path.join(system32(), 'netstat.exe'), ['-ano', '-p', 'TCP']), port, ours);
    if (caller === null) return false;
    const program = [
      "$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$all=@{}",
      // Dates come as text that sorts by time.
      "([wmisearcher]'select ProcessId,ParentProcessId,CreationDate from Win32_Process').Get()|%{$all[[int]$_.ProcessId]=$_}",
      `$p=$all[${caller}]`,
      'for($n=0;$p -and $n -lt 32;$n++){',
      `if([int]$p.ProcessId -eq ${ancestor}){'yes';exit}`,
      '$up=$all[[int]$p.ParentProcessId]',
      'if(-not $up -or -not $up.CreationDate -or -not $p.CreationDate -or $up.CreationDate -gt $p.CreationDate){exit}',
      '$p=$up}',
    ].join('\n');
    const answer = await run(path.join(system32(), 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(program, 'utf16le').toString('base64')]);
    return answer.trim() === 'yes';
  } catch {
    return false;
  }
}
