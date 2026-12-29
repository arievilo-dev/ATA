<#
.SYNOPSIS
    ATA PC Bridge - Receptor HTTP seguro para Windows 11 (Sessao 1).
.DESCRIPTION
    Escuta exclusivamente no IP Tailscale configurado (100.64.0.0/10), autentica
    requisicoes via HMAC-SHA256 + timestamp (+-30s) + nonce anti-replay (120s),
    aplica rate limit local, kill switch via arquivo "disabled", whitelist estatica
    de acoes (MVP: ping) e grava auditoria append-only em audit.log.
    Compativel com Windows PowerShell 5.1+ e PowerShell 7+ sem dependencias externas.
#>
[CmdletBinding()]
param(
    [string]$BaseDir = ""
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($BaseDir)) {
    $BaseDir = Join-Path $env:LOCALAPPDATA "ATA-PC-Bridge"
}

$BRIDGE_VERSION = "1.0.0"
$MAX_BODY_BYTES = 4096
$TIMESTAMP_TOLERANCE_SEC = 30
$NONCE_TTL_SEC = 120
$MAX_NONCE_ENTRIES = 10000
$ALLOWED_ACTIONS = @("ping")

$ConfigPath = Join-Path $BaseDir "config.json"
$AuditPath = Join-Path $BaseDir "audit.log"
$DisabledFlagPath = Join-Path $BaseDir "disabled"

function Get-JsonProp {
    param(
        [object]$Obj,
        [string]$Name,
        [object]$Default = $null
    )
    if ($null -eq $Obj) { return $Default }
    $prop = $Obj.PSObject.Properties[$Name]
    if ($null -eq $prop -or $null -eq $prop.Value) { return $Default }
    return $prop.Value
}

function Test-TailscaleIpv4 {
    param([string]$Ip)
    if ([string]::IsNullOrWhiteSpace($Ip)) { return $false }
    $trimmed = $Ip.Trim()
    if ($trimmed -notmatch '^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$') {
        return $false
    }
    $s1 = $Matches[1]; $s2 = $Matches[2]; $s3 = $Matches[3]; $s4 = $Matches[4]
    $o1 = [int]$s1; $o2 = [int]$s2; $o3 = [int]$s3; $o4 = [int]$s4
    # Rejeita zeros a esquerda (ex.: 100.064.0.1) e valores fora de 0..255
    if ($o1.ToString() -ne $s1 -or $o2.ToString() -ne $s2 -or $o3.ToString() -ne $s3 -or $o4.ToString() -ne $s4) {
        return $false
    }
    if ($o1 -lt 0 -or $o1 -gt 255 -or $o2 -lt 0 -or $o2 -gt 255 -or $o3 -lt 0 -or $o3 -gt 255 -or $o4 -lt 0 -or $o4 -gt 255) {
        return $false
    }
    $parsed = $null
    if (-not [System.Net.IPAddress]::TryParse($trimmed, [ref]$parsed)) {
        return $false
    }
    if ($parsed.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork) {
        return $false
    }
    # Faixa Tailscale CGNAT estrita: 100.64.0.0/10 (100.64.0.0 - 100.127.255.255)
    return ($o1 -eq 100 -and $o2 -ge 64 -and $o2 -le 127)
}

function Sanitize-AuditField {
    param(
        [string]$Value,
        [int]$MaxLen = 120
    )
    if ([string]::IsNullOrEmpty($Value)) { return "-" }
    $clean = [System.Text.RegularExpressions.Regex]::Replace($Value, '[\x00-\x1f\x7f\|]+', ' ')
    $clean = [System.Text.RegularExpressions.Regex]::Replace($clean, '\s+', ' ').Trim()
    if ([string]::IsNullOrEmpty($clean)) { return "-" }
    if ($clean.Length -gt $MaxLen) {
        return $clean.Substring(0, $MaxLen)
    }
    return $clean
}

