<#
.SYNOPSIS
  Screenshot of the app window (or a crop of it) with color statistics and a hash. v3 (ADR 0018).
.DESCRIPTION
  Finds the visible top-level window of class "Tauri Window" owned by the app process
  (Get-Process MainWindowHandle is the hidden "Tao Thread Event Target" window, lesson 2026-11-28),
  copies its client rect with PrintWindow (flags 2|1) or brings it forward for CopyFromScreen,
  crops, saves a PNG and prints one JSON line:
  {width,height,nearBlackPct,accentPct,otherHuePct,cyanPct,hash,out}
  All percentages are of the cropped pixels. HSV definitions (hue in degrees, S and V in 0..1):
    nearBlack = max channel <= 24
    accent    = hue >= 345 or <= 15, S >= 0.45, V >= 0.20
    otherHue  = S >= 0.35, V >= 0.25, hue outside 330..30
    cyan      = hue 170..200, S >= 0.35, V >= 0.5
    hash      = SHA-256 of the cropped pixel bytes (BGRA)
.PARAMETER Name
  Process name of the app (default agent-office).
.PARAMETER ProcessId
  Use this process id instead of looking it up by name.
.PARAMETER Crop
  "x,y,w,h" in client-area pixels. Omit it for the whole client area. The F3 line `stage` prints the canvas crop.
.PARAMETER Size
  "WxH" in logical client-area pixels. Omit it to keep the current window size.
.PARAMETER Out
  PNG path (default: capture-<yyyyMMdd-HHmmss>.png in the current folder).
.PARAMETER Compare
  PNG of an earlier capture of the same crop. Counts the pixels where any of B, G or R differs and adds
  `changedPx` and `compare` (the reference path) to the JSON; a different size throws. Only printed when asked for.
.PARAMETER DiffOut
  With -Compare, writes the change mask: changed pixels white, the rest grey at 25 % of their brightness.
.PARAMETER PrintWindow
  Use PrintWindow (flags 2|1) instead of CopyFromScreen, so the window can be covered or behind another one.
.EXAMPLE
  pwsh scripts/capture-window.ps1 -Name agent-office -Crop 200,60,700,500 -Out stage.png
.EXAMPLE
  pwsh scripts/capture-window.ps1 -ProcessId 12345 -Size 1200x760 -PrintWindow -Out dashboard.png
#>
param(
  [string]$Name = "agent-office",
  [ValidateRange(1, 2147483647)][int]$ProcessId,
  [string]$Crop,
  [ValidatePattern('^[1-9][0-9]*[xX][1-9][0-9]*$')][string]$Size,
  [string]$Out,
  [string]$Compare,
  [string]$DiffOut,
  [switch]$PrintWindow
)

$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Drawing
$captureSource = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Drawing;
using System.Drawing.Imaging;
using System.Security.Cryptography;

