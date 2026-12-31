' Inicia a ponte J-Link sem nenhuma janela (segundo plano). Log: %LOCALAPPDATA%\PremiumJLink\ponte.log
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = dir
shell.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & dir & "\Ponte-JLink.ps1""", 0, False
