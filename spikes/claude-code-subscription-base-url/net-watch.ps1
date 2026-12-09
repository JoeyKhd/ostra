# Polls the TCP connections of a process tree and writes each remote endpoint that isn't loopback,
# once, as a JSON line. A backstop for the proxy: a call that ignored HTTPS_PROXY still shows here,
# unless it opened and closed between two polls. Throwaway spike code.
param(
  [Parameter(Mandatory = $true)][int]$RootPid,
  [Parameter(Mandatory = $true)][string]$OutFile,
  [Parameter(Mandatory = $true)][string]$StopFile
)
$seen = @{}
$loopback = @('127.0.0.1', '::1', '0.0.0.0', '::')
$polls = 0
$ready = $false
while (-not (Test-Path $StopFile)) {
  $polls++
  $all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name
  $tree = @{ $RootPid = $true }
  $grew = $true
  while ($grew) {
    $grew = $false
    foreach ($p in $all) {
      if ($tree.ContainsKey([int]$p.ParentProcessId) -and -not $tree.ContainsKey([int]$p.ProcessId)) {
        $tree[[int]$p.ProcessId] = $true
        $grew = $true
      }
    }
  }
  $conns = Get-NetTCPConnection -ErrorAction SilentlyContinue | Where-Object { $tree.ContainsKey([int]$_.OwningProcess) }
  foreach ($c in $conns) {
    if ($loopback -contains $c.RemoteAddress) { continue }
    $key = "$($c.OwningProcess) $($c.RemoteAddress):$($c.RemotePort)"
    if ($seen.ContainsKey($key)) { continue }
    $seen[$key] = $true
    $name = ($all | Where-Object { $_.ProcessId -eq $c.OwningProcess } | Select-Object -First 1).Name
    $line = @{ at = (Get-Date).ToUniversalTime().ToString('o'); pid = [int]$c.OwningProcess; process = $name; remote = "$($c.RemoteAddress):$($c.RemotePort)"; state = "$($c.State)" } | ConvertTo-Json -Compress
    Add-Content -Path $OutFile -Value $line -Encoding utf8
  }
  if (-not $ready) {
    # The driver starts the child only after this line, so the first poll precedes it.
    $ready = $true
    Add-Content -Path $OutFile -Value (@{ at = (Get-Date).ToUniversalTime().ToString('o'); ready = $true } | ConvertTo-Json -Compress) -Encoding utf8
  }
  Start-Sleep -Milliseconds 100
}
$done = @{ at = (Get-Date).ToUniversalTime().ToString('o'); polls = $polls; remoteEndpoints = $seen.Count } | ConvertTo-Json -Compress
Add-Content -Path $OutFile -Value $done -Encoding utf8
