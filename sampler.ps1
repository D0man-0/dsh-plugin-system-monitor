# Windows network and GPU sampler for the system-monitor plugin.
#
# One long-lived process prints one compact JSON line per tick, so the Host
# never pays process startup per sample. Network throughput comes from the
# .NET interface counters (no admin rights, every adapter); GPU comes from
# nvidia-smi when present, otherwise from the GPU performance counters that
# Task Manager itself reads, reported as the busiest 3D engine of each
# adapter.
#
# Runs on Windows PowerShell 5.1: no ternary, no null-coalescing, no classes.
# Iteration count comes from the environment because the Host starts this
# script with -EncodedCommand, which cannot carry arguments.

$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

$Iterations = 0
if ($env:DSH_SYSMON_ITERATIONS -ne $null) {
  $Iterations = [int]$env:DSH_SYSMON_ITERATIONS
}

# Sampling policy from the Host: tick period and which counters are worth
# asking for. Disabled sections skip their queries entirely, so turning GPU or
# network off in the plugin config really does lower the process cost.
$IntervalMs = 1000
if ($env:DSH_SYSMON_INTERVAL_MS -ne $null) {
  $IntervalMs = [int]$env:DSH_SYSMON_INTERVAL_MS
}
if ($IntervalMs -lt 500) { $IntervalMs = 500 }
if ($IntervalMs -gt 10000) { $IntervalMs = 10000 }
$GpuEnabled = $true
if ($env:DSH_SYSMON_GPU -eq '0') { $GpuEnabled = $false }
$NetEnabled = $true
if ($env:DSH_SYSMON_NET -eq '0') { $NetEnabled = $false }

# Windows keeps a child process alive when its parent dies, and the Host can
# die without disposing the plugin (app update, crash, force kill). Without a
# parent check this loop would outlive its Host and burn CPU forever. The Host
# passes its own pid; a missing pid (manual run) keeps the check off.
$ParentPid = 0
if ($env:DSH_SYSMON_PARENT_PID -ne $null) {
  $ParentPid = [int]$env:DSH_SYSMON_PARENT_PID
  if ($ParentPid -le 0) { $ParentPid = 0 }
}

function Test-ParentAlive {
  if ($ParentPid -le 0) { return $true }
  $parentProcess = $null
  try {
    $parentProcess = [System.Diagnostics.Process]::GetProcessById($ParentPid)
    if ($parentProcess -eq $null) { return $false }
    return (-not $parentProcess.HasExited)
  } catch {
    return $false
  } finally {
    if ($parentProcess -ne $null) { $parentProcess.Dispose() }
  }
}

function To-Num($value, $fallback) {
  $parsed = 0.0
  if ([double]::TryParse([string]$value, [ref]$parsed)) { return $parsed }
  return $fallback
}

$upStatus = [System.Net.NetworkInformation.OperationalStatus]::Up
$loopback = [System.Net.NetworkInformation.NetworkInterfaceType]::Loopback

$nvidia = $null
$nvidiaCommand = Get-Command nvidia-smi -ErrorAction SilentlyContinue
if ($nvidiaCommand -ne $null) { $nvidia = [string]$nvidiaCommand.Source }

$adapterName = ''
$previous = @{}
$diskIo = @{}
$gpuMemMb = -1
$memStamp = [DateTime]::MinValue
$stamp = [DateTime]::UtcNow
$tick = 0
$gpu = $null

