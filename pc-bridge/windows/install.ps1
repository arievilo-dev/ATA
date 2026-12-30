#Requires -Version 5.1
<#
.SYNOPSIS
    Instalador da Ponte Segura ATA <-> PC Windows 11 (Tailscale + HMAC-SHA256).
.DESCRIPTION
    Instala o receptor local (ata-pc-bridge.ps1) em %LOCALAPPDATA%\ATA-PC-Bridge com:
    - ACL restrita ao usuario atual e SYSTEM
    - Segredo criptografico de 256 bits (ou preservacao/rotacao do existente)
    - Reserva URLACL restrita ao IP Tailscale (100.64.0.0/10)
    - Regra de Firewall do Windows restrita ao IP Tailscale do servidor ATA
    - Tarefa Agendada na Sessao Interativa do usuario (LogonType Interactive, sem Admin em runtime)
.PARAMETER ServerTailscaleIp
    IP Tailscale (100.x.y.z) do servidor Linux onde roda o ATA/n8n.
    Se omitido, solicita interativamente (Enter libera 100.64.0.0/10).
.PARAMETER Port
    Porta TCP local do receptor (padrao: 8765).
.PARAMETER BindIp
    IP Tailscale (100.x.y.z) deste PC Windows 11. Se omitido, detecta automaticamente.
.PARAMETER DefaultChromeProfile
    Nome do perfil padrao do Google Chrome (padrao: "Arievilo Davidson").
    Ao reinstalar sem passar este parametro, preserva o valor existente em config.json.
.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\install.ps1 -ServerTailscaleIp 100.64.10.20
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $false)]
    [string]$ServerTailscaleIp = "",

    [Parameter(Mandatory = $false)]
    [ValidateRange(1024, 65535)]
    [int]$Port = 8765,

    [Parameter(Mandatory = $false)]
    [string]$BindIp = "",

    [Parameter(Mandatory = $false)]
    [string]$DefaultChromeProfile = "Arievilo Davidson"
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$TaskName = "ATA-PC-Bridge"
$FirewallRuleName = "ATA-PC-Bridge-Tailscale"
$InstallDir = Join-Path $env:LOCALAPPDATA "ATA-PC-Bridge"
$BridgeSource = Join-Path $PSScriptRoot "ata-pc-bridge.ps1"
$BridgeDest = Join-Path $InstallDir "ata-pc-bridge.ps1"
$ConfigPath = Join-Path $InstallDir "config.json"
$WhitelistPath = Join-Path $InstallDir "whitelist-sites.json"

function Test-IsAdministrator {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Test-IsTailscaleIp {
    param([string]$Ip)

    if ([string]::IsNullOrWhiteSpace($Ip)) {
        return $false
    }

    $trimmed = $Ip.Trim()
    $parsed = $null
    if (-not [System.Net.IPAddress]::TryParse($trimmed, [ref]$parsed)) {
        return $false
    }

    if ($parsed.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork) {
        return $false
    }

    # Exige formato IPv4 canonico (bloqueia octal/hex/short-form)
    if ($parsed.IPAddressToString -ne $trimmed) {
        return $false
    }

    $bytes = $parsed.GetAddressBytes()
    # Faixa RFC 6598 (CGNAT / Tailscale): 100.64.0.0/10 -> 100.64.0.0 a 100.127.255.255
    return ($bytes[0] -eq 100 -and $bytes[1] -ge 64 -and $bytes[1] -le 127)
}

function Get-DetectedTailscaleIp {
    # 1) Tenta via CLI do Tailscale
    $tailscaleCmd = Get-Command tailscale -ErrorAction SilentlyContinue
    $tailscaleExe = $null
    if ($tailscaleCmd) {
        $tailscaleExe = $tailscaleCmd.Source
    } elseif (Test-Path (Join-Path $env:ProgramFiles "Tailscale\tailscale.exe")) {
        $tailscaleExe = Join-Path $env:ProgramFiles "Tailscale\tailscale.exe"
    }

    if ($tailscaleExe) {
        try {
            $cliOutput = & $tailscaleExe ip -4 2>$null
            foreach ($line in @($cliOutput)) {
                $candidate = ([string]$line).Trim()
                if (Test-IsTailscaleIp $candidate) {
                    return $candidate
                }
            }
        } catch {
            # Segue para fallback via Get-NetIPAddress
        }
    }

    # 2) Fallback via interfaces de rede do Windows (100.64.0.0/10)
    $netIps = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object {
        Test-IsTailscaleIp $_.IPAddress
    })

    if ($netIps.Count -gt 0) {
        $preferred = $netIps | Where-Object { $_.InterfaceAlias -like "*Tailscale*" } | Select-Object -First 1
        if ($preferred) {
            return $preferred.IPAddress.Trim()
        }
        return $netIps[0].IPAddress.Trim()
    }

    return ""
}

