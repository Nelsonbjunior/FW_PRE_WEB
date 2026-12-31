$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$runtimeFolder = Join-Path $projectRoot '.runtime'
New-Item -ItemType Directory -Force -Path $runtimeFolder | Out-Null
$created = $false
$guard = New-Object Threading.Mutex($true, 'Local\PremiumFirmwareWebSupervisor', [ref]$created)
if (-not $created) { $guard.Dispose(); exit 0 }
try {
    Set-Content -LiteralPath (Join-Path $runtimeFolder 'supervisor.pid') -Value $PID -Encoding ASCII
    $nodePath = (Get-Command node.exe -ErrorAction Stop).Source
    while ($true) {
        $healthy = $false
        try { $healthy = (Invoke-RestMethod -Uri 'http://127.0.0.1:8791/api/health' -TimeoutSec 3).app -eq 'premium-firmware' } catch { }
        if ($healthy) { Start-Sleep -Seconds 10; continue }
        $listener = Get-NetTCPConnection -State Listen -LocalPort 8791 -ErrorAction SilentlyContinue
        if ($listener) { throw 'A porta 8791 esta ocupada por outro aplicativo.' }
        $process = Start-Process -FilePath $nodePath -ArgumentList 'server/index.ts' -WorkingDirectory $projectRoot -WindowStyle Hidden -PassThru `
            -RedirectStandardOutput (Join-Path $runtimeFolder 'server.stdout.log') -RedirectStandardError (Join-Path $runtimeFolder 'server.stderr.log')
        Set-Content -LiteralPath (Join-Path $runtimeFolder 'server.pid') -Value $process.Id -Encoding ASCII
        $process.WaitForExit()
        Start-Sleep -Seconds 4
    }
} finally { $guard.ReleaseMutex(); $guard.Dispose() }
