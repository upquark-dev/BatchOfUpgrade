param(
  [string]$Title = '',
  [string]$Out = 'E:\BatchOfUpgrade\tmp\dialog_text.txt'
)

# Reads the TEXT of a native dialog (class #32770).
#
# The children of a modern Windows message box (a TaskDialog) are DirectUI
# controls - their text is NOT in the child windows, so EnumChildWindows finds
# empty strings. UI Automation is the way to read it: every text element
# carries its content in its Name.
#
# The window is found with Win32 (EnumWindows) and then read with
# AutomationElement.FromHandle: the enumeration of the UIA root does NOT show
# a TaskDialog, the handle does.

Add-Type @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class T {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);

  public static List<IntPtr> Dialogs() {
    var res = new List<IntPtr>();
    EnumWindows((h, l) => {
      var c = new StringBuilder(256); GetClassNameW(h, c, 256);
      if (c.ToString() == "#32770" && IsWindowVisible(h)) res.Add(h);
      return true;
    }, IntPtr.Zero);
    return res;
  }

  public static string Title(IntPtr h) {
    var t = new StringBuilder(512); GetWindowTextW(h, t, 512); return t.ToString();
  }
}
"@

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$lines = New-Object System.Collections.ArrayList
$dialogs = 0
foreach ($h in [T]::Dialogs()) {
  $title = [T]::Title($h)
  if ($Title -and ($title -notlike "*$Title*")) { continue }
  $dialogs += 1
  [void]$lines.Add("DIALOG|$title")
  try {
    $el = [System.Windows.Automation.AutomationElement]::FromHandle($h)
    $all = $el.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    foreach ($c in $all) {
      $text = $c.Current.Name
      if ($text) {
        [void]$lines.Add(('{0}|{1}' -f $c.Current.ControlType.ProgrammaticName, $text))
      }
    }
  } catch {
    [void]$lines.Add("ERROR|$($_.Exception.Message)")
  }
}
[System.IO.File]::WriteAllLines($Out, $lines, (New-Object System.Text.UTF8Encoding($false)))
Write-Output ('LINES=' + $lines.Count + ' DIALOGS=' + $dialogs)
if ($dialogs -eq 0) { exit 2 }
