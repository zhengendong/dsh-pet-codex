# Clear window styles that make Windows 11 draw its light-blue chrome:
# minimize/maximize/system-menu bits, plus activation-highlight suppression.
param([int]$Hwnd)
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class Win32Style2 {
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int nIndex);
  [DllImport("user32.dll")] public static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);
}
"@
$GWL_STYLE = -16
$GWL_EXSTYLE = -20
$WS_MINIMIZEBOX = 0x00020000
$WS_MAXIMIZEBOX = 0x00010000
$WS_SYSMENU = 0x00080000
$WS_EX_NOACTIVATE = 0x08000000
# NOTE: no WS_EX_TRANSPARENT — it makes the window click-through and kills
# dragging. NOACTIVATE alone suppresses focus highlight without losing input.
$mask = -bnot ($WS_MINIMIZEBOX -bor $WS_MAXIMIZEBOX -bor $WS_SYSMENU)
$h = [IntPtr]$Hwnd
$style = [Win32Style2]::GetWindowLong($h, $GWL_STYLE)
$newStyle = $style -band $mask
[Win32Style2]::SetWindowLong($h, $GWL_STYLE, $newStyle) | Out-Null
$ex = [Win32Style2]::GetWindowLong($h, $GWL_EXSTYLE)
$newEx = $ex -bor $WS_EX_NOACTIVATE
[Win32Style2]::SetWindowLong($h, $GWL_EXSTYLE, $newEx) | Out-Null
Write-Output ("style: 0x{0:X8} -> 0x{1:X8}, ex: 0x{2:X8} -> 0x{3:X8}" -f $style, $newStyle, $ex, $newEx)