function Write-AuditLog {
    param(
        [string]$Path,
        [string]$RemoteIp,
        [string]$Status,
        [string]$Acao,
        [string]$Alvo,
        [string]$Motivo
    )
    try {
        $isoUtc = [DateTimeOffset]::UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fffZ")
        $ipSafe = Sanitize-AuditField -Value $RemoteIp -MaxLen 45
        $stSafe = Sanitize-AuditField -Value $Status -MaxLen 16
        $acaoSafe = Sanitize-AuditField -Value $Acao -MaxLen 40
        $alvoSafe = Sanitize-AuditField -Value $Alvo -MaxLen 120
        $motivoSafe = Sanitize-AuditField -Value $Motivo -MaxLen 200
        $line = "$isoUtc | $ipSafe | $stSafe | $acaoSafe | $alvoSafe | $motivoSafe"
        $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
        [System.IO.File]::AppendAllText($Path, $line + [Environment]::NewLine, $utf8NoBom)
    } catch {
        # Nunca derrubar a ponte por falha pontual de I/O no log
    }
}

function Get-HmacSha256Hex {
    param(
        [string]$Secret,
        [string]$Message
    )
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    $keyBytes = $utf8.GetBytes($Secret)
    $msgBytes = $utf8.GetBytes($Message)
    $hmac = New-Object System.Security.Cryptography.HMACSHA256 (,$keyBytes)
    try {
        $hashBytes = $hmac.ComputeHash($msgBytes)
        return ([System.BitConverter]::ToString($hashBytes).Replace("-", "").ToLowerInvariant())
    } finally {
        $hmac.Dispose()
    }
}

function Compare-ConstantTime {
    param(
        [string]$A,
        [string]$B
    )
    if ([string]::IsNullOrEmpty($A) -or [string]::IsNullOrEmpty($B)) {
        return $false
    }
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    $bytesA = $utf8.GetBytes($A)
    $bytesB = $utf8.GetBytes($B)
    if ($bytesA.Length -ne $bytesB.Length -or $bytesA.Length -eq 0) {
        return $false
    }
    $diff = 0
    for ($i = 0; $i -lt $bytesA.Length; $i++) {
        $diff = $diff -bor ($bytesA[$i] -bxor $bytesB[$i])
    }
    return ($diff -eq 0)
}

function Send-JsonResponse {
    param(
        [System.Net.HttpListenerResponse]$Response,
        [int]$StatusCode,
        [System.Collections.IDictionary]$Payload
    )
    try {
        $json = $Payload | ConvertTo-Json -Depth 6 -Compress
        $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
        $bytes = $utf8NoBom.GetBytes($json)
        $Response.StatusCode = $StatusCode
        $Response.ContentType = "application/json; charset=utf-8"
        $Response.ContentEncoding = $utf8NoBom
        $Response.Headers["X-Content-Type-Options"] = "nosniff"
        $Response.Headers["Cache-Control"] = "no-store"
        $Response.ContentLength64 = $bytes.Length
        $Response.OutputStream.Write($bytes, 0, $bytes.Length)
        $Response.OutputStream.Flush()
    } catch {
        # Cliente desconectou antes de receber a resposta
    } finally {
        try { $Response.Close() } catch {}
    }
}

function Read-LimitedBodyBytes {
    param(
        [System.IO.Stream]$Stream,
        [int]$MaxBytes
    )
    $ms = New-Object System.IO.MemoryStream
    $buffer = New-Object byte[] 1024
    $total = 0
    try {
        while ($true) {
            $read = $Stream.Read($buffer, 0, $buffer.Length)
            if ($read -le 0) { break }
            $total += $read
            if ($total -gt $MaxBytes) {
                return [pscustomobject]@{ TooLarge = $true; Bytes = $null }
            }
            $ms.Write($buffer, 0, $read)
        }
        return [pscustomobject]@{ TooLarge = $false; Bytes = $ms.ToArray() }
    } finally {
        $ms.Dispose()
    }
}

# ===== 1. Validacao rigorosa de configuracao no boot =====
if (-not (Test-Path -LiteralPath $BaseDir)) {
    throw "Diretorio base nao encontrado: $BaseDir"
}
if (-not (Test-Path -LiteralPath $ConfigPath)) {
    throw "Arquivo config.json nao encontrado em: $ConfigPath"
}

try {
    $configText = [System.IO.File]::ReadAllText($ConfigPath, [System.Text.Encoding]::UTF8)
    $cfg = $configText | ConvertFrom-Json
} catch {
    throw "Falha ao ler/interpretar config.json: $($_.Exception.Message)"
}

$bindIp = ([string](Get-JsonProp -Obj $cfg -Name "bind_ip" -Default "")).Trim()
if (-not (Test-TailscaleIpv4 -Ip $bindIp)) {
    throw "Configuracao recusada: bind_ip deve ser um IPv4 Tailscale valido na faixa 100.64.0.0/10 (nunca 0.0.0.0, *, + ou IP publico)."
}

