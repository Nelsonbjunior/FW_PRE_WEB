$ErrorActionPreference = 'Stop'
Write-Host 'INSTALADOR SEGGER J-LINK v2 - 04/11/2026' -ForegroundColor Cyan
$roots = @($env:ProgramFiles, ${env:ProgramFiles(x86)}) | Where-Object { $_ }
$jlink = $roots | ForEach-Object { Get-ChildItem -LiteralPath (Join-Path $_ 'SEGGER') -Filter JLink.exe -Recurse -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName } | Sort-Object -Descending | Select-Object -First 1
if (-not $jlink) {
    $winget = Get-Command winget.exe -ErrorAction SilentlyContinue
    if ($winget) {
        Write-Host 'Instalando pacote SEGGER pelo WinGet. Confirme a elevacao do Windows se solicitada.' -ForegroundColor Yellow
        & $winget.Source install --exact --id NordicSemiconductor.JLink --accept-package-agreements --accept-source-agreements
    }
    $jlink = $roots | ForEach-Object { Get-ChildItem -LiteralPath (Join-Path $_ 'SEGGER') -Filter JLink.exe -Recurse -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName } | Sort-Object -Descending | Select-Object -First 1
}
if (-not $jlink) {
    Start-Process 'https://www.segger.com/downloads/jlink/'
    throw 'Instalacao via WinGet indisponivel. Instale o pacote oficial SEGGER pela pagina aberta.'
}
Write-Host "J-Link encontrado: $jlink" -ForegroundColor Green
$driver = Join-Path (Split-Path -Parent $jlink) 'USBDriver\InstDrivers.exe'
if (Test-Path -LiteralPath $driver) {
    Write-Host 'Executando instalador oficial do driver USB SEGGER...' -ForegroundColor Yellow
    try {
        $process = Start-Process -FilePath $driver -Verb RunAs -Wait -PassThru
        if ($process.ExitCode -ne 0) { Write-Host "Instalador retornou codigo $($process.ExitCode). Verifique o J-Link no Gerenciador de Dispositivos; o codigo nao impede a ponte de iniciar." -ForegroundColor Yellow }
    } catch { Write-Host "Driver nao foi instalado automaticamente: $($_.Exception.Message)" -ForegroundColor Yellow }
}
Write-Host 'Execute INICIAR-JLINK.cmd para obter o codigo de pareamento.' -ForegroundColor Green