while ($true) {
  if (-not (Test-ParentAlive)) { break }
  $now = [DateTime]::UtcNow
  $elapsed = ($now - $stamp).TotalSeconds
  if ($elapsed -lt 0.2) { $elapsed = 0.2 }

  $rx = 0.0
  $tx = 0.0
  $interfaces = New-Object System.Collections.ArrayList
  if ($NetEnabled) {
    foreach ($nic in ([System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces())) {
      if ($nic.OperationalStatus -ne $upStatus) { continue }
      if ($nic.NetworkInterfaceType -eq $loopback) { continue }
      $key = [string]$nic.Name
      try {
        $v4 = $nic.GetIPv4Statistics()
        $currentRx = [double]$v4.BytesReceived
        $currentTx = [double]$v4.BytesSent
      } catch {
        continue
      }
      # IPv6 statistics exist only on newer runtimes: add them when present.
      if ($nic.PSObject.Methods['GetIPv6Statistics'] -ne $null) {
        try {
          $v6 = $nic.GetIPv6Statistics()
          $currentRx = $currentRx + [double]$v6.BytesReceived
          $currentTx = $currentTx + [double]$v6.BytesSent
        } catch {
          # IPv6 counters unavailable for this adapter: keep the IPv4 figures.
        }
      }
      if ($previous.ContainsKey($key)) {
        $dr = $currentRx - [double]$previous[$key][0]
        $dt = $currentTx - [double]$previous[$key][1]
        if ($dr -lt 0) { $dr = 0 }
        if ($dt -lt 0) { $dt = 0 }
        $rxRate = $dr / $elapsed
        $txRate = $dt / $elapsed
        $rx = $rx + $rxRate
        $tx = $tx + $txRate
        if ($rxRate -gt 0 -or $txRate -gt 0) {
          $null = $interfaces.Add(@{ name = $key; rx = [math]::Round($rxRate); tx = [math]::Round($txRate) })
        }
      }
      $previous[$key] = @($currentRx, $currentTx)
    }
  }
  $stamp = $now
  $tick = $tick + 1

  # Per-volume read/write rates, sampled on the odd ticks so the GPU query on
  # the even ones never stretches the loop. The formatted WMI class already
  # publishes a per-second rate, so no delta bookkeeping is needed here.
  if (($tick % 2) -eq 1) {
    $diskIo = @{}
    foreach ($volume in (Get-CimInstance -ClassName Win32_PerfFormattedData_PerfDisk_LogicalDisk -Property Name,DiskReadBytesPerSec,DiskWriteBytesPerSec)) {
      $volumeName = [string]$volume.Name
      if ($volumeName -notmatch '^[A-Z]:$') { continue }
      $diskIo[$volumeName] = @{
        read = [math]::Round((To-Num $volume.DiskReadBytesPerSec 0))
        write = [math]::Round((To-Num $volume.DiskWriteBytesPerSec 0))
      }
    }
  }

  if ($GpuEnabled -and ($null -ne $nvidia)) {
    if (($tick % 2) -eq 0) {
      $gpu = $null
      $raw = @(& $nvidia --query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu --format=csv,noheader,nounits 2>$null)
      if ($raw.Count -gt 0 -and $raw[0] -is [string]) {
        $parts = @($raw[0] -split ',')
        if ($parts.Count -ge 5) {
          $usage = To-Num $parts[1] 0
          if ($usage -gt 100) { $usage = 100 }
          $gpu = @{
            available = $true
            name = ([string]$parts[0]).Trim()
            usage = [math]::Round($usage, 1)
            memUsedMb = [math]::Round((To-Num $parts[2] 0))
            memTotalMb = [math]::Round((To-Num $parts[3] 0))
            tempC = (To-Num $parts[4] -1)
            source = 'nvidia-smi'
          }
        }
      }
    }
  } elseif ($GpuEnabled -and (($tick % 2) -eq 0)) {
    $gpu = $null
    if ($adapterName -eq '') {
      $video = Get-CimInstance -ClassName Win32_VideoController | Select-Object -First 1
      if ($video -ne $null) { $adapterName = [string]$video.Name }
    }
    # Task Manager reads the same counters: every engine instance reports its
    # own share, so the reading is the busiest engine type (3D, compute, copy,
    # video decode, ...) rather than 3D alone. A GPU busy with compute or video
    # therefore no longer reads as idle.
    $byType = @{}
    foreach ($engine in (Get-CimInstance -ClassName Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -Property Name,UtilizationPercentage)) {
      $engineName = [string]$engine.Name
      if ($engineName -notmatch 'engtype_(.+)$') { continue }
      $engineType = ($matches[1]).Trim()
      if ($engineType -eq '') { continue }
      $value = To-Num $engine.UtilizationPercentage 0
      if ($value -gt 100) { $value = 100 }
      if ($byType.ContainsKey($engineType) -eq $false -or $value -gt $byType[$engineType]) {
        $byType[$engineType] = $value
      }
    }
    if ($byType.Count -gt 0) {
      $usage = 0.0
      $engines = @()
      foreach ($key in $byType.Keys) {
        $typeUsage = [math]::Round($byType[$key], 1)
        if ($typeUsage -gt $usage) { $usage = $typeUsage }
        if ($typeUsage -ge 0.5) { $engines += @{ name = $key; usage = $typeUsage } }
      }
      # Dedicated memory moves slowly and costs another WMI round trip, so it
      # is refreshed every 8 seconds instead of on every GPU tick.
      if ($gpuMemMb -lt 0 -or ($now - $memStamp).TotalSeconds -ge 8) {
        $dedicated = 0.0
        foreach ($memory in (Get-CimInstance -ClassName Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory -Property DedicatedUsage)) {
          $dedicated = $dedicated + (To-Num $memory.DedicatedUsage 0)
        }
        $gpuMemMb = [math]::Round($dedicated / 1MB)
        $memStamp = $now
      }
      $label = $adapterName
      if ($label -eq '') { $label = 'GPU' }
      $gpu = @{
        available = $true
        name = $label
        usage = $usage
        memUsedMb = $gpuMemMb
        memTotalMb = 0
        tempC = -1
        source = 'gpu-counters'
        engines = @($engines)
      }
    }
  }

  $payload = @{
    ts = [long](([DateTimeOffset]::UtcNow).ToUnixTimeMilliseconds())
    net = @{ rx = [math]::Round($rx); tx = [math]::Round($tx); ifaces = @($interfaces) }
    gpu = $gpu
    disks = $diskIo
  }
  # A closed output pipe means the Host is gone: stop instead of sampling on.
  try {
    [Console]::Out.WriteLine((ConvertTo-Json -InputObject $payload -Compress -Depth 6))
    [Console]::Out.Flush()
  } catch {
    break
  }

  if ($Iterations -gt 0 -and $tick -ge $Iterations) { break }

  # Hold the configured cadence regardless of how long the counters took, so a
  # slow GPU query never stretches the network rates it shares a tick with.
  $work = ([DateTime]::UtcNow - $now).TotalMilliseconds
  $sleep = $IntervalMs - [int]$work
  if ($sleep -lt 100) { $sleep = 100 }
  Start-Sleep -Milliseconds $sleep
}