$port = 8765
$cfgPort = Get-JsonProp -Obj $cfg -Name "port" -Default $null
if ($null -ne $cfgPort) {
    $parsedPort = 0
    if (-not [int]::TryParse([string]$cfgPort, [ref]$parsedPort) -or $parsedPort -lt 1024 -or $parsedPort -gt 65535) {
        throw "Configuracao recusada: port deve ser um inteiro entre 1024 e 65535."
    }
    $port = $parsedPort
}

$secret = [string](Get-JsonProp -Obj $cfg -Name "secret" -Default "")
if ([string]::IsNullOrWhiteSpace($secret) -or $secret.Length -lt 32) {
    throw "Configuracao recusada: secret deve possuir pelo menos 32 caracteres."
}

$allowedServerIps = New-Object 'System.Collections.Generic.List[string]'
$cfgAllowedIps = Get-JsonProp -Obj $cfg -Name "allowed_server_ips" -Default $null
if ($null -ne $cfgAllowedIps) {
    foreach ($entry in @($cfgAllowedIps)) {
        $ipCandidate = ([string]$entry).Trim()
        if ([string]::IsNullOrEmpty($ipCandidate)) { continue }
        if (-not (Test-TailscaleIpv4 -Ip $ipCandidate)) {
            throw "Configuracao recusada: allowed_server_ips contem IP fora da faixa Tailscale 100.64.0.0/10."
        }
        if (-not $allowedServerIps.Contains($ipCandidate)) {
            $allowedServerIps.Add($ipCandidate)
        }
    }
}

$rateLimitPerMin = 10
$cfgRateLimit = Get-JsonProp -Obj $cfg -Name "rate_limit_per_min" -Default $null
if ($null -ne $cfgRateLimit) {
    $parsedRl = 0
    if (-not [int]::TryParse([string]$cfgRateLimit, [ref]$parsedRl) -or $parsedRl -lt 1 -or $parsedRl -gt 120) {
        throw "Configuracao recusada: rate_limit_per_min deve estar entre 1 e 120."
    }
    $rateLimitPerMin = $parsedRl
}

# ===== 2. Inicializacao do HttpListener exclusivamente no IP Tailscale =====
$prefix = "http://${bindIp}:${port}/"
$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add($prefix)

# Estado em memoria: rate limit (janela deslizante 60s) e cache anti-replay de nonces (120s)
$rateWindowMs = New-Object 'System.Collections.Generic.Queue[long]'
$seenNonces = @{}

try {
    $listener.Start()
} catch {
    Write-AuditLog -Path $AuditPath -RemoteIp "local" -Status "ERROR" -Acao "boot" -Alvo "-" -Motivo "Falha ao iniciar HttpListener: $($_.Exception.Message)"
    throw
}

Write-AuditLog -Path $AuditPath -RemoteIp "local" -Status "INFO" -Acao "boot" -Alvo "-" -Motivo "Ponte ATA v$BRIDGE_VERSION iniciada (porta=$port, sessao_interativa=$([Environment]::UserInteractive))"

