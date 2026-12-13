param(
  [string]$ButtonText = '取消',
  [string]$Out = 'E:\BatchOfUpgrade\tmp\dialog_windows.txt'
)

# Answers a native confirmation dialog (class #32770) of the running app by
# clicking one of its buttons - the upgrade confirmation must NOT be accepted
# by the verification, only dismissed.

Add-Type @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class D {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, EnumProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessageW(IntPtr h, uint msg, IntPtr w, string l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessageW(IntPtr h, uint msg, IntPtr w, IntPtr l);

  public static IntPtr FindDialog() {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      var c = new StringBuilder(256); GetClassNameW(h, c, 256);
      if (c.ToString() == "#32770" && IsWindowVisible(h)) { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }

  public static List<IntPtr> Children(IntPtr parent) {
    var res = new List<IntPtr>();
    EnumChildWindows(parent, (h, l) => { res.Add(h); return true; }, IntPtr.Zero);
    return res;
  }

  public static string Cls(IntPtr h) {
    var c = new StringBuilder(256); GetClassNameW(h, c, 256); return c.ToString();
  }

  public static string Txt(IntPtr h) {
    var t = new StringBuilder(512); GetWindowTextW(h, t, 512); return t.ToString();
  }
}
"@

$h = [D]::FindDialog()
if ($h -eq [IntPtr]::Zero) { Write-Output 'NO_DIALOG'; exit 2 }

$lines = New-Object System.Collections.ArrayList
$button = [IntPtr]::Zero
foreach ($c in [D]::Children($h)) {
  $cls = [D]::Cls($c)
  $txt = [D]::Txt($c)
  [void]$lines.Add("$cls | $txt")
  if ($cls -eq 'Button' -and $txt -eq $ButtonText -and $button -eq [IntPtr]::Zero) { $button = $c }
}
[System.IO.File]::WriteAllLines($Out, $lines, (New-Object System.Text.UTF8Encoding($false)))
Write-Output ('CHILDREN=' + $lines.Count + ' button=' + $button)

if ($button -eq [IntPtr]::Zero) { Write-Output 'NO_BUTTON'; exit 3 }
# BM_CLICK - the click can be swallowed while the dialog is still opening, so
# it is repeated until the dialog is really gone (the judge would otherwise
# wait for a promise that never resolves).
for ($i = 0; $i -lt 12; $i++) {
  [D]::SendMessageW($button, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null
  Start-Sleep -Milliseconds 700
  if (-not [D]::IsWindowVisible($h)) { break }
}
Write-Output ('CLICKED:' + $ButtonText)
