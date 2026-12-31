@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" | Where-Object { $_.CommandLine -like '*Ponte-JLink.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }; Write-Host 'Ponte J-Link encerrada.'"
timeout /t 3 >nul