try {
    while ($listener.IsListening) {
        $context = $null
        try {
            $context = $listener.GetContext()
        } catch [System.Net.HttpListenerException] {
            if (-not $listener.IsListening) { break }
            continue
        } catch [System.ObjectDisposedException] {
            break
        }

        $req = $context.Request
        $resp = $context.Response
        $remoteIp = "unknown"

        try {
            # 1. Identificar IP remoto
            if ($null -ne $req.RemoteEndPoint -and $null -ne $req.RemoteEndPoint.Address) {
                $addr = $req.RemoteEndPoint.Address
                if ($addr.IsIPv4MappedToIPv6) {
                    $addr = $addr.MapToIPv4()
                }
                $remoteIp = $addr.IPAddressToString
            }

            # 2. Validar rota e metodo HTTP (somente POST /exec)
            $reqPath = if ($null -ne $req.Url) { $req.Url.AbsolutePath } else { "" }
            if ($reqPath -cne "/exec") {
                Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao "-" -Alvo "-" -Motivo "Rota nao encontrada: $reqPath"
                Send-JsonResponse -Response $resp -StatusCode 404 -Payload ([ordered]@{
                    ok     = $false
                    codigo = "NOT_FOUND"
                    erro   = "Endpoint nao encontrado."
                })
                continue
            }

            if ($req.HttpMethod -cne "POST") {
                Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao "-" -Alvo "-" -Motivo "Metodo HTTP nao permitido: $($req.HttpMethod)"
                Send-JsonResponse -Response $resp -StatusCode 405 -Payload ([ordered]@{
                    ok     = $false
                    codigo = "METHOD_NOT_ALLOWED"
                    erro   = "Metodo HTTP nao permitido."
                })
                continue
            }

            # 3. Validar IP de origem (allowlist explicita ou faixa Tailscale 100.64.0.0/10)
            $originAllowed = $false
            if ($allowedServerIps.Count -gt 0) {
                $originAllowed = $allowedServerIps.Contains($remoteIp)
            } else {
                $originAllowed = Test-TailscaleIpv4 -Ip $remoteIp
            }
            if (-not $originAllowed) {
                Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao "-" -Alvo "-" -Motivo "IP de origem nao autorizado"
                Send-JsonResponse -Response $resp -StatusCode 403 -Payload ([ordered]@{
                    ok     = $false
                    codigo = "FORBIDDEN_ORIGIN"
                    erro   = "Origem nao autorizada."
                })
                continue
            }

            # 4. Kill switch local (arquivo "disabled" no diretorio base)
            if (Test-Path -LiteralPath $DisabledFlagPath) {
                Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao "-" -Alvo "-" -Motivo "Kill switch local ativo"
                Send-JsonResponse -Response $resp -StatusCode 503 -Payload ([ordered]@{
                    ok     = $false
                    codigo = "BRIDGE_DISABLED"
                    erro   = "A ponte do PC est$([char]0x00E1) pausada localmente (kill switch ativo)."
                })
                continue
            }

            # 5. Rate limit (janela deslizante de 60 segundos em memoria)
            $nowUtc = [DateTimeOffset]::UtcNow
            $nowMs = $nowUtc.ToUnixTimeMilliseconds()
            $nowEpochSec = $nowUtc.ToUnixTimeSeconds()
            while ($rateWindowMs.Count -gt 0 -and ($nowMs - $rateWindowMs.Peek()) -gt 60000) {
                [void]$rateWindowMs.Dequeue()
            }
            if ($rateWindowMs.Count -ge $rateLimitPerMin) {
                Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao "-" -Alvo "-" -Motivo "Rate limit excedido ($rateLimitPerMin/min)"
                Send-JsonResponse -Response $resp -StatusCode 429 -Payload ([ordered]@{
                    ok     = $false
                    codigo = "RATE_LIMITED"
                    erro   = "Limite de requisicoes por minuto excedido."
                })
                continue
            }
            $rateWindowMs.Enqueue($nowMs)

            # 6. Leitura segura do corpo raw (limite estrito de 4096 bytes)
            if ($req.ContentLength64 -gt $MAX_BODY_BYTES) {
                Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao "-" -Alvo "-" -Motivo "Content-Length excede $MAX_BODY_BYTES bytes"
                Send-JsonResponse -Response $resp -StatusCode 413 -Payload ([ordered]@{
                    ok     = $false
                    codigo = "PAYLOAD_TOO_LARGE"
                    erro   = "Corpo da requisicao excede o limite de $MAX_BODY_BYTES bytes."
                })
                continue
            }

            $readResult = Read-LimitedBodyBytes -Stream $req.InputStream -MaxBytes $MAX_BODY_BYTES
            if ($readResult.TooLarge) {
                Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao "-" -Alvo "-" -Motivo "Corpo excede $MAX_BODY_BYTES bytes"
                Send-JsonResponse -Response $resp -StatusCode 413 -Payload ([ordered]@{
                    ok     = $false
                    codigo = "PAYLOAD_TOO_LARGE"
                    erro   = "Corpo da requisicao excede o limite de $MAX_BODY_BYTES bytes."
                })
                continue
            }

            $rawBody = ""
            try {
                $strictUtf8 = New-Object System.Text.UTF8Encoding($false, $true)
                $rawBody = $strictUtf8.GetString($readResult.Bytes)
            } catch {
                Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao "-" -Alvo "-" -Motivo "Corpo UTF-8 invalido"
                Send-JsonResponse -Response $resp -StatusCode 400 -Payload ([ordered]@{
                    ok     = $false
                    codigo = "INVALID_ENCODING"
                    erro   = "Codificacao UTF-8 invalida."
                })
                continue
            }

            # 7. Validacao HMAC-SHA256 + Timestamp (+-30s) + Nonce anti-replay (120s)
            $tsHeader = $req.Headers["X-ATA-Timestamp"]
            $nonceHeader = $req.Headers["X-ATA-Nonce"]
            $sigHeader = $req.Headers["X-ATA-Signature"]

            if ([string]::IsNullOrWhiteSpace($tsHeader) -or $tsHeader -notmatch '^\d{10,12}$') {
                Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao "-" -Alvo "-" -Motivo "Header X-ATA-Timestamp ausente ou invalido"
                Send-JsonResponse -Response $resp -StatusCode 401 -Payload ([ordered]@{
                    ok     = $false
                    codigo = "TIMESTAMP_INVALID"
                    erro   = "Timestamp ausente ou invalido."
                })
                continue
            }

            $tsValue = [long]$tsHeader
            if ([Math]::Abs($nowEpochSec - $tsValue) -gt $TIMESTAMP_TOLERANCE_SEC) {
                Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao "-" -Alvo "-" -Motivo "Timestamp fora da janela de +-30s"
                Send-JsonResponse -Response $resp -StatusCode 401 -Payload ([ordered]@{
                    ok     = $false
                    codigo = "TIMESTAMP_EXPIRED"
                    erro   = "Timestamp expirado ou relogio dessincronizado."
                })
                continue
            }

            if ([string]::IsNullOrWhiteSpace($nonceHeader) -or $nonceHeader -cnotmatch '^[0-9a-f]{32}$') {
                Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao "-" -Alvo "-" -Motivo "Header X-ATA-Nonce ausente ou malformado"
                Send-JsonResponse -Response $resp -StatusCode 401 -Payload ([ordered]@{
                    ok     = $false
                    codigo = "NONCE_INVALID"
                    erro   = "Nonce ausente ou malformado."
                })
                continue
            }

            # Limpar nonces expirados (> 120s)
            $expiredKeys = @()
            foreach ($k in $seenNonces.Keys) {
                if (($nowEpochSec - [long]$seenNonces[$k]) -gt $NONCE_TTL_SEC) {
                    $expiredKeys += $k
                }
            }
            foreach ($k in $expiredKeys) {
                $seenNonces.Remove($k)
            }

            if ($seenNonces.ContainsKey($nonceHeader)) {
                Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao "-" -Alvo "-" -Motivo "Replay de nonce detectado"
                Send-JsonResponse -Response $resp -StatusCode 401 -Payload ([ordered]@{
                    ok     = $false
                    codigo = "REPLAY_DETECTED"
                    erro   = "Requisicao duplicada rejeitada (replay)."
                })
                continue
            }

            if ([string]::IsNullOrWhiteSpace($sigHeader) -or $sigHeader -cnotmatch '^[0-9a-f]{64}$') {
                Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao "-" -Alvo "-" -Motivo "Header X-ATA-Signature ausente ou malformado"
                Send-JsonResponse -Response $resp -StatusCode 401 -Payload ([ordered]@{
                    ok     = $false
                    codigo = "INVALID_SIGNATURE"
                    erro   = "Assinatura HMAC ausente ou malformada."
                })
                continue
            }

            $canonical = "$tsHeader.$nonceHeader.$rawBody"
            $expectedSig = Get-HmacSha256Hex -Secret $secret -Message $canonical
            if (-not (Compare-ConstantTime -A $sigHeader -B $expectedSig)) {
                Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao "-" -Alvo "-" -Motivo "Assinatura HMAC invalida"
                Send-JsonResponse -Response $resp -StatusCode 401 -Payload ([ordered]@{
                    ok     = $false
                    codigo = "INVALID_SIGNATURE"
                    erro   = "Assinatura HMAC invalida."
                })
                continue
            }

            # Registrar nonce somente apos validacao da assinatura HMAC
            if ($seenNonces.Count -ge $MAX_NONCE_ENTRIES) {
                $oldestKey = $null
                $oldestTs = [long]::MaxValue
                foreach ($k in $seenNonces.Keys) {
                    if ([long]$seenNonces[$k] -lt $oldestTs) {
                        $oldestTs = [long]$seenNonces[$k]
                        $oldestKey = $k
                    }
                }
                if ($null -ne $oldestKey) {
                    $seenNonces.Remove($oldestKey)
                }
            }
            $seenNonces[$nonceHeader] = $nowEpochSec

            # 8. Parse JSON & Whitelist #2 estatica (zero shell, execucao fechada)
            $payload = $null
            try {
                $payload = $rawBody | ConvertFrom-Json
            } catch {
                Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao "-" -Alvo "-" -Motivo "Corpo JSON invalido"
                Send-JsonResponse -Response $resp -StatusCode 400 -Payload ([ordered]@{
                    ok     = $false
                    codigo = "INVALID_JSON"
                    erro   = "Corpo JSON invalido."
                })
                continue
            }

            if ($null -eq $payload -or ($payload -is [System.Array])) {
                Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao "-" -Alvo "-" -Motivo "Payload JSON deve ser um objeto"
                Send-JsonResponse -Response $resp -StatusCode 400 -Payload ([ordered]@{
                    ok     = $false
                    codigo = "INVALID_JSON"
                    erro   = "Payload JSON deve ser um objeto."
                })
                continue
            }

            $rawReqId = Get-JsonProp -Obj $payload -Name "request_id" -Default ""
            $requestId = Sanitize-AuditField -Value ([string]$rawReqId) -MaxLen 64
            if ([string]::IsNullOrWhiteSpace($requestId) -or $requestId -eq "-") {
                $requestId = "pc_" + [guid]::NewGuid().ToString("N").Substring(0, 12)
            }

            $acao = ([string](Get-JsonProp -Obj $payload -Name "acao" -Default "")).Trim().ToLowerInvariant()

            $alvo = [string](Get-JsonProp -Obj $payload -Name "alvo" -Default "")
            if ($alvo.Length -gt 120 -or $alvo -match '[\x00-\x1f\x7f]') {
                Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao $acao -Alvo $alvo -Motivo "Alvo invalido"
                Send-JsonResponse -Response $resp -StatusCode 400 -Payload ([ordered]@{
                    ok         = $false
                    request_id = $requestId
                    codigo     = "ALVO_INVALIDO"
                    erro       = "Campo alvo invalido."
                })
                continue
            }

            if (-not ($ALLOWED_ACTIONS -ccontains $acao)) {
                Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao $acao -Alvo $alvo -Motivo "Acao fora da whitelist MVP"
                Send-JsonResponse -Response $resp -StatusCode 400 -Payload ([ordered]@{
                    ok         = $false
                    request_id = $requestId
                    codigo     = "ACAO_NAO_HABILITADA"
                    erro       = "Acao nao habilitada nesta versao da ponte."
                })
                continue
            }

            # Dispatch estatico fechado (nenhum comando de shell e executado)
            switch -CaseSensitive ($acao) {
                "ping" {
                    $resultPayload = [ordered]@{
                        ok                = $true
                        request_id        = $requestId
                        acao              = "ping"
                        pc_online         = $true
                        codigo            = "OK"
                        hostname          = $env:COMPUTERNAME
                        so                = "windows"
                        versao_ponte      = $BRIDGE_VERSION
                        sessao_interativa = [Environment]::UserInteractive
                        capacidades       = [string[]]@("ping")
                    }
                    Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "ALLOW" -Acao "ping" -Alvo $alvo -Motivo "OK request_id=$requestId"
                    Send-JsonResponse -Response $resp -StatusCode 200 -Payload $resultPayload
                }
                default {
                    Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao $acao -Alvo $alvo -Motivo "Acao nao suportada"
                    Send-JsonResponse -Response $resp -StatusCode 400 -Payload ([ordered]@{
                        ok         = $false
                        request_id = $requestId
                        codigo     = "ACAO_NAO_HABILITADA"
                        erro       = "Acao nao habilitada nesta versao da ponte."
                    })
                }
            }
        } catch {
            Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "ERROR" -Acao "-" -Alvo "-" -Motivo "Erro interno no processamento"
            Send-JsonResponse -Response $resp -StatusCode 500 -Payload ([ordered]@{
                ok     = $false
                codigo = "INTERNAL_ERROR"
                erro   = "Erro interno ao processar requisicao."
            })
        }
    }
} finally {
    try {
        if ($listener.IsListening) { $listener.Stop() }
    } catch {}
    try { $listener.Close() } catch {}
    Write-AuditLog -Path $AuditPath -RemoteIp "local" -Status "INFO" -Acao "shutdown" -Alvo "-" -Motivo "Ponte ATA encerrada"
}
