@echo off
rem Uso: INICIO-AUTOMATICO-JLINK.cmd         -> inicia a ponte oculta a cada logon
rem      INICIO-AUTOMATICO-JLINK.cmd remover -> desfaz
set "LINK=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Premium J-Link.lnk"
if /i "%~1"=="remover" (
  del "%LINK%" 2>nul
  echo Inicio automatico removido.
) else (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:LINK); $s.TargetPath='wscript.exe'; $s.Arguments='//nologo \"%~dp0Iniciar-Oculto.vbs\"'; $s.WorkingDirectory='%~dp0'; $s.Save()"
  echo Pronto: a ponte J-Link inicia oculta a cada logon do Windows. Mantenha esta pasta no lugar.
  wscript.exe //nologo "%~dp0Iniciar-Oculto.vbs"
)
timeout /t 4 >nul
