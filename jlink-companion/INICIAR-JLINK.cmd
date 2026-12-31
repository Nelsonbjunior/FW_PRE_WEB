@echo off
cd /d "%~dp0"
wscript.exe //nologo "%~dp0Iniciar-Oculto.vbs"
echo Ponte Premium J-Link v2 iniciada em segundo plano (sem janela).
echo O codigo de pareamento e fixo e a plataforma o preenche sozinha.
echo Para iniciar junto com o Windows: INICIO-AUTOMATICO-JLINK.cmd
timeout /t 4 >nul
