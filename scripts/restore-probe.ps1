<#
.SYNOPSIS
  Measures ShowWindow restore latency in the debug log of an isolated Agent Office instance.
.DESCRIPTION
  Run the debug build with AGENT_OFFICE_LOG=debug and a separate LOCALAPPDATA.
  Use the PID returned when you launch that build. The probe only sends window
  commands to the visible Tauri Window of that PID in this worktree's target folder.
  Each JSON line records one trial, including missing or duplicate log transitions.
.EXAMPLE
  pwsh scripts/restore-probe.ps1 -Mode show9 -Count 10 -ProcessId $app.Id -Log $log
#>
param(
  [Parameter(Mandatory)][ValidateSet("show9", "show4")][string]$Mode,
  [Parameter(Mandatory)][ValidateRange(1, 2147483647)][int]$Count,
  [Parameter(Mandatory)][ValidateRange(1, 2147483647)][int]$ProcessId,
  [string]$Log = (Join-Path $env:LOCALAPPDATA "agent-office\agent-office.log")
)

$ErrorActionPreference = "Stop"
$app = Get-Process -Id $ProcessId
$target = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot "..\target")) + [IO.Path]::DirectorySeparatorChar
if ($app.ProcessName -ne "agent-office" -or !$app.Path -or
    !$app.Path.StartsWith($target, [StringComparison]::OrdinalIgnoreCase)) {
  throw "PID $ProcessId must be an agent-office executable under $target."
}

$logItem = Get-Item -LiteralPath $Log
if ($logItem.PSIsContainer -or $logItem.Extension -ine ".log" -or
    ($logItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
  throw "-Log must point to a regular debug log file."
}
if ($logItem.LastWriteTimeUtc -lt $app.StartTime.ToUniversalTime()) {
  throw "The log predates PID $ProcessId. Use the test instance's own debug log."
}

if (-not ("AgentOfficeRestoreProbe" -as [type])) {
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class AgentOfficeRestoreProbe {
  private delegate bool EnumProc(IntPtr hwnd, IntPtr data);
  [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc callback, IntPtr data);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  private static extern int GetClassName(IntPtr hwnd, StringBuilder name, int size);
  [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr hwnd, int mode);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hwnd);

  private static bool OwnsVisibleTauriWindow(IntPtr hwnd, uint expectedPid) {
    uint pid;
    if (GetWindowThreadProcessId(hwnd, out pid) == 0 || pid != expectedPid || !IsWindowVisible(hwnd)) {
      return false;
    }

    var name = new StringBuilder(64);
    GetClassName(hwnd, name, name.Capacity);
    return name.ToString() == "Tauri Window";
  }

  public static IntPtr Find(uint pid) {
    var found = IntPtr.Zero;
    EnumWindows((hwnd, data) => {
      if (!OwnsVisibleTauriWindow(hwnd, pid)) return true;
      found = hwnd;
      return false;
    }, IntPtr.Zero);
    return found;
  }

  public static long Show(IntPtr hwnd, uint pid, int mode) {
    if (!OwnsVisibleTauriWindow(hwnd, pid)) {
      throw new InvalidOperationException("The test PID no longer owns the selected Tauri Window.");
    }

    // The app can log a transition before the synchronous ShowWindow call returns.
    long started = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
    ShowWindow(hwnd, mode);
    return started;
  }
}
"@
}

$window = [AgentOfficeRestoreProbe]::Find([uint32]$ProcessId)
if ($window -eq [IntPtr]::Zero) { throw "No visible Tauri Window for PID $ProcessId." }
if ([AgentOfficeRestoreProbe]::IsIconic($window)) { throw "Restore the test window before starting the probe." }

$restoreCommand = if ($Mode -eq "show9") { 9 } else { 4 }
$logPattern = '^(?<timestamp>\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z) (?:(?<transition>minimized (?:true|false)) via=(?<via>event|recheck|watch|sync|toast)|(?<transition>restore watch stopped))$'
$stream = [IO.File]::Open($logItem.FullName, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
try {
  for ($i = 1; $i -le $Count; $i++) {
    if ($app.HasExited) { throw "Test PID $ProcessId exited." }
    if ([AgentOfficeRestoreProbe]::IsIconic($window)) { throw "Test window is still minimized before trial $i." }

    # Only parse appended lines. Timestamps separate minimize from restore within the trial.
    $stream.Position = $stream.Length
    $minimizeAt = [AgentOfficeRestoreProbe]::Show($window, [uint32]$ProcessId, 6)
    Start-Sleep -Seconds 2
    $minimized = [AgentOfficeRestoreProbe]::IsIconic($window)
    if ($app.HasExited) { throw "Test PID $ProcessId exited." }

    $restoreAt = [AgentOfficeRestoreProbe]::Show($window, [uint32]$ProcessId, $restoreCommand)
    Start-Sleep -Seconds 3
    $sampledAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    if ($app.HasExited) { throw "Test PID $ProcessId exited." }
    $restored = ![AgentOfficeRestoreProbe]::IsIconic($window)

    $reader = [IO.StreamReader]::new($stream, [Text.Encoding]::UTF8, $false, 4096, $true)
    try { $appended = $reader.ReadToEnd() }
    finally { $reader.Dispose() }

    $events = @(
      foreach ($line in ($appended -split '\r?\n')) {
        if ($line -cnotmatch $logPattern) { continue }
        $at = [DateTimeOffset]::ParseExact(
          $Matches.timestamp, "yyyy-MM-dd'T'HH:mm:ss.fff'Z'",
          [Globalization.CultureInfo]::InvariantCulture,
          [Globalization.DateTimeStyles]::AssumeUniversal
        ).ToUnixTimeMilliseconds()
        if ($at -lt $minimizeAt -or $at -gt $sampledAt) { continue }

        [pscustomobject]@{ at = $at; transition = $Matches.transition; via = $Matches.via }
      }
    )

    $minimizeEvents = @($events | Where-Object transition -eq "minimized true")
    $restoreEvents = @($events | Where-Object transition -eq "minimized false")
    $watchStops = @($events | Where-Object transition -eq "restore watch stopped")
    $restore = $restoreEvents | Where-Object at -ge $restoreAt | Select-Object -First 1

    [pscustomobject][ordered]@{
      mode = $Mode
      i = $i
      delayMs = if ($restore) { $restore.at - $restoreAt } else { $null }
      via = if ($restore) { $restore.via } else { $null }
      minimizedTrueCount = $minimizeEvents.Count
      minimizedFalseCount = $restoreEvents.Count
      watchStoppedCount = $watchStops.Count
      logOrderOk = (
        $events.Count -eq 3 -and
        $events[0].transition -eq "minimized true" -and $events[0].at -le $restoreAt -and
        $events[1].transition -eq "minimized false" -and $events[1].at -ge $restoreAt -and
        $events[2].transition -eq "restore watch stopped"
      )
      nativeMinimized = $minimized
      nativeRestored = $restored
      minimizeUtcMs = $minimizeAt
      restoreUtcMs = $restoreAt
      sampledUtcMs = $sampledAt
    } | ConvertTo-Json -Compress
  }
}
finally {
  $stream.Dispose()
}