$ErrorActionPreference = 'Stop'
$originAllowed = 'https://firmware.appdevtest.shop'
$port = 8792
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$ploader = Join-Path $root 'Ploader.exe'
# Uma unica ponte por usuario: se ja estiver rodando (inclusive oculta), esta copia encerra em silencio.
$created = $false
$guard = New-Object Threading.Mutex($true, 'Local\PremiumJLinkBridge', [ref]$created)
if (-not $created) { $guard.Dispose(); exit 0 }
# Dados e log ficam fora da pasta do pacote: a ponte roda oculta, entao o log substitui a janela.
$dataDir = Join-Path $env:LOCALAPPDATA 'PremiumJLink'
New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
$logPath = Join-Path $dataDir 'ponte.log'
if ((Test-Path -LiteralPath $logPath) -and (Get-Item -LiteralPath $logPath).Length -gt 1MB) { Remove-Item -LiteralPath $logPath -Force }
try { Start-Transcript -Path $logPath -Append | Out-Null } catch { }
# Codigo de pareamento persistente: gerado uma vez e reaproveitado em todas as inicializacoes,
# para que o codigo salvo na plataforma continue valido.
$tokenPath = Join-Path $dataDir 'pareamento.txt'
$token = $null
if (Test-Path -LiteralPath $tokenPath) { $saved = (Get-Content -LiteralPath $tokenPath -Raw).Trim(); if ($saved -match '^[A-Fa-f0-9]{32}$') { $token = $saved.ToUpperInvariant() } }
if (-not $token) {
    $randomBytes = New-Object byte[] 16
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($randomBytes)
    $token = ([BitConverter]::ToString($randomBytes)).Replace('-', '')
    Set-Content -LiteralPath $tokenPath -Value $token -Encoding ASCII
}
Write-Host 'PONTE PREMIUM J-LINK v2 - 10/11/2026' -ForegroundColor Cyan

function Find-JLink {
    $roots = @($env:ProgramFiles, ${env:ProgramFiles(x86)}) | Where-Object { $_ }
    $found = @($roots | ForEach-Object { Get-ChildItem -LiteralPath (Join-Path $_ 'SEGGER') -Filter JLink.exe -Recurse -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName })
    return ($found | Sort-Object -Descending | Select-Object -First 1)
}

if (-not (Test-Path -LiteralPath $ploader)) { throw 'Ploader.exe ausente. Extraia todo o pacote antes de iniciar.' }
$jlink = Find-JLink
if (-not $jlink) {
    Write-Host 'Software SEGGER ausente. O codigo aparecera agora; execute INSTALAR-JLINK.cmd para habilitar a gravacao.' -ForegroundColor Yellow
}

$server = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $port)
$server.Start()
Write-Host "Ponte J-Link ativa em 127.0.0.1:$port" -ForegroundColor Green
Write-Host "Codigo de pareamento: $token" -ForegroundColor Cyan
Write-Host 'O codigo e fixo: a plataforma o preenche sozinha. A ponte pode rodar oculta (INICIAR-JLINK.cmd). Log: ' $logPath
Write-Host "J-Link: $(if ($jlink) { $jlink } else { 'software nao instalado' })"

function Reply($stream, [int]$status, $body, $origin) {
    $bytes = [Text.Encoding]::UTF8.GetBytes(($body | ConvertTo-Json -Compress -Depth 8))
    $reason = @{ 200='OK'; 400='Bad Request'; 401='Unauthorized'; 403='Forbidden'; 404='Not Found'; 409='Conflict'; 500='Internal Server Error' }[$status]
    $headers = "HTTP/1.1 $status $reason`r`nContent-Type: application/json; charset=utf-8`r`nContent-Length: $($bytes.Length)`r`nConnection: close`r`nCache-Control: no-store`r`n"
    if ($origin -eq $originAllowed) { $headers += "Access-Control-Allow-Origin: $originAllowed`r`nAccess-Control-Allow-Headers: Content-Type, X-FW-Token`r`nAccess-Control-Allow-Methods: GET, POST, OPTIONS`r`nVary: Origin`r`n" }
    $head = [Text.Encoding]::ASCII.GetBytes("$headers`r`n")
    $stream.Write($head, 0, $head.Length); $stream.Write($bytes, 0, $bytes.Length)
}

