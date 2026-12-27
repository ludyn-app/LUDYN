// Is another Electron test running? Two Electron tests at once take the foreground from each other and minimize each
// other's windows. Before a smoke or smoke-all nothing else may be running from a LUDYN checkout: the main checkout, a
// worktree or a test copy. Those all run node_modules\electron\dist\electron.exe; an installed LUDYN or another
// Electron app has its own exe name and is not counted. The browser smoke's own Chrome or Edge
// (smoke-ext-in-browser.mjs: a window too) counts as well: it is the one started with a temporary profile named
// ludyn-ext-browser-…; the user's own Chrome and Edge are not counted.
//   node scripts/electron-busy.mjs           lists them; exit 1 when there are any
//   node scripts/electron-busy.mjs --wait    waits until there are none (checks every 30 s)
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

/**
 * Every electron.exe started from some node_modules\electron\dist, and every Chrome or Edge the browser smoke started
 * (its profile folder in the command line), with its pid and path.
 */
export function electronTests() {
  const script = "Get-CimInstance Win32_Process -Filter \"Name='electron.exe' OR Name='chrome.exe' OR Name='msedge.exe'\" | ForEach-Object { \"$($_.ProcessId)`t$($_.ExecutablePath)`t$([int]($_.Name -ne 'electron.exe' -and $_.CommandLine -like '*ludyn-ext-browser-*'))\" }";
  const result = spawnSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8', timeout: 20_000 });
  return (result.stdout ?? '')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [pid, exe = '', smokeBrowser = '0'] = line.split('\t');
      return { pid: Number(pid), exe, smokeBrowser: smokeBrowser.trim() === '1' };
    })
    .filter((one) => one.smokeBrowser || /[\\/]node_modules[\\/](?:electron[\\/]dist|\.ludyn-electron[\\/][^\\/]+)[\\/]electron\.exe$/i.test(one.exe))
    .map(({ pid, exe }) => ({ pid, exe }));
}

/** Waits until no Electron test is running; says once what it is waiting for. */
export async function waitForNoElectronTests(say = console.log) {
  let told = false;
  for (;;) {
    const running = electronTests();
    if (running.length === 0) return;
    if (!told) {
      say(`Waiting: another Electron test is running (${running.length} electron.exe, e.g. ${running[0].exe}). Checking every 30 s.`);
      told = true;
    }
    await sleep(30_000);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.includes('--wait')) {
    await waitForNoElectronTests();
    console.log('No other Electron test is running.');
  } else {
    const running = electronTests();
    for (const one of running) console.log(`${one.pid}\t${one.exe}`);
    console.log(running.length ? `${running.length} electron.exe from a LUDYN checkout (or the browser smoke's Chrome/Edge): wait until they end.` : 'No other Electron test is running.');
    process.exitCode = running.length ? 1 : 0;
  }
}