public static class AoCapture {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll", SetLastError = true)] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll", SetLastError = true)]
  static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int height, uint flags);

  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }

  /** Visible windows of class "Tauri Window" owned by one of the process ids. */
  public static IntPtr Find(HashSet<uint> pids) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (!pids.Contains(pid) || !IsWindowVisible(h)) return true;
      StringBuilder cls = new StringBuilder(256);
      GetClassName(h, cls, 256);
      if (cls.ToString() == "Tauri Window") { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }

  public static void SetLogicalClient(IntPtr h, int width, int height) {
    // Per-monitor aware coordinates keep non-client borders and DPI in the same pixel units.
    IntPtr previousDpi = SetThreadDpiAwarenessContext(new IntPtr(-4));
    try {
      RECT outer, inner;
      if (!GetWindowRect(h, out outer) || !GetClientRect(h, out inner))
        throw new InvalidOperationException("Could not read the Tauri window size.");
      uint dpi = GetDpiForWindow(h);
      if (dpi == 0) throw new InvalidOperationException("Could not read the Tauri window DPI.");
      int w = checked((int)Math.Round(width * (dpi / 96.0), MidpointRounding.AwayFromZero)
        + (outer.Right - outer.Left) - (inner.Right - inner.Left));
      int ht = checked((int)Math.Round(height * (dpi / 96.0), MidpointRounding.AwayFromZero)
        + (outer.Bottom - outer.Top) - (inner.Bottom - inner.Top));
      const uint noMoveOrActivate = 0x0016; // SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE
      if (!SetWindowPos(h, IntPtr.Zero, 0, 0, w, ht, noMoveOrActivate))
        throw new InvalidOperationException("SetWindowPos failed: " + Marshal.GetLastWin32Error());
    } finally {
      if (previousDpi != IntPtr.Zero) SetThreadDpiAwarenessContext(previousDpi);
    }
  }

  public static Bitmap Grab(IntPtr h, bool print) {
    RECT r; GetClientRect(h, out r);
    int w = r.Right - r.Left, ht = r.Bottom - r.Top;
    Bitmap bmp = new Bitmap(w, ht, PixelFormat.Format32bppArgb);
    using (Graphics g = Graphics.FromImage(bmp)) {
      if (print) {
        IntPtr dc = g.GetHdc();
        try { PrintWindow(h, dc, 3); } finally { g.ReleaseHdc(dc); }
      } else {
        POINT p = new POINT(); ClientToScreen(h, ref p);
        g.CopyFromScreen(p.X, p.Y, 0, 0, new Size(w, ht), CopyPixelOperation.SourceCopy);
      }
    }
    return bmp;
  }

  /** Pixels where B, G or R differ; with `mask` the change mask (white = changed, rest grey at 25 %). */
  public static long Diff(Bitmap a, Bitmap b, Bitmap mask) {
    if (a.Width != b.Width || a.Height != b.Height)
      throw new InvalidOperationException("Compare: sizes differ (" + a.Width + "x" + a.Height + " against " + b.Width + "x" + b.Height + ").");
    if (object.ReferenceEquals(a, b)) b = (Bitmap)a.Clone();
    int w = a.Width, h = a.Height;
    Rectangle all = new Rectangle(0, 0, w, h);
    BitmapData da = a.LockBits(all, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
    BitmapData db = b.LockBits(all, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
    byte[] pa = new byte[Math.Abs(da.Stride) * h], pb = new byte[pa.Length];
    Marshal.Copy(da.Scan0, pa, 0, pa.Length); Marshal.Copy(db.Scan0, pb, 0, pb.Length);
    a.UnlockBits(da); b.UnlockBits(db);
    byte[] pm = new byte[pa.Length];
    long changed = 0;
    for (int y = 0; y < h; y++) {
      for (int x = 0; x < w; x++) {
        int i = y * da.Stride + x * 4;
        bool diff = pa[i] != pb[i] || pa[i + 1] != pb[i + 1] || pa[i + 2] != pb[i + 2];
        byte v = diff ? (byte)255 : (byte)((pa[i] + pa[i + 1] + pa[i + 2]) / 3 / 4);
        pm[i] = v; pm[i + 1] = v; pm[i + 2] = v; pm[i + 3] = 255;
        if (diff) changed++;
      }
    }
    if (mask != null) {
      BitmapData dm = mask.LockBits(all, ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
      Marshal.Copy(pm, 0, dm.Scan0, pm.Length);
      mask.UnlockBits(dm);
    }
    return changed;
  }

  public static string Stats(Bitmap bmp, out double nearBlack, out double accent, out double other, out double cyan, out string hash) {
    int w = bmp.Width, h = bmp.Height;
    BitmapData d = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
    byte[] buf = new byte[Math.Abs(d.Stride) * h];
    Marshal.Copy(d.Scan0, buf, 0, buf.Length);
    bmp.UnlockBits(d);
    long nb = 0, ac = 0, ot = 0, cy = 0;
    for (int y = 0; y < h; y++) {
      int row = y * d.Stride;
      for (int x = 0; x < w; x++) {
        int i = row + x * 4;
        double b = buf[i] / 255.0, g = buf[i + 1] / 255.0, r = buf[i + 2] / 255.0;
        double max = Math.Max(r, Math.Max(g, b)), min = Math.Min(r, Math.Min(g, b)), delta = max - min;
        if (buf[i] <= 24 && buf[i + 1] <= 24 && buf[i + 2] <= 24) nb++;
        double s = max <= 0 ? 0 : delta / max, v = max, hue = 0;
        if (delta > 0) {
          if (max == r) hue = 60 * (((g - b) / delta) % 6);
          else if (max == g) hue = 60 * (((b - r) / delta) + 2);
          else hue = 60 * (((r - g) / delta) + 4);
          if (hue < 0) hue += 360;
        }
        if ((hue >= 345 || hue <= 15) && s >= 0.45 && v >= 0.20) ac++;
        bool reddish = hue >= 330 || hue <= 30;
        if (s >= 0.35 && v >= 0.25 && !reddish) ot++;
        if (hue >= 170 && hue <= 200 && s >= 0.35 && v >= 0.5) cy++;
      }
    }
    double n = (double)w * h;
    nearBlack = 100.0 * nb / n; accent = 100.0 * ac / n; other = 100.0 * ot / n; cyan = 100.0 * cy / n;
    using (SHA256 sha = SHA256.Create()) {
      hash = BitConverter.ToString(sha.ComputeHash(buf)).Replace("-", "").ToLowerInvariant();
    }
    return hash;
  }
}
'@
$references = @("System.Drawing")
if ($PSVersionTable.PSEdition -eq "Core") {
  $references += "System.Collections", "System.Drawing.Primitives", "System.Security.Cryptography", [System.Drawing.Bitmap].Assembly.Location
  $references += @(Get-ChildItem -LiteralPath $PSHOME -Filter "System.Private.Windows*.dll" | ForEach-Object FullName)
}
Add-Type -TypeDefinition $captureSource -ReferencedAssemblies $references

[void][AoCapture]::SetProcessDPIAware()

$pids = [System.Collections.Generic.HashSet[uint32]]::new()
if ($ProcessId) {
  [void]$pids.Add([uint32]$ProcessId)
} else {
  foreach ($p in Get-Process -Name $Name -ErrorAction SilentlyContinue) { [void]$pids.Add([uint32]$p.Id) }
}
if ($pids.Count -eq 0) { throw "No process named '$Name' (use -ProcessId or start the app)." }
if ($Size -and $pids.Count -gt 1) { throw "Use -ProcessId with -Size when multiple instances are running." }

$hwnd = [AoCapture]::Find($pids)
if ($hwnd -eq [IntPtr]::Zero) { throw "No visible 'Tauri Window' for the process. Is the window minimized to the tray?" }
if ([AoCapture]::IsIconic($hwnd) -or ($Size -and [AoCapture]::IsZoomed($hwnd))) {
  [void][AoCapture]::ShowWindow($hwnd, 9)
}
if ($Size) {
  $width, $height = $Size -split 'x'
  [AoCapture]::SetLogicalClient($hwnd, [int]$width, [int]$height)
}
if (!$PrintWindow) { [void][AoCapture]::SetForegroundWindow($hwnd) }
Start-Sleep -Milliseconds 300

$full = [AoCapture]::Grab($hwnd, [bool]$PrintWindow)
$bmp = $full
if ($Crop) {
  $c = $Crop.Split(",") | ForEach-Object { [int]$_.Trim() }
  if ($c.Count -ne 4) { throw "-Crop must be x,y,w,h" }
  $x = [Math]::Max(0, $c[0]); $y = [Math]::Max(0, $c[1])
  $w = [Math]::Min($c[2], $full.Width - $x); $h = [Math]::Min($c[3], $full.Height - $y)
  if ($w -le 0 -or $h -le 0) { throw "-Crop is outside the client area ($($full.Width)x$($full.Height))." }
  $bmp = $full.Clone([System.Drawing.Rectangle]::new($x, $y, $w, $h), $full.PixelFormat)
}

if (-not $Out) { $Out = "capture-" + (Get-Date -Format "yyyyMMdd-HHmmss") + ".png" }
$outPath = [System.IO.Path]::GetFullPath($Out)
$bmp.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)

[double]$nb = 0; [double]$ac = 0; [double]$ot = 0; [double]$cy = 0; [string]$hash = ""
[void][AoCapture]::Stats($bmp, [ref]$nb, [ref]$ac, [ref]$ot, [ref]$cy, [ref]$hash)

$compareResult = $null
if ($Compare) {
  $reference = [System.Drawing.Bitmap]::new([System.IO.Path]::GetFullPath($Compare))
  $mask = $null
  if ($DiffOut) { $mask = [System.Drawing.Bitmap]::new($bmp.Width, $bmp.Height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb) }
  $changed = [AoCapture]::Diff($bmp, $reference, $mask)
  if ($mask) { $mask.Save([System.IO.Path]::GetFullPath($DiffOut), [System.Drawing.Imaging.ImageFormat]::Png) }
  $compareResult = [ordered]@{ changedPx = $changed; compare = [System.IO.Path]::GetFullPath($Compare) }
}

$result = [ordered]@{
  width = $bmp.Width
  height = $bmp.Height
  nearBlackPct = [Math]::Round($nb, 3)
  accentPct = [Math]::Round($ac, 3)
  otherHuePct = [Math]::Round($ot, 3)
  cyanPct = [Math]::Round($cy, 3)
  hash = $hash
  out = $outPath
}
if ($compareResult) { foreach ($key in $compareResult.Keys) { $result[$key] = $compareResult[$key] } }
$result | ConvertTo-Json -Compress
