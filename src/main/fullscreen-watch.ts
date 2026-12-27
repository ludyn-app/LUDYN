import { spawn, type ChildProcess } from 'node:child_process';
import { endTree } from '../core/process-tree.ts';

// Whether the window in front fills its whole screen (a film, a presentation, a game), for the desk pet, which hides
// then. One replaceable layer: the rest of LUDYN only sees `FullscreenWatch`, so the way of finding out can change (a
// system call through a library, say) without touching it. The first way (no new dependency): one long-lived PowerShell
// child that asks Windows every two seconds and writes a line only when the answer changes. It ends by itself when
// LUDYN's process is gone, and LUDYN ends only that child.

export interface FullscreenWatch {
  /** Starts watching; `onChange` is called with every new answer (the first one included). */
  start(onChange: (full: boolean) => void): void;
  /** Stops watching and ends what it started. */
  stop(): void;
  /** The last answer (false before the first one). */
  readonly full: boolean;
}

export interface PowerShellWatchOptions {
  /** How often Windows is asked (default 2000 ms). */
  intervalMs?: number;
  /** For measurements only: look at this window instead of the one in front. */
  windowHandle?: bigint;
  /** For measurements only: the child's process id, once started. */
  onStarted?(pid: number): void;
}

/**
 * The script, with the numbers filled in. "full" when Windows says a full-screen program or presentation is on
 * (SHQueryUserNotificationState: busy, Direct3D full screen, presentation mode), or when the window looked at covers
 * the whole monitor it is on (the desktop and the taskbar do not count).
 */
export function watchScript(parentPid: number, intervalMs: number, windowHandle: bigint = 0n): string {
  return `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class LudynFullscreen {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public int dwFlags; }
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr window);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out RECT rect);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr window, int flags);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFO info);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int size);
  [DllImport("shell32.dll")] static extern int SHQueryUserNotificationState(out int state);
  public static string Check(long handle) {
    if (handle == 0) {
      int state;
      if (SHQueryUserNotificationState(out state) == 0 && (state == 2 || state == 3 || state == 4)) return "full system-state-" + state;
    }
    IntPtr window = handle == 0 ? GetForegroundWindow() : new IntPtr(handle);
    if (window == IntPtr.Zero) return "not no-window";
    StringBuilder name = new StringBuilder(64);
    GetClassName(window, name, 64);
    string kind = name.ToString();
    if (kind == "Progman" || kind == "WorkerW" || kind == "Shell_TrayWnd") return "not desktop";
    // A maximised window can cover the screen too (with the taskbar hidden), but it is not full screen.
    if (IsZoomed(window)) return "not maximised";
    RECT rect;
    if (!GetWindowRect(window, out rect)) return "not gone";
    MONITORINFO info = new MONITORINFO();
    info.cbSize = Marshal.SizeOf(info);
    if (!GetMonitorInfo(MonitorFromWindow(window, 2), ref info)) return "not no-monitor";
    RECT screen = info.rcMonitor;
    return rect.Left <= screen.Left && rect.Top <= screen.Top && rect.Right >= screen.Right && rect.Bottom >= screen.Bottom ? "full covers-screen" : "not smaller";
  }
}
"@
$last = ''
while ($true) {
  try { [void][System.Diagnostics.Process]::GetProcessById(${parentPid}) } catch { exit }
  $now = [LudynFullscreen]::Check(${windowHandle.toString()})
  if ($now -ne $last) { [Console]::Out.WriteLine($now); [Console]::Out.Flush(); $last = $now }
  Start-Sleep -Milliseconds ${intervalMs}
}
`;
}

export class PowerShellFullscreenWatch implements FullscreenWatch {
  #options: PowerShellWatchOptions;
  #child: ChildProcess | null = null;
  #full = false;
  #answered = false;
  #reason = '';

  constructor(options: PowerShellWatchOptions = {}) {
    this.#options = options;
  }

  get full(): boolean {
    return this.#full;
  }

  /** Why the last answer was given (system-state-N, covers-screen, maximised, smaller, desktop…): for measurements. */
  get reason(): string {
    return this.#reason;
  }

  start(onChange: (full: boolean) => void): void {
    if (this.#child) return;
    const script = watchScript(process.pid, this.#options.intervalMs ?? 2000, this.#options.windowHandle ?? 0n);
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    this.#child = child;
    if (child.pid !== undefined) this.#options.onStarted?.(child.pid);
    let pending = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      pending += chunk;
      let end = pending.indexOf('\n');
      while (end >= 0) {
        const line = pending.slice(0, end).trim();
        pending = pending.slice(end + 1);
        const [answer, reason = ''] = line.split(' ');
        if (answer === 'full' || answer === 'not') {
          // The reason is only for measurements and logs; a change of reason alone is not a change.
          this.#reason = reason;
          const full = answer === 'full';
          if (full !== this.#full || !this.#answered) {
            this.#answered = true;
            this.#full = full;
            onChange(full);
          }
        }
        end = pending.indexOf('\n');
      }
    });
    const gone = () => {
      if (this.#child !== child) return;
      this.#child = null;
      // Without an answer the pet shows: hiding it for good on a failure would be worse.
      if (this.#full) {
        this.#full = false;
        onChange(false);
      }
    };
    child.on('exit', gone);
    child.on('error', gone);
  }

  stop(): void {
    const child = this.#child;
    this.#child = null;
    if (child && child.exitCode === null) endTree(child.pid);
  }
}
