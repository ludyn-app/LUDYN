# Runs one command on a Windows desktop of its own (for scripts/aside.mjs, which explains what it is for).
# Only what Windows has: CreateDesktop, a job object that ends everything in it, and CreateProcess.
#   -Command   the whole command line, UTF-16 in base64
#   -Folder    the folder it starts in
#   -Desktop   the desktop's name, a new one every time
#   -LimitMs   how long it may take
#   -Parent    the process that asked: when that one is gone, everything here ends too
# The exit code is the command's own; 124 when the time ran out, 125 when it could not be started.
param([string]$Command, [string]$Folder, [string]$Desktop, [int]$LimitMs, [int]$Parent)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System; using System.ComponentModel; using System.Runtime.InteropServices; using System.Text; using System.Threading;
public static class Aside {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Startup { public int cb; public string reserved, desktop, title; public int x, y, wide, high, xChars, yChars, fill, flags; public short show, more; public IntPtr moreData, input, output, error; }
  [StructLayout(LayoutKind.Sequential)] struct Started { public IntPtr process, thread; public int pid, tid; }
  [StructLayout(LayoutKind.Sequential)] struct Limits { public long processTime, jobTime; public uint flags; public UIntPtr minSet, maxSet; public uint active; public UIntPtr affinity; public uint priority, scheduling; public ulong io1, io2, io3, io4, io5, io6; public UIntPtr processMemory, jobMemory, peakProcess, peakJob; }
  [StructLayout(LayoutKind.Sequential)] struct Counts { public long user, kernel, periodUser, periodKernel; public uint faults, total, active, terminated; }
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateDesktop(string name, IntPtr device, IntPtr mode, int flags, uint access, IntPtr security);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr security, string name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref Limits limits, int size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int kind, out Counts counts, int size, IntPtr got);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll")] static extern bool TerminateJobObject(IntPtr job, uint code);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CreateProcess(string app, StringBuilder command, IntPtr a, IntPtr b, bool inherit, uint flags, IntPtr env, string folder, ref Startup startup, out Started started);
  [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr process, uint code);
  [DllImport("kernel32.dll")] static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern uint WaitForMultipleObjects(uint count, IntPtr[] handles, bool all, uint ms);
  [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process, out int code);
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int which);
  [DllImport("kernel32.dll")] static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  const int CouldNotStart = 125, TimeOut = 124;

  static int Failed(string what) { Console.Error.WriteLine("[aside] " + what + ": " + new Win32Exception(Marshal.GetLastWin32Error()).Message); return CouldNotStart; }
  static uint Active(IntPtr job) { Counts counts; return QueryInformationJobObject(job, 1, out counts, Marshal.SizeOf(typeof(Counts)), IntPtr.Zero) ? counts.active : 0; }

  public static int Run(string command, string folder, string desktop, int limitMs, int parent) {
    IntPtr asked = OpenProcess(0x100000, false, parent);
    if (asked == IntPtr.Zero) return Failed("the process that asked for this is gone");
    IntPtr place = CreateDesktop(desktop, IntPtr.Zero, IntPtr.Zero, 0, 0x10000000, IntPtr.Zero);
    if (place == IntPtr.Zero) return Failed("no desktop could be made");
    IntPtr job = CreateJobObject(IntPtr.Zero, null);
    var limits = new Limits(); limits.flags = 0x2000; // everything in it ends when its last handle closes, so also when this process is killed
    if (job == IntPtr.Zero || !SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(typeof(Limits)))) return Failed("no job could be made");
    var startup = new Startup(); startup.cb = Marshal.SizeOf(typeof(Startup)); startup.desktop = "winsta0\\" + desktop; startup.flags = 0x100;
    startup.input = GetStdHandle(-10); startup.output = GetStdHandle(-11); startup.error = GetStdHandle(-12);
    foreach (IntPtr one in new[] { startup.input, startup.output, startup.error }) SetHandleInformation(one, 1, 1);
    Started started;
    // Held still until it is in the job: nothing it starts can be outside.
    if (!CreateProcess(null, new StringBuilder(command), IntPtr.Zero, IntPtr.Zero, true, 0x08000004, IntPtr.Zero, folder, ref startup, out started)) return Failed("the command could not be started");
    if (!AssignProcessToJobObject(job, started.process)) { int failed = Failed("the command could not be put in the job"); TerminateProcess(started.process, 1); return failed; }
    ResumeThread(started.thread);
    uint ended = WaitForMultipleObjects(2, new[] { started.process, asked }, false, (uint)limitMs);
    int code;
    if (ended == 0) {
      GetExitCodeProcess(started.process, out code);
      // Helpers of a program that just closed need a moment; what is still there after it was left behind.
      for (int i = 0; i < 20 && Active(job) > 0; i++) Thread.Sleep(100);
      uint left = Active(job);
      if (left > 0) Console.Error.WriteLine("[aside] " + left + " process(es) were still running after the command ended, and are ended now");
    } else {
      code = TimeOut;
      if (ended == 0x102) Console.Error.WriteLine("[aside] timed out after " + limitMs / 1000 + " s: " + Active(job) + " process(es) are ended");
    }
    TerminateJobObject(job, 1);
    for (int i = 0; i < 100 && Active(job) > 0; i++) Thread.Sleep(100);
    if (Active(job) > 0) { Console.Error.WriteLine("[aside] " + Active(job) + " process(es) could not be ended"); if (code == 0) code = CouldNotStart; }
    CloseHandle(job); CloseDesktop(place);
    return code;
  }
}
'@
exit [Aside]::Run([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($Command)), $Folder, $Desktop, $LimitMs, $Parent)
