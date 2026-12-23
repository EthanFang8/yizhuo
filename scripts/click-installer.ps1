# 像人一样一路点「下一步」装完，把每一页的字打出来。只在打包机上用。
param([string]$Exe, [string]$Shot)
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -ReferencedAssemblies System.Drawing @"
using System; using System.Text; using System.Drawing; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class Win {
  delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32")] static extern bool EnumWindows(Each cb, IntPtr l);
  [DllImport("user32")] static extern bool EnumChildWindows(IntPtr p, Each cb, IntPtr l);
  [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32")] static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32")] static extern IntPtr GetDlgItem(IntPtr h, int id);
  [DllImport("user32")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32")] static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f);
  [DllImport("user32")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, StringBuilder s);
  public struct RECT { public int L, T, R, B; }
  static string Text(IntPtr h) { var s = new StringBuilder(2000); SendMessage(h, 0x000D, (IntPtr)2000, s); return s.ToString(); }
  static string Class(IntPtr h) { var s = new StringBuilder(100); GetClassName(h, s, 100); return s.ToString(); }
  public static IntPtr[] Dialogs(uint pid) {
    var found = new List<IntPtr>();
    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); if (p == pid && IsWindowVisible(h) && Class(h) == "#32770") found.Add(h); return true; }, IntPtr.Zero);
    return found.ToArray();
  }
  public static string Page(IntPtr h) {
    var all = new List<string>();
    EnumChildWindows(h, (c, l) => { if (IsWindowVisible(c)) { var t = Text(c).Trim(); if (t != "") all.Add("[" + Class(c) + "] " + t.Replace("\r\n", " ")); } return true; }, IntPtr.Zero);
    return string.Join(" | ", all);
  }
  public static bool Next(IntPtr h) {
    var b = GetDlgItem(h, 1);
    return b != IntPtr.Zero && IsWindowEnabled(b) && PostMessage(h, 0x0111, (IntPtr)1, b);
  }
  public static void Save(IntPtr h, string path) {
    RECT r; GetWindowRect(h, out r);
    using (var b = new Bitmap(r.R - r.L, r.B - r.T)) using (var g = Graphics.FromImage(b)) {
      var dc = g.GetHdc(); PrintWindow(h, dc, 2); g.ReleaseHdc(dc); b.Save(path);
    }
  }
}
"@
$p = Start-Process $Exe -PassThru
$end = (Get-Date).AddSeconds(120)
$last = ""; $n = 0
while (-not $p.HasExited) {
  if ((Get-Date) -gt $end) { Write-Output "TIMEOUT"; $p.Kill(); exit 1 }
  Start-Sleep -Milliseconds 700
  $all = @([Win]::Dialogs($p.Id))
  # 多出来的小窗口是报错或提问，记下来就停
  if ($all.Count -gt 1) { foreach ($h in $all) { Write-Output "PAGE $([Win]::Page($h))" }; Write-Output "POPUP"; $p.Kill(); exit 1 }
  if ($all.Count -eq 0) { continue }
  $text = [Win]::Page($all[0])
  if ($text -ne $last) {
    $last = $text; $n++
    Write-Output "PAGE $text"
    if ($Shot) { [Win]::Save($all[0], "$Shot-$n.png") }
  }
  [void][Win]::Next($all[0])
}
Write-Output "EXIT $($p.ExitCode)"
