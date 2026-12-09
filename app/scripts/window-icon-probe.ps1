# Extract the icon of a live window (Win32) and fingerprint its pixels.
#
# This is the real check for "the window really shows our icon": the HICON is
# read from the running window and its pixels are compared with the icon file.
# Nothing here trusts the code that set the icon.
#
# Usage: powershell.exe -NoProfile -ExecutionPolicy Bypass -File window-icon-probe.ps1 <processName> <pngFile>
# Output: one line "WINDOW_ICON {json}"
param(
    [Parameter(Mandatory = $true)][string]$ProcessName,
    [Parameter(Mandatory = $true)][string]$PngFile
)

$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

public static class WinIcon {
    [StructLayout(LayoutKind.Sequential)]
    public struct ICONINFO {
        public bool fIcon;
        public int xHotspot;
        public int yHotspot;
        public IntPtr hbmMask;
        public IntPtr hbmColor;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct BITMAPINFOHEADER {
        public uint biSize;
        public int biWidth;
        public int biHeight;
        public ushort biPlanes;
        public ushort biBitCount;
        public uint biCompression;
        public uint biSizeImage;
        public int biXPelsPerMeter;
        public int biYPelsPerMeter;
        public uint biClrUsed;
        public uint biClrImportant;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct BITMAPINFO {
        public BITMAPINFOHEADER bmiHeader;
        public uint bmiColors;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct BITMAP {
        public int bmType;
        public int bmWidth;
        public int bmHeight;
        public int bmWidthBytes;
        public short bmPlanes;
        public short bmBitsPixel;
        public IntPtr bmBits;
    }

    [DllImport("user32.dll", CharSet = CharSet.Auto)]
    public static extern IntPtr SendMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", CharSet = CharSet.Auto)]
    public static extern bool GetIconInfo(IntPtr hIcon, out ICONINFO piconinfo);

    [DllImport("user32.dll", CharSet = CharSet.Auto)]
    public static extern IntPtr GetDC(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Auto)]
    public static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);

    [DllImport("gdi32.dll", CharSet = CharSet.Auto)]
    public static extern int GetDIBits(IntPtr hdc, IntPtr hbm, uint start, int cLines, byte[] lpvBits, ref BITMAPINFO lpbmi, uint usage);

    [DllImport("gdi32.dll", CharSet = CharSet.Auto)]
    public static extern int GetObject(IntPtr hObject, int cb, ref BITMAP pv);

    [DllImport("gdi32.dll", CharSet = CharSet.Auto)]
    public static extern bool DeleteObject(IntPtr hObject);

    public const uint WM_GETICON = 0x007F;
    public const int ICON_BIG = 1;
    public const int ICON_SMALL = 0;

    // Read the pixels of an HICON into a 32bpp BGRA buffer.
    public static byte[] IconPixels(IntPtr hIcon, out int width, out int height) {
        width = 0; height = 0;
        if (hIcon == IntPtr.Zero) return null;
        ICONINFO info;
        if (!GetIconInfo(hIcon, out info)) return null;
        IntPtr hbm = info.hbmColor;
        if (hbm == IntPtr.Zero) return null;

        // The DIB section of the icon carries the real size.
        BITMAP bmp = new BITMAP();
        if (GetObject(hbm, Marshal.SizeOf(bmp), ref bmp) == 0) return null;
        width = bmp.bmWidth;
        height = Math.Abs(bmp.bmHeight);
        if (width <= 0 || height <= 0) return null;

        BITMAPINFO bmi = new BITMAPINFO();
        bmi.bmiHeader.biSize = 40;
        bmi.bmiHeader.biWidth = width;
        bmi.bmiHeader.biHeight = height;   // positive = bottom-up
        bmi.bmiHeader.biPlanes = 1;
        bmi.bmiHeader.biBitCount = 32;
        bmi.bmiHeader.biCompression = 0;

        byte[] buffer = new byte[width * height * 4];
        IntPtr dc = GetDC(IntPtr.Zero);
        int lines = GetDIBits(dc, hbm, 0, height, buffer, ref bmi, 0);
        ReleaseDC(IntPtr.Zero, dc);
        if (lines <= 0) return null;
        return buffer;
    }
}
'@ -ReferencedAssemblies System.Drawing

# ---------------------------------------------------------------- find the window
$proc = Get-Process -Name $ProcessName -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } |
    Select-Object -First 1

if (-not $proc) {
    Write-Output ('WINDOW_ICON ' + (@{ found = $false; error = 'no window found for process ' + $ProcessName } | ConvertTo-Json -Compress))
    exit 0
}

$hwnd = $proc.MainWindowHandle
$hIcon = [WinIcon]::SendMessage($hwnd, [WinIcon]::WM_GETICON, [IntPtr][WinIcon]::ICON_BIG, [IntPtr]::Zero)
if ($hIcon -eq [IntPtr]::Zero) {
    # fall back to the class icon
    $hIcon = [WinIcon]::SendMessage($hwnd, [WinIcon]::WM_GETICON, [IntPtr][WinIcon]::ICON_SMALL, [IntPtr]::Zero)
}

$w = 0; $h = 0
$pixels = [WinIcon]::IconPixels($hIcon, [ref]$w, [ref]$h)

if (-not $pixels) {
    Write-Output ('WINDOW_ICON ' + (@{ found = $false; error = 'the window has no readable icon' } | ConvertTo-Json -Compress))
    exit 0
}

# ---------------------------------------------------------------- fingerprint
# The probe only reports the raw pixels; the fingerprint is computed in node
# (so both sides - the live window and the PNG we shipped - use exactly the
# same code).
$result = @{
    found = $true
    width = $w
    height = $h
    # GetDIBits returns bottom-up rows.
    pixels = [Convert]::ToBase64String($pixels)
    pid = $proc.Id
}
Write-Output ('WINDOW_ICON ' + ($result | ConvertTo-Json -Compress -Depth 4))
