# One message box of one process (Electron's dialog.showMessageBox): reads it, takes its picture or presses a button in it.
# Only windows of the process ids given are looked at; nothing of another program is touched, read or photographed.
param([string]$Pids, [string]$Press = '', [string]$Shot = '')
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing
Add-Type @'
using System; using System.Runtime.InteropServices;
public class Win { [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f); [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l); [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out R r); public struct R { public int L, T, Rt, B; } }
'@
[void][Win]::SetProcessDPIAware()
$A = [Windows.Automation.AutomationElement]; $S = [Windows.Automation.TreeScope]
foreach ($id in $Pids.Split(',')) {
  $of = New-Object Windows.Automation.PropertyCondition($A::ProcessIdProperty, [int]$id)
  foreach ($w in $A::RootElement.FindAll($S::Children, $of)) {
    if ($w.Current.ClassName -ne '#32770') { continue }
    $buttons = $w.FindAll($S::Descendants, (New-Object Windows.Automation.PropertyCondition($A::ClassNameProperty, 'CCPushButton')))
    $names = @($buttons | ForEach-Object { $_.Current.Name })
    $texts = @($w.FindAll($S::Descendants, (New-Object Windows.Automation.PropertyCondition($A::ControlTypeProperty, [Windows.Automation.ControlType]::Text))) | ForEach-Object { $_.Current.Name })
    if ($Shot) {
      $h = [IntPtr]$w.Current.NativeWindowHandle; $r = New-Object Win+R; [void][Win]::GetWindowRect($h, [ref]$r)
      $b = New-Object Drawing.Bitmap(($r.Rt - $r.L), ($r.B - $r.T)); $g = [Drawing.Graphics]::FromImage($b); $dc = $g.GetHdc()
      [void][Win]::PrintWindow($h, $dc, 2); $g.ReleaseHdc($dc); $b.Save($Shot)
    }
    # TDM_CLICK_BUTTON: a click message to the button itself may be lost while the box is not the window in front.
    # Electron numbers its buttons from 100, in the order they were given.
    if ($Press) { foreach ($one in $buttons) { if ($one.Current.Name -eq $Press) { [void][Win]::PostMessage([IntPtr]$w.Current.NativeWindowHandle, 0x0466, [IntPtr](100 + [array]::IndexOf($names, $Press)), [IntPtr]::Zero) } } }
    ConvertTo-Json @{ buttons = $names; texts = $texts } -Compress
    exit 0
  }
}
exit 3
