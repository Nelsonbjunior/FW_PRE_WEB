$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$source = Join-Path $root 'jlink-companion'
$ploader = 'D:\PREMIUM\Ploader\Ploader.exe'
if (-not (Test-Path -LiteralPath $ploader)) { throw "Ploader.exe ausente em $ploader" }
$destination = Join-Path $root 'artifacts\jlink-companion.zip'
$temporary = Join-Path ([IO.Path]::GetTempPath()) ('jlink-companion-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $temporary | Out-Null
try {
    Get-ChildItem -LiteralPath $source -File | Where-Object { $_.Extension -in '.cmd','.ps1','.vbs' } | Copy-Item -Destination $temporary
    Copy-Item -LiteralPath $ploader -Destination $temporary
    if (Test-Path -LiteralPath $destination) { Remove-Item -LiteralPath $destination -Force }
    Compress-Archive -Path (Join-Path $temporary '*') -DestinationPath $destination -CompressionLevel Optimal
    Get-FileHash -LiteralPath $destination -Algorithm SHA256 | Select-Object Path, Hash
} finally { Remove-Item -LiteralPath $temporary -Recurse -Force }
