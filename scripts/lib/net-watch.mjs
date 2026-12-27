// Which hosts a running LUDYN connects to, seen from outside it, two ways at once: what Chromium says it resolved and
// connected to (its own network log: the windows and Electron's net), and what Windows says the processes of this LUDYN
// have open (netstat: also Node's connections in core). Only this computer's own loopback is left out. Names come from
// Windows' DNS cache; an address without one stays an address.
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { promisify } from 'node:util';

const run = promisify(execFile);
const out = async (file, args) => (await run(file, args, { windowsHide: true, maxBuffer: 32 * 1024 * 1024 }).catch(() => ({ stdout: '' }))).stdout;
const powershell = (script) => out('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]);
const loopback = (address) => /^(127\.|0\.0\.0\.0$|::1$|::$|::ffff:127\.|\*$|localhost$)/i.test(address);

export const netLogArgs = (file) => [`--log-net-log=${file}`, '--net-log-capture-mode=Default'];

/** Watches `pid` and everything it started until stop(), which gives [{ host, seen: ['chromium' | 'windows', …] }]. */
export function watchNetwork(pid, netLogFile) {
  const addresses = new Map();
  let family = new Set([pid]);
  let looks = 0;
  let over = false;
  // Windows gives a number out again, and a program goes on naming the parent it had long after that one ended: the user's
  // browser was once taken for a child of LUDYN that way. A child was made after its parent, and a number whose program
  // has changed is another program.
  const tree = async () => {
    const rows = (await powershell('Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.CreationDate.Ticks)" }')).trim().split(/\r?\n/).map((line) => line.split(' ').map(Number));
    const made = new Map(rows.map(([one, , at]) => [one, at]));
    const now = new Set([pid]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const [child, parent, at] of rows) if (now.has(parent) && !now.has(child) && at >= made.get(parent)) (now.add(child), (grew = true));
    }
    // One that has ended is kept until its number belongs to somebody else.
    family = new Set([...[...family].filter((one) => !made.has(one) || now.has(one)), ...now]);
  };
  const look = async () => {
    for (const line of (await out('netstat.exe', ['-ano'])).split(/\r?\n/)) {
      const [protocol, , remote, state, owner] = line.trim().split(/\s+/);
      if (protocol !== 'TCP' || !owner || state === 'LISTENING' || !family.has(Number(owner))) continue;
      const address = remote.replace(/:\d+$/, '').replace(/^\[|\]$/g, '').replace(/%.*$/, '');
      if (!loopback(address)) addresses.set(address, Number(owner));
    }
    looks += 1;
  };
  const trees = (async () => { while (!over) (await tree(), await new Promise((resolve) => setTimeout(resolve, 2000))); })();
  const lines = (async () => { while (!over) (await look(), await new Promise((resolve) => setTimeout(resolve, 150))); })();
  return {
    looks: () => looks,
    /** After LUDYN has closed (Chromium ends its log then). */
    async stop() {
      over = true;
      await Promise.all([trees, lines]);
      const hosts = new Map();
      const add = (host, from) => hosts.set(host, new Set([...(hosts.get(host) ?? []), from]));
      const names = new Map();
      for (const line of (await powershell('Get-DnsClientCache | ForEach-Object { "$($_.Data) $($_.Entry)" }')).split(/\r?\n/)) {
        const [data, entry] = line.trim().split(' ');
        if (data && entry) names.set(data, entry);
      }
      for (const address of addresses.keys()) add(names.get(address) ?? address, 'windows');
      if (!existsSync(netLogFile)) throw new Error('Chromium wrote no network log, so it is not known what the windows connected to.');
      const log = readFileSync(netLogFile, 'utf8');
      // Every address asked for and every name looked up.
      for (const [, url] of log.matchAll(/"url":"((?:https?|wss?):[^"]+)"/g)) {
        const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
        if (!loopback(host)) add(host, 'chromium');
      }
      for (const [, host] of log.matchAll(/"host":"(?:https?:\/\/)?\[?([^"\]/]+?)\]?(?::\d+)?"/g)) if (!loopback(host)) add(host, 'chromium');
      return [...hosts].map(([host, seen]) => ({ host, seen: [...seen].sort() })).sort((a, b) => a.host.localeCompare(b.host));
    },
  };
}