try {
    while ($true) {
        $client = $server.AcceptTcpClient()
        $client.ReceiveTimeout = 30000; $client.SendTimeout = 30000
        try {
            $stream = $client.GetStream()
            $headerBytes = New-Object 'System.Collections.Generic.List[byte]'
            while ($true) {
                $b = $stream.ReadByte()
                if ($b -lt 0 -or $headerBytes.Count -gt 16384) { throw 'Cabecalho HTTP invalido.' }
                $headerBytes.Add([byte]$b)
                $n = $headerBytes.Count
                if ($n -ge 4 -and $headerBytes[$n-4] -eq 13 -and $headerBytes[$n-3] -eq 10 -and $headerBytes[$n-2] -eq 13 -and $headerBytes[$n-1] -eq 10) { break }
            }
            $headerLines = ([Text.Encoding]::ASCII.GetString($headerBytes.ToArray())).Split(@("`r`n"), [StringSplitOptions]::None)
            $requestLine = $headerLines[0]
            if (-not $requestLine -or $requestLine.Length -gt 2048) { continue }
            $parts = $requestLine.Split(' ')
            if ($parts.Count -lt 3) { continue }
            $headers = @{}
            foreach ($line in $headerLines[1..($headerLines.Count-1)]) {
                if ($line -eq '') { break }
                $split = $line.IndexOf(':')
                if ($split -gt 0) { $headers[$line.Substring(0, $split).Trim().ToLowerInvariant()] = $line.Substring($split + 1).Trim() }
                if ($headers.Count -gt 30) { throw 'Cabecalhos excessivos.' }
            }
            $origin = $headers['origin']
            if ($origin -ne $originAllowed) { Reply $stream 403 @{error='Origem nao autorizada.'} $origin; continue }
            if ($parts[0] -eq 'OPTIONS') { Reply $stream 200 @{ok=$true} $origin; continue }
            if ($parts[0] -eq 'GET' -and $parts[1] -eq '/pair') {
                Reply $stream 200 @{ok=$true; token=$token; jlinkReady=[bool]$jlink; version=2} $origin
                continue
            }
            if ($headers['x-fw-token'] -ne $token) { Reply $stream 401 @{error='Codigo de pareamento incorreto.'} $origin; continue }
            if ($parts[0] -eq 'GET' -and $parts[1] -eq '/health') {
                $probes = @(Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.FriendlyName -match 'J-Link|SEGGER' } | Select-Object -ExpandProperty FriendlyName)
                Reply $stream 200 @{ok=$true; version=2; jlink=$(if ($jlink) { [IO.Path]::GetFileName((Split-Path -Parent $jlink)) } else { $null }); probe=$probes} $origin
                continue
            }
            if ($parts[0] -ne 'POST' -or $parts[1] -ne '/flash') { Reply $stream 404 @{error='Rota nao encontrada.'} $origin; continue }
            if (-not $jlink) { Reply $stream 409 @{error='Software SEGGER J-Link ausente. Instale o pacote oficial e reinicie a ponte.'} $origin; continue }
            $length = 0
            if (-not [int]::TryParse($headers['content-length'], [ref]$length) -or $length -lt 1 -or $length -gt 24000000) { Reply $stream 400 @{error='Tamanho de envio invalido.'} $origin; continue }
            $bodyBytes = New-Object byte[] $length
            $read = 0
            while ($read -lt $length) { $n = $stream.Read($bodyBytes, $read, $length - $read); if ($n -le 0) { throw 'Envio interrompido.' }; $read += $n }
            $payload = [Text.Encoding]::UTF8.GetString($bodyBytes) | ConvertFrom-Json
            if ($payload.platform -ne 'jlink' -or $payload.device -notmatch '^LPC11[A-Z0-9/]{1,30}$' -or $payload.interface -ne 'SWD' -or $payload.speed -lt 100 -or $payload.speed -gt 4000 -or $payload.files.Count -lt 1 -or $payload.files.Count -gt 4) { throw 'Configuracao LPC11XXX invalida.' }
            $temp = Join-Path ([IO.Path]::GetTempPath()) ('fw-jlink-' + [guid]::NewGuid().ToString('N'))
            New-Item -ItemType Directory -Path $temp | Out-Null
            try {
                $items = @()
                foreach ($file in $payload.files) {
                    if ($file.name -notmatch '^[A-Za-z0-9_.-]+\.(hex|bin)$' -or $file.sha256 -notmatch '^[a-fA-F0-9]{64}$') { throw 'Nome ou hash de arquivo invalido.' }
                    $binary = [Convert]::FromBase64String($file.base64)
                    if ($binary.Length -gt 16000000) { throw 'Arquivo muito grande.' }
                    $sha = [Security.Cryptography.SHA256]::Create()
                    try { $digest = ([BitConverter]::ToString($sha.ComputeHash($binary))).Replace('-', '').ToLowerInvariant() } finally { $sha.Dispose() }
                    if ($digest -ne $file.sha256.ToLowerInvariant()) { throw 'SHA-256 do firmware nao confere.' }
                    [IO.File]::WriteAllBytes((Join-Path $temp $file.name), $binary)
                    $entry = @{file=$file.name; sha256=$digest}
                    if ($file.name.EndsWith('.bin') -and $null -ne $file.address) { $entry.address = '0x{0:X}' -f [long]$file.address }
                    $items += $entry
                }
                $manifest = @{name=[string]$payload.name; version=[string]$payload.version; platform='jlink'; jlink=@{device=$payload.device; interface='SWD'; speed=[int]$payload.speed; erase=$false; reset_run=$true; lpc_checksum=$true}; files=$items}
                [IO.File]::WriteAllText((Join-Path $temp 'ploader.json'), ($manifest | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding($false)))
                Write-Host "Gravando $($payload.name) v$($payload.version) em $($payload.device)..." -ForegroundColor Yellow
                # Ploader sempre oculto: nenhuma janela aparece durante a gravacao.
                $outFile = Join-Path $temp 'saida.txt'; $errFile = Join-Path $temp 'erro.txt'
                $run = Start-Process -FilePath $ploader -ArgumentList @('--flash', ('"' + $temp + '"')) -WindowStyle Hidden -Wait -PassThru -RedirectStandardOutput $outFile -RedirectStandardError $errFile
                $code = $run.ExitCode
                # O Ploader grava UTF-8; Get-Content do PowerShell 5.1 leria como ANSI e estragaria os acentos.
                $utf8 = New-Object Text.UTF8Encoding($false)
                $readText = { param($f) if (Test-Path -LiteralPath $f) { [IO.File]::ReadAllText($f, $utf8) } }
                $output = ((& $readText $outFile), (& $readText $errFile) | Where-Object { $_ }) -join "`n"
                Write-Host $output
                if ($code -ne 0) { Reply $stream 409 @{error='Ploader/J-Link falhou. Consulte o log da ponte.'; detail=$output.Substring([Math]::Max(0,$output.Length-3000))} $origin }
                else { Reply $stream 200 @{ok=$true; message='Gravacao e verificacao concluidas; reset enviado.'} $origin }
            } finally { Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue }
        } catch {
            Write-Host $_ -ForegroundColor Red
            try { Reply $stream 400 @{error=$_.Exception.Message} $origin } catch {}
        } finally { $client.Close() }
    }
} finally { $server.Stop(); try { Stop-Transcript | Out-Null } catch { }; $guard.ReleaseMutex(); $guard.Dispose() }
