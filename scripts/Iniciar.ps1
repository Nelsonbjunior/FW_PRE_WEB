$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path -LiteralPath (Join-Path $projectRoot 'dist\index.html'))) { throw 'Compile a plataforma com npm run build antes de iniciar.' }
if (-not (Test-Path -LiteralPath (Join-Path $projectRoot '.secrets\admin.json'))) { throw 'Configure o administrador com npm run setup antes de iniciar.' }
$supervisorPath = Join-Path $PSScriptRoot 'Supervisionar.ps1'
Start-Process powershell.exe -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-WindowStyle','Hidden','-File', $supervisorPath -WindowStyle Hidden | Out-Null
for ($attempt = 0; $attempt -lt 30; $attempt++) {
    try {
        $health = Invoke-RestMethod -Uri 'http://127.0.0.1:8791/api/health' -TimeoutSec 2
        if ($health.app -eq 'premium-firmware') { Write-Output 'Premium Firmware ativo em http://127.0.0.1:8791'; exit 0 }
    } catch { }
    Start-Sleep -Milliseconds 500
}
throw 'A plataforma nao iniciou. Consulte .runtime\server.stderr.log.'
