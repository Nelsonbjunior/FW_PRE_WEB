$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$userName = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $userName -LogonType Interactive -RunLevel Limited
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $userName
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
$definitions = @(
    @{ Name='PremiumFirmware-Web'; Script=(Join-Path $PSScriptRoot 'Supervisionar.ps1') },
    @{ Name='PremiumFirmware-Tunnel'; Script='D:\CLOUDFLARED-SUBDOMINIOS\scripts\Supervisionar-Firmware.ps1' }
)
foreach ($definition in $definitions) {
    $arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $definition.Script + '"'
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arguments
    Register-ScheduledTask -TaskName $definition.Name -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Premium Firmware: supervisao e inicio automatico, sem janela.' -Force | Out-Null
}
$backupAction = New-ScheduledTaskAction -Execute (Get-Command node.exe).Source -Argument 'scripts/backup.ts' -WorkingDirectory $projectRoot
$backupTrigger = New-ScheduledTaskTrigger -Daily -At '03:15'
Register-ScheduledTask -TaskName 'PremiumFirmware-Backup' -Action $backupAction -Trigger $backupTrigger -Principal $principal -Settings $settings -Description 'Backup diario do catalogo, artefatos e credenciais privadas do Premium Firmware.' -Force | Out-Null
Write-Output 'Inicio automatico registrado: PremiumFirmware-Web, PremiumFirmware-Tunnel e PremiumFirmware-Backup.'
