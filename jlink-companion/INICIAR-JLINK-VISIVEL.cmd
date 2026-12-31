@echo off
cd /d "%~dp0"
echo PONTE PREMIUM J-LINK v2 - modo visivel (diagnostico)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Ponte-JLink.ps1"
pause
