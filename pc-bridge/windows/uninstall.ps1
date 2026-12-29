#Requires -Version 5.1
<#
.SYNOPSIS
    Desinstalador completo da Ponte Segura ATA <-> PC Windows 11.
.DESCRIPTION
    Remove a Tarefa Agendada ATA-PC-Bridge, encerra o processo em execucao,
    remove a Regra de Firewall ATA-PC-Bridge-Tailscale, remove a reserva URLACL
    e exclui o diretorio %LOCALAPPDATA%\ATA-PC-Bridge (com opcao -KeepLogs).
.PARAMETER KeepLogs
    Preserva o arquivo audit.log dentro de %LOCALAPPDATA%\ATA-PC-Bridge.
.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\uninstall.ps1
.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\uninstall.ps1 -KeepLogs
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $false)]
    [switch]$KeepLogs
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$TaskName = "ATA-PC-Bridge"
$FirewallRuleName = "ATA-PC-Bridge-Tailscale"
$InstallDir = Join-Path $env:LOCALAPPDATA "ATA-PC-Bridge"
$ConfigPath = Join-Path $InstallDir "config.json"

function Test-IsAdministrator {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

Write-Host "=== Desinstalador ATA-PC-Bridge (Windows 11) ===" -ForegroundColor Cyan

# 1) Exigir privilegios de Administrador (necessario para remover Firewall e URLACL)
if (-not (Test-IsAdministrator)) {
    Write-Host ""
    Write-Host "[ERRO] Este desinstalador precisa ser executado como Administrador." -ForegroundColor Red
    Write-Host "Motivo: remover a reserva URLACL (netsh http) e a regra de Firewall do Windows." -ForegroundColor Yellow
    Write-Host "Execute no PowerShell como Administrador:" -ForegroundColor White
    Write-Host "  powershell -ExecutionPolicy Bypass -File `"$PSCommandPath`""
    exit 1
}

# 2) Ler bind_ip e port de config.json antes de remover os arquivos
$BindIp = ""
$Port = ""
if (Test-Path -LiteralPath $ConfigPath) {
    try {
        $cfg = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($cfg.PSObject.Properties['bind_ip']) { $BindIp = ([string]$cfg.bind_ip).Trim() }
        if ($cfg.PSObject.Properties['port']) { $Port = ([string]$cfg.port).Trim() }
    } catch {
        Write-Host "[AVISO] Nao foi possivel ler config.json; verifique URLACL manualmente se necessario." -ForegroundColor Yellow
    }
}

# 3) Parar e remover a Tarefa Agendada
$existingTask = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($existingTask) {
    try {
        Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    } catch {
        # Ignora caso ja esteja parada
    }
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host "[OK] Tarefa Agendada '$TaskName' parada e removida." -ForegroundColor Green
} else {
    Write-Host "[INFO] Tarefa Agendada '$TaskName' nao encontrada." -ForegroundColor Gray
}

# 4) Encerrar qualquer processo ata-pc-bridge.ps1 em execucao
$runningProcs = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
    $_.ProcessId -ne $PID -and
    $_.CommandLine -and
    $_.CommandLine -like "*ata-pc-bridge.ps1*"
})
if ($runningProcs.Count -gt 0) {
    foreach ($proc in $runningProcs) {
        Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Milliseconds 500
    Write-Host "[OK] Processo(s) ata-pc-bridge.ps1 encerrado(s): $($runningProcs.Count)." -ForegroundColor Green
} else {
    Write-Host "[INFO] Nenhum processo ata-pc-bridge.ps1 em execucao." -ForegroundColor Gray
}

# 5) Remover a Regra de Firewall
$fwRules = @()
$fwRules += @(Get-NetFirewallRule -Name $FirewallRuleName -ErrorAction SilentlyContinue)
$fwRules += @(Get-NetFirewallRule -DisplayName $FirewallRuleName -ErrorAction SilentlyContinue)
$fwRules = @($fwRules | Where-Object { $null -ne $_ })
$uniqueRules = if ($fwRules.Count -gt 0) { @($fwRules | Sort-Object -Property Name -Unique) } else { @() }

if ($uniqueRules.Count -gt 0) {
    $uniqueRules | Remove-NetFirewallRule -ErrorAction SilentlyContinue
    Write-Host "[OK] Regra de Firewall '$FirewallRuleName' removida." -ForegroundColor Green
} else {
    Write-Host "[INFO] Regra de Firewall '$FirewallRuleName' nao encontrada." -ForegroundColor Gray
}

# 6) Remover reserva URLACL
if (-not [string]::IsNullOrWhiteSpace($BindIp) -and ($Port -match '^\d+$')) {
    $UrlPrefix = "http://${BindIp}:${Port}/"
    $netshOut = & netsh http delete urlacl "url=$UrlPrefix" 2>&1
    if ($LASTEXITCODE -eq 0) {
        Write-Host "[OK] Reserva URLACL removida: $UrlPrefix" -ForegroundColor Green
    } else {
        Write-Host "[INFO] Reserva URLACL '$UrlPrefix' ja nao existia ou nao pode ser removida: $netshOut" -ForegroundColor Gray
    }
} else {
    Write-Host "[AVISO] bind_ip/port nao encontrados em config.json. Se preciso, confira com: netsh http show urlacl" -ForegroundColor Yellow
}

# 7) Remover diretorio de instalacao (respeitando -KeepLogs)
if (Test-Path -LiteralPath $InstallDir) {
    $AuditLogPath = Join-Path $InstallDir "audit.log"
    if ($KeepLogs -and (Test-Path -LiteralPath $AuditLogPath)) {
        Get-ChildItem -LiteralPath $InstallDir -Force | Where-Object { $_.Name -ne "audit.log" } | ForEach-Object {
            Remove-Item -LiteralPath $_.FullName -Recurse -Force
        }
        Write-Host "[OK] Arquivos do receptor removidos. Log preservado em: $AuditLogPath" -ForegroundColor Green
    } else {
        Remove-Item -LiteralPath $InstallDir -Recurse -Force
        Write-Host "[OK] Diretorio removido completamente: $InstallDir" -ForegroundColor Green
    }
} else {
    Write-Host "[INFO] Diretorio '$InstallDir' nao encontrado." -ForegroundColor Gray
}

Write-Host ""
Write-Host "Desinstalacao concluida." -ForegroundColor Cyan
Write-Host "Lembrete: se desejar desativar a ponte no servidor ATA, limpe ATA_PC_URL e ATA_PC_SECRET no .env e recrie o container n8n." -ForegroundColor Gray