function New-HexSecret {
    param([int]$ByteCount = 32)

    $bytes = New-Object byte[] $ByteCount
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $rng.GetBytes($bytes)
    } finally {
        $rng.Dispose()
    }
    return ([System.BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
}

function Write-Utf8NoBom {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][string]$Content
    )
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($Path, $Content, $utf8NoBom)
}

function Stop-ExistingBridgeProcesses {
    try {
        $existingTask = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
        if ($existingTask) {
            Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
        }
    } catch {
        # Ignora caso a tarefa nao esteja em execucao
    }

    try {
        $procs = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
            $_.ProcessId -ne $PID -and
            $_.CommandLine -and
            $_.CommandLine -like "*ata-pc-bridge.ps1*"
        })
        foreach ($proc in $procs) {
            Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
        }
    } catch {
        # Ignora processos ja encerrados
    }
}

Write-Host "=== Instalador ATA-PC-Bridge (Windows 11 + Tailscale) ===" -ForegroundColor Cyan

# 1) Exigir privilegios de Administrador (necessario apenas para URLACL e Firewall)
if (-not (Test-IsAdministrator)) {
    Write-Host ""
    Write-Host "[ERRO] Este instalador precisa ser executado como Administrador." -ForegroundColor Red
    Write-Host "Motivo: registrar a reserva URLACL (netsh http) e a regra de Firewall do Windows." -ForegroundColor Yellow
    Write-Host "Nota: apos instalado, o servico rodara SEM privilegios de Administrador na sua sessao interativa." -ForegroundColor Gray
    Write-Host ""
    Write-Host "Como executar:" -ForegroundColor White
    Write-Host "  1. Clique com o botao direito no PowerShell / Terminal do Windows -> 'Executar como administrador'"
    Write-Host "  2. Rode: powershell -ExecutionPolicy Bypass -File `"$PSCommandPath`""
    exit 1
}

# 2) Validar presenca do script receptor na mesma pasta do instalador
if (-not (Test-Path -LiteralPath $BridgeSource)) {
    Write-Host "[ERRO] Arquivo obrigatorio nao encontrado: $BridgeSource" -ForegroundColor Red
    Write-Host "Certifique-se de manter install.ps1 e ata-pc-bridge.ps1 na mesma pasta." -ForegroundColor Yellow
    exit 1
}

# 3) Identificar usuario atual (para ACL, URLACL e Tarefa Agendada na Sessao 1)
$CurrentIdentity = [Security.Principal.WindowsIdentity]::GetCurrent()
$CurrentUserName = $CurrentIdentity.Name
if ([string]::IsNullOrWhiteSpace($CurrentUserName)) {
    $CurrentUserName = "$env:USERDOMAIN\$env:USERNAME"
}
$CurrentUserSid = "*$($CurrentIdentity.User.Value)"
Write-Host "[OK] Usuario da sessao: $CurrentUserName" -ForegroundColor Green

# 4) Detectar e validar estritamente o IP Tailscale local (BindIp)
if ([string]::IsNullOrWhiteSpace($BindIp)) {
    $BindIp = Get-DetectedTailscaleIp
}

if ([string]::IsNullOrWhiteSpace($BindIp)) {
    Write-Host "[ERRO] Nao foi possivel detectar um IP Tailscale (100.64.0.0/10) neste PC." -ForegroundColor Red
    Write-Host "Verifique se o Tailscale esta instalado e conectado, ou informe manualmente com -BindIp 100.x.y.z" -ForegroundColor Yellow
    exit 1
}

$BindIp = $BindIp.Trim()
if (-not (Test-IsTailscaleIp $BindIp)) {
    Write-Host "[ERRO] BindIp invalido: '$BindIp'." -ForegroundColor Red
    Write-Host "Por seguranca, o receptor aceita APENAS um IPv4 da faixa Tailscale (100.64.0.0/10). Nunca use 0.0.0.0." -ForegroundColor Yellow
    exit 1
}
Write-Host "[OK] IP Tailscale deste PC (BindIp): $BindIp" -ForegroundColor Green

# 5) Obter e validar IP Tailscale do servidor ATA
if ([string]::IsNullOrWhiteSpace($ServerTailscaleIp)) {
    Write-Host ""
    $ServerTailscaleIp = Read-Host "Informe o IP Tailscale (100.x.y.z) do servidor ATA [Enter para liberar 100.64.0.0/10]"
}

$ServerTailscaleIp = ([string]$ServerTailscaleIp).Trim()
if ([string]::IsNullOrWhiteSpace($ServerTailscaleIp)) {
    [string[]]$AllowedServerIps = @()
    $FirewallRemoteAddress = "100.64.0.0/10"
    Write-Host "[AVISO] Nenhum IP especifico informado. Firewall e receptor aceitarao a sub-rede Tailscale 100.64.0.0/10." -ForegroundColor Yellow
} else {
    if (-not (Test-IsTailscaleIp $ServerTailscaleIp)) {
        Write-Host "[ERRO] ServerTailscaleIp invalido: '$ServerTailscaleIp'. Informe um IPv4 na faixa 100.64.0.0/10." -ForegroundColor Red
        exit 1
    }
    if ($ServerTailscaleIp -eq $BindIp) {
        Write-Host "[AVISO] O IP informado do servidor e igual ao BindIp deste PC ($BindIp)." -ForegroundColor Yellow
    }
    [string[]]$AllowedServerIps = @($ServerTailscaleIp)
    $FirewallRemoteAddress = $ServerTailscaleIp
    Write-Host "[OK] Origem autorizada (servidor ATA): $ServerTailscaleIp" -ForegroundColor Green
}

# 6) Ler configuracao anterior (para limpeza de URLACL antiga e opcao de preservar segredo)
$OldConfig = $null
if (Test-Path -LiteralPath $ConfigPath) {
    try {
        $OldConfig = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
    } catch {
        Write-Host "[AVISO] config.json anterior invalido; sera recriado." -ForegroundColor Yellow
    }
}

# 7) Encerrar instancia anterior antes de atualizar arquivos
Stop-ExistingBridgeProcesses

# 8) Criar diretorio de instalacao e restringir ACL (usuario atual + SYSTEM via SID universal)
if (-not (Test-Path -LiteralPath $InstallDir)) {
    New-Item -Path $InstallDir -ItemType Directory -Force | Out-Null
}

& icacls $InstallDir /inheritance:r /grant:r "${CurrentUserSid}:(OI)(CI)F" /grant:r "*S-1-5-18:(OI)(CI)F" | Out-Null
if ($LASTEXITCODE -ne 0) {
    Write-Host "[ERRO] Falha ao aplicar permissoes restritas (icacls) em $InstallDir." -ForegroundColor Red
    exit 1
}
Write-Host "[OK] Diretorio criado e protegido por ACL: $InstallDir" -ForegroundColor Green

# 9) Copiar ata-pc-bridge.ps1
Copy-Item -LiteralPath $BridgeSource -Destination $BridgeDest -Force
Write-Host "[OK] Script receptor instalado em: $BridgeDest" -ForegroundColor Green

# 10) Gerar ou preservar segredo criptografico de 256 bits (64 hex minusculos)
$Secret = ""
$ExistingSecret = ""
if ($OldConfig -and $OldConfig.PSObject.Properties['secret']) {
    $candidateSecret = ([string]$OldConfig.secret).Trim()
    if ($candidateSecret -match '^[0-9a-f]{64}$') {
        $ExistingSecret = $candidateSecret
    }
}

if (-not [string]::IsNullOrWhiteSpace($ExistingSecret)) {
    Write-Host ""
    $choice = Read-Host "Ja existe um segredo em config.json. Deseja manter o atual (M) ou rotacionar (R)? [M/r]"
    if ($choice -match '^[Rr]') {
        $Secret = New-HexSecret -ByteCount 32
        Write-Host "[OK] Novo segredo de 256 bits gerado (lembre de atualizar ATA_PC_SECRET no servidor)." -ForegroundColor Yellow
    } else {
        $Secret = $ExistingSecret
        Write-Host "[OK] Segredo existente preservado." -ForegroundColor Green
    }
} else {
    $Secret = New-HexSecret -ByteCount 32
    Write-Host "[OK] Segredo criptografico de 256 bits gerado." -ForegroundColor Green
}

# 11) Preservar configuracoes opcionais existentes e gravar config.json (UTF-8 sem BOM)
$RateLimitPerMin = 10
if ($OldConfig -and $OldConfig.PSObject.Properties['rate_limit_per_min']) {
    $parsedOldRl = 0
    if ([int]::TryParse([string]$OldConfig.rate_limit_per_min, [ref]$parsedOldRl) -and $parsedOldRl -ge 1 -and $parsedOldRl -le 120) {
        $RateLimitPerMin = $parsedOldRl
    }
}

$EffectiveDefaultProfile = ([string]$DefaultChromeProfile).Trim()
if (-not $PSBoundParameters.ContainsKey('DefaultChromeProfile')) {
    if ($OldConfig -and $OldConfig.PSObject.Properties['default_chrome_profile']) {
        $oldProfile = ([string]$OldConfig.default_chrome_profile).Trim()
        if (-not [string]::IsNullOrWhiteSpace($oldProfile)) {
            $EffectiveDefaultProfile = $oldProfile
        }
    }
}
if ([string]::IsNullOrWhiteSpace($EffectiveDefaultProfile)) {
    $EffectiveDefaultProfile = "Arievilo Davidson"
}

$ExistingChromeExePath = ""
if ($OldConfig -and $OldConfig.PSObject.Properties['chrome_exe_path']) {
    $oldChromePath = ([string]$OldConfig.chrome_exe_path).Trim()
    if (-not [string]::IsNullOrWhiteSpace($oldChromePath)) {
        $ExistingChromeExePath = $oldChromePath
    }
}

$ConfigObject = [ordered]@{
    bind_ip                = $BindIp
    port                   = $Port
    secret                 = $Secret
    allowed_server_ips     = $AllowedServerIps
    rate_limit_per_min     = $RateLimitPerMin
    default_chrome_profile = $EffectiveDefaultProfile
    chrome_exe_path        = $ExistingChromeExePath
}
$ConfigJson = ($ConfigObject | ConvertTo-Json -Depth 4) + [Environment]::NewLine
Write-Utf8NoBom -Path $ConfigPath -Content $ConfigJson
Write-Host "[OK] Configuracao salva em: $ConfigPath (perfil padrao Chrome: $EffectiveDefaultProfile)" -ForegroundColor Green

# 12) Criar whitelist-sites.json (preparacao Fase 2) se ainda nao existir
if (-not (Test-Path -LiteralPath $WhitelistPath)) {
    $WhitelistObject = [ordered]@{
        versao = 1
        sites  = [ordered]@{}
    }
    $WhitelistJson = ($WhitelistObject | ConvertTo-Json -Depth 4) + [Environment]::NewLine
    Write-Utf8NoBom -Path $WhitelistPath -Content $WhitelistJson
    Write-Host "[OK] Whitelist inicial criada em: $WhitelistPath" -ForegroundColor Green
} else {
    Write-Host "[OK] Whitelist existente preservada: $WhitelistPath" -ForegroundColor Green
}

# 13) Registrar URLACL restrita ao BindIp:Port (removendo eventual reserva antiga)
$UrlPrefix = "http://${BindIp}:${Port}/"
if ($OldConfig -and $OldConfig.PSObject.Properties['bind_ip'] -and $OldConfig.PSObject.Properties['port']) {
    $oldBindIp = ([string]$OldConfig.bind_ip).Trim()
    $oldPort = [string]$OldConfig.port
    if ((Test-IsTailscaleIp $oldBindIp) -and ($oldPort -match '^\d+$')) {
        $oldUrlPrefix = "http://${oldBindIp}:${oldPort}/"
        if ($oldUrlPrefix -ne $UrlPrefix) {
            & netsh http delete urlacl "url=$oldUrlPrefix" 2>&1 | Out-Null
        }
    }
}

& netsh http delete urlacl "url=$UrlPrefix" 2>&1 | Out-Null
$urlAclResult = & netsh http add urlacl "url=$UrlPrefix" "user=$CurrentUserName" 2>&1
if ($LASTEXITCODE -ne 0) {
    Write-Host "[ERRO] Falha ao registrar URLACL ($UrlPrefix): $urlAclResult" -ForegroundColor Red
    exit 1
}
Write-Host "[OK] URLACL registrada: $UrlPrefix -> $CurrentUserName" -ForegroundColor Green

# 14) Criar Regra de Firewall Inbound restrita ao IP Tailscale
Get-NetFirewallRule -Name $FirewallRuleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
Get-NetFirewallRule -DisplayName $FirewallRuleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue

New-NetFirewallRule `
    -Name $FirewallRuleName `
    -DisplayName $FirewallRuleName `
    -Description "Permite requisicoes autenticadas do servidor ATA via Tailscale para o receptor local." `
    -Direction Inbound `
    -Action Allow `
    -Protocol TCP `
    -LocalAddress $BindIp `
    -LocalPort $Port `
    -RemoteAddress $FirewallRemoteAddress `
    -Profile Any `
    -Enabled True | Out-Null
Write-Host "[OK] Regra de Firewall criada: $FirewallRuleName (Local: ${BindIp}:${Port} | Origem: $FirewallRemoteAddress)" -ForegroundColor Green

# 15) Criar e iniciar Tarefa Agendada na Sessao Interativa do usuario (Sessao 1, RunLevel Limited, sem janela via conhost --headless)
$ConhostExe = "$env:SystemRoot\System32\conhost.exe"
$PowerShellExe = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
$TaskArgs = "--headless `"$PowerShellExe`" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$BridgeDest`""
$TaskAction = New-ScheduledTaskAction -Execute $ConhostExe -Argument $TaskArgs -WorkingDirectory $InstallDir

$TriggerLogon = New-ScheduledTaskTrigger -AtLogOn -User $CurrentUserName
$TriggerLogon.Delay = "PT15S"
$TaskTriggers = @($TriggerLogon)

try {
    $StateChangeClass = Get-CimClass -ClassName "MSFT_TaskSessionStateChangeTrigger" -Namespace "Root/Microsoft/Windows/TaskScheduler" -ErrorAction Stop
    $TriggerUnlock = New-CimInstance -CimClass $StateChangeClass -Property @{
        StateChange = [uint32]8
        UserId      = $CurrentUserName
        Enabled     = $true
    } -ClientOnly
    $TaskTriggers += $TriggerUnlock
} catch {
    Write-Host "[AVISO] Nao foi possivel adicionar trigger SessionUnlock (mantido AtLogOn com delay de 15s): $($_.Exception.Message)" -ForegroundColor Yellow
}

$TaskPrincipal = New-ScheduledTaskPrincipal -UserId $CurrentUserName -LogonType Interactive -RunLevel Limited
$TaskSettings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 99 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -MultipleInstances IgnoreNew

Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $TaskAction `
    -Trigger $TaskTriggers `
    -Principal $TaskPrincipal `
    -Settings $TaskSettings `
    -Description "Ponte segura ATA <-> PC Windows 11 via Tailscale (Sessao Interativa)" `
    -Force | Out-Null

Start-ScheduledTask -TaskName $TaskName
Start-Sleep -Seconds 2

$TaskState = (Get-ScheduledTask -TaskName $TaskName).State
if ($TaskState -eq "Running") {
    Write-Host "[OK] Tarefa Agendada '$TaskName' registrada e em execucao (Estado: $TaskState)." -ForegroundColor Green
} else {
    Write-Host "[AVISO] Tarefa Agendada '$TaskName' registrada (Estado: $TaskState). Verifique $InstallDir\audit.log se o receptor nao responder." -ForegroundColor Yellow
}

# 16) Exibir resumo pronto para copiar no .env do servidor ATA
Write-Host ""
Write-Host "=================================================================" -ForegroundColor Cyan
Write-Host "  INSTALACAO CONCLUIDA! Copie estas 2 linhas para o .env do ATA:" -ForegroundColor Cyan
Write-Host "=================================================================" -ForegroundColor Cyan
Write-Host ""
Write-Host "ATA_PC_URL=http://${BindIp}:${Port}" -ForegroundColor Yellow
Write-Host "ATA_PC_SECRET=$Secret" -ForegroundColor Yellow
Write-Host ""
Write-Host "=================================================================" -ForegroundColor Cyan
Write-Host "Kill Switch local (pausa imediata sem desinstalar):" -ForegroundColor White
Write-Host "  Ativar:    New-Item `"$InstallDir\disabled`" -ItemType File -Force" -ForegroundColor Gray
Write-Host "  Desativar: Remove-Item `"$InstallDir\disabled`" -Force" -ForegroundColor Gray
Write-Host ""
Write-Host "Log de auditoria local:" -ForegroundColor White
Write-Host "  Get-Content `"$InstallDir\audit.log`" -Tail 20 -Wait" -ForegroundColor Gray
Write-Host ""
Write-Host "[SEGURANCA] Nunca versione ou compartilhe o valor de ATA_PC_SECRET." -ForegroundColor DarkYellow
