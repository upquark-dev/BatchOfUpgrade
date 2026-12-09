param(
  [string]$ProcessName = 'BatchOfUpgrade',
  [string]$Action = 'list',       # list | esc | type
  [string]$Text = '',
  [string]$Out = 'E:\BatchOfUpgrade\tmp\dialog_windows.txt'
)

Add-Type @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class W {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  public static List<string> List(uint want) {
    var res = new List<string>();
    EnumWindows((h, l) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (pid == want) {
        var t = new StringBuilder(512); GetWindowTextW(h, t, 512);
        var c = new StringBuilder(256); GetClassNameW(h, c, 256);
        res.Add(h.ToInt64() + "|" + c.ToString() + "|" + t.ToString() + "|" + (IsWindowVisible(h) ? "visible" : "hidden"));
      }
      return true;
    }, IntPtr.Zero);
    return res;
  }
}
"@

$procs = @(Get-Process $ProcessName -ErrorAction SilentlyContinue)
$lines = New-Object System.Collections.ArrayList
if ($procs.Count -eq 0) {
  [void]$lines.Add('NO_PROC')
} else {
  foreach ($proc in $procs) {
    foreach ($w in [W]::List([uint32]$proc.Id)) {
      [void]$lines.Add(('pid=' + $proc.Id + '|' + $w))
    }
  }
}
[System.IO.File]::WriteAllLines($Out, $lines, (New-Object System.Text.UTF8Encoding($false)))
Write-Output ('WROTE ' + $Out + ' lines=' + $lines.Count)

if ($Action -eq 'esc' -or $Action -eq 'close' -or $Action -eq 'type') {
  # The native save dialog is a classic Win32 common dialog: class #32770.
  $target = [IntPtr]::Zero
  foreach ($proc in $procs) {
    foreach ($w in [W]::List([uint32]$proc.Id)) {
      $parts = $w.Split('|')
      if ($parts.Count -ge 4 -and $parts[1] -eq '#32770' -and $parts[3] -eq 'visible') {
        $target = [IntPtr][int64]$parts[0]
      }
    }
  }
  if ($target -eq [IntPtr]::Zero) { Write-Output 'NO_DIALOG'; exit 2 }
  if ($Action -eq 'close') {
    # WM_CLOSE -> the dialog reports "canceled"
    [W]::PostMessage($target, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null
    Write-Output 'CLOSED'
    exit 0
  }
  $shell = New-Object -ComObject WScript.Shell
  # AppActivate by window title is more reliable than SetForegroundWindow.
  $null = $shell.AppActivate('选择保存位置')
  Start-Sleep -Milliseconds 600
  if ($Action -eq 'esc') {
    $shell.SendKeys('{ESC}')
  } else {
    $shell.SendKeys($Text)
    Start-Sleep -Milliseconds 400
    $shell.SendKeys('{ENTER}')
  }
  Write-Output 'KEYS_SENT'
}
