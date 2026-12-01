<#
.SYNOPSIS
  Measures CPU and private memory of a process and all its descendants (WebView2 included).
.EXAMPLE
  pwsh scripts/measure-resources.ps1 -Name agent-office -Seconds 60
  Prints JSON: {cpuPercent, privateMB, hostPrivateMB, processCount}
.EXAMPLE
  pwsh scripts/measure-resources.ps1 -Name agent-office -Seconds 120 -Network
  Also samples TCP connections of every process in the tree every 2 s and adds
  remoteConnections (count of samples with a non-loopback remote) and remotes (distinct "ip:port (process)").
  Start it right after launching the app so early connections are seen. Loopback, 0.0.0.0, :: are ignored.
.NOTES
  CPU% = total processor-time delta / (wall seconds x logical cores) x 100.
  Descendants are found through Win32_Process.ParentProcessId.
  Use -ProcessId to scope a measurement to a specific app instance.
  Use -SampleMemory to include the sampled peak private memory of the tree and host.
#>
param(
  [string]$Name = "agent-office",
  [ValidateRange(1, 86400)][int]$Seconds = 60,
  [switch]$Network,
  [ValidateRange(1, 2147483647)][int]$ProcessId,
  [switch]$SampleMemory
)

$ErrorActionPreference = "Stop"

function Get-Tree([int]$RootPid) {
  $all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, CreationDate
  $born = @{}
  foreach ($p in $all) { $born[[int]$p.ProcessId] = $p.CreationDate }
  $ids = [System.Collections.Generic.HashSet[int]]::new()
  [void]$ids.Add($RootPid)
  $added = $true
  while ($added) {
    $added = $false
    foreach ($p in $all) {
      # a real child is younger than its parent (a reused parent PID would make it older)
      if ($ids.Contains([int]$p.ParentProcessId) -and -not $ids.Contains([int]$p.ProcessId) -and $p.CreationDate -ge $born[[int]$p.ParentProcessId]) {
        [void]$ids.Add([int]$p.ProcessId)
        $added = $true
      }
    }
  }
  return ,$ids
}

function Sample([int]$RootPid) {
  $cpu = @{}
  $priv = 0.0
  $hostPriv = 0.0
  foreach ($id in (Get-Tree $RootPid)) {
    $p = Get-Process -Id $id -ErrorAction SilentlyContinue
    if ($null -eq $p) { continue }
    $cpu[$id] = $p.TotalProcessorTime.TotalSeconds
    $priv += $p.PrivateMemorySize64
    if ($id -eq $RootPid) { $hostPriv = $p.PrivateMemorySize64 }
  }
  return @{ Cpu = $cpu; Priv = $priv; HostPriv = $hostPriv }
}

# codex: an explicit PID selects only that instance, and cannot fall back to a name.
if ($PSBoundParameters.ContainsKey('ProcessId')) {
  if ($PSBoundParameters.ContainsKey('Name')) {
    throw 'Use either -ProcessId or -Name.'
  }
  $host_ = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
  if ($null -eq $host_) { throw "PID '$ProcessId' not found" }
} else {
  $host_ = Get-Process -Name $Name -ErrorAction SilentlyContinue | Sort-Object StartTime | Select-Object -First 1
  if ($null -eq $host_) { throw "process '$Name' not found" }
}
$rootPid = $host_.Id
$cores = [Environment]::ProcessorCount

function Test-Ignored([string]$addr) {
  $address = [Net.IPAddress]::Parse($addr)
  if ($address.IsIPv4MappedToIPv6) { $address = $address.MapToIPv4() }
  return ([Net.IPAddress]::IsLoopback($address) -or
    $address.Equals([Net.IPAddress]::Any) -or $address.Equals([Net.IPAddress]::IPv6Any))
}

$remoteSamples = 0
$hostRemoteSamples = 0
$webViewRemoteSamples = 0
$remotes = [System.Collections.Generic.HashSet[string]]::new()
function Sample-Network([int]$RootPid) {
  $ids = Get-Tree $RootPid
  $conns = Get-NetTCPConnection -ErrorAction Stop | Where-Object { $ids.Contains([int]$_.OwningProcess) }
  $found = @{ Any = $false; Host = $false; WebView = $false }
  foreach ($c in $conns) {
    if (Test-Ignored $c.RemoteAddress) { continue }
    $found.Any = $true
    $pn = (Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue).ProcessName
    if ($c.OwningProcess -eq $RootPid) { $found.Host = $true }
    if ($pn -eq 'msedgewebview2') { $found.WebView = $true }
    [void]$remotes.Add("$($c.RemoteAddress):$($c.RemotePort) ($pn)")
  }
  return $found
}

$s0 = Sample $rootPid
$clock = [Diagnostics.Stopwatch]::StartNew()
$peakPrivate = $s0.Priv
$peakHostPrivate = $s0.HostPriv
if ($Network -or $SampleMemory) {
  while ($clock.Elapsed.TotalSeconds -lt $Seconds) {
    if ($Network) {
      $connections = Sample-Network $rootPid
      if ($connections.Any) { $remoteSamples++ }
      if ($connections.Host) { $hostRemoteSamples++ }
      if ($connections.WebView) { $webViewRemoteSamples++ }
    }
    if ($SampleMemory) {
      $sample = Sample $rootPid
      $peakPrivate = [Math]::Max($peakPrivate, $sample.Priv)
      $peakHostPrivate = [Math]::Max($peakHostPrivate, $sample.HostPriv)
    }
    Start-Sleep -Seconds 2
  }
} else {
  Start-Sleep -Seconds $Seconds
}
$s1 = Sample $rootPid
$wall = $clock.Elapsed.TotalSeconds
$host_.Refresh()
if ($host_.HasExited -or !$s1.Cpu.ContainsKey($rootPid)) {
  throw "The measured host (PID $rootPid) ended during sampling."
}

$delta = 0.0
foreach ($id in $s1.Cpu.Keys) {
  $before = 0.0
  if ($s0.Cpu.ContainsKey($id)) { $before = $s0.Cpu[$id] }
  $delta += [Math]::Max(0.0, $s1.Cpu[$id] - $before)
}

$result = [ordered]@{
  cpuPercent    = [Math]::Round($delta / ($wall * $cores) * 100, 2)
  privateMB     = [Math]::Round($s1.Priv / 1MB, 1)
  hostPrivateMB = [Math]::Round($s1.HostPriv / 1MB, 1)
  processCount  = $s1.Cpu.Count
}
# codex: new fields supplement the existing JSON only when requested.
if ($PSBoundParameters.ContainsKey('ProcessId')) {
  $result.processId = $rootPid
}
if ($SampleMemory) {
  $result.peakPrivateMB = [Math]::Round([Math]::Max($peakPrivate, $s1.Priv) / 1MB, 1)
  $result.peakHostPrivateMB = [Math]::Round([Math]::Max($peakHostPrivate, $s1.HostPriv) / 1MB, 1)
}
if ($Network) {
  $result.remoteConnections = $remoteSamples
  $result.hostRemoteConnections = $hostRemoteSamples
  $result.webviewRemoteConnections = $webViewRemoteSamples
  $result.remotes = @($remotes)
}
[pscustomobject]$result | ConvertTo-Json -Compress
