<#
.SYNOPSIS
    ATA PC Bridge - Receptor HTTP seguro para Windows 11 (v1.1.0).
.DESCRIPTION
    Escuta exclusivamente no IP Tailscale configurado (100.64.0.0/10), valida IP de
    origem antes de rota/metodo (SEC-003), autentica requisicoes via HMAC-SHA256 +
    timestamp (+-30s) + nonce anti-replay (120s), aplica rate limit global e
    sub-rate-limit para abrir_site (5/min), kill switch via arquivo "disabled",
    whitelist estatica de 6 acoes (ping, abrir_site, adicionar_whitelist,
    remover_whitelist, listar_whitelist, listar_perfis_chrome), resolucao dinamica
    de perfis Chrome via Local State (LGPD), lancamento seguro via ProcessStartInfo
    (UseShellExecute=$false), confirm_token de uso unico (120s), CRUD atomico de
    whitelist-sites.json e auditoria rotacionada em audit.log (5 MB x 3).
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

$BRIDGE_VERSION = "1.1.0"
$MAX_BODY_BYTES = 4096
$MAX_ALVO_CHARS = 512
$MAX_PARAMS_JSON_BYTES = 2560
$TIMESTAMP_TOLERANCE_SEC = 30
$NONCE_TTL_SEC = 120
$MAX_NONCE_ENTRIES = 10000
$OPEN_SITE_RATE_LIMIT_PER_MIN = 5
$CONFIRM_TOKEN_TTL_SEC = 120
$MAX_PENDING_CONFIRMS = 100
$AUDIT_MAX_BYTES = 5242880
$AUDIT_MAX_BACKUPS = 3
$WHITELIST_MAX_ENTRIES = 100
$WHITELIST_MAX_BYTES = 65536
$LOCAL_STATE_MAX_BYTES = 10485760

$ALLOWED_ACTIONS = @(
    "ping",
    "abrir_site",
    "adicionar_whitelist",
    "remover_whitelist",
    "listar_whitelist",
    "listar_perfis_chrome"
)

$RESERVED_KEYS = @(
    "__proto__",
    "constructor",
    "prototype",
    "tostring",
    "valueof",
    "hasownproperty",
    "psobject",
    "pstypenames",
    "psbase",
    "psadapted",
    "psextended"
)

$ConfigPath = Join-Path $BaseDir "config.json"
$AuditPath = Join-Path $BaseDir "audit.log"
$DisabledFlagPath = Join-Path $BaseDir "disabled"
$WhitelistPath = Join-Path $BaseDir "whitelist-sites.json"

function Get-JsonProp {
    param(
        [object]$Obj,
        [string]$Name,
        [object]$Default = $null
    )
    if ($null -eq $Obj) { return $Default }
    if ($Obj -is [System.Collections.IDictionary]) {
        if ($Obj.Contains($Name) -and $null -ne $Obj[$Name]) {
            return $Obj[$Name]
        }
        return $Default
    }
    $prop = $Obj.PSObject.Properties[$Name]
    if ($null -eq $prop -or $null -eq $prop.Value) { return $Default }
    return $prop.Value
}

function Test-IsReservedKey {
    param([string]$Key)
    if ([string]::IsNullOrWhiteSpace($Key)) { return $true }
    return ($RESERVED_KEYS -contains $Key.Trim().ToLowerInvariant())
}

function Test-PathNoReparsePoint {
    param(
        [string]$Path,
        [string]$StopAtRoot = ""
    )
    if ([string]::IsNullOrWhiteSpace($Path)) { return $false }
    try {
        $fullPath = [System.IO.Path]::GetFullPath($Path)
    } catch {
        return $false
    }
    $pathRoot = [System.IO.Path]::GetPathRoot($fullPath)
    $stopNorm = ""
    if (-not [string]::IsNullOrWhiteSpace($StopAtRoot)) {
        try {
            $stopFull = [System.IO.Path]::GetFullPath($StopAtRoot)
            $stopRoot = [System.IO.Path]::GetPathRoot($stopFull)
            if ($stopFull.Equals($stopRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
                $stopNorm = $stopFull
            } else {
                $stopNorm = $stopFull.TrimEnd('\')
            }
        } catch {
            $stopNorm = ""
        }
    }

    $current = if ($fullPath.Equals($pathRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
        $fullPath
    } else {
        $fullPath.TrimEnd('\')
    }

    while (-not [string]::IsNullOrWhiteSpace($current)) {
        if ($current.Equals($pathRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
            break
        }
        if ([System.IO.File]::Exists($current) -or [System.IO.Directory]::Exists($current)) {
            $attrs = [System.IO.File]::GetAttributes($current)
            if (($attrs -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
                return $false
            }
        }
        if (-not [string]::IsNullOrWhiteSpace($stopNorm) -and $current.Equals($stopNorm, [System.StringComparison]::OrdinalIgnoreCase)) {
            break
        }
        $parent = [System.IO.Path]::GetDirectoryName($current)
        if ([string]::IsNullOrWhiteSpace($parent) -or
            $parent.Equals($pathRoot, [System.StringComparison]::OrdinalIgnoreCase) -or
            $parent.Equals($current, [System.StringComparison]::OrdinalIgnoreCase)) {
            break
        }
        $current = $parent.TrimEnd('\')
    }
    return $true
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

function Test-LocalBindIpAvailable {
    param([string]$Ip)
    if ([string]::IsNullOrWhiteSpace($Ip)) { return $false }
    $target = $Ip.Trim()
    try {
        $nics = [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()
        foreach ($nic in $nics) {
            if ($nic.OperationalStatus -ne [System.Net.NetworkInformation.OperationalStatus]::Up) {
                continue
            }
            $ipProps = $null
            try {
                $ipProps = $nic.GetIPProperties()
            } catch {
                continue
            }
            if ($null -eq $ipProps -or $null -eq $ipProps.UnicastAddresses) { continue }
            foreach ($ua in $ipProps.UnicastAddresses) {
                if ($null -eq $ua -or $null -eq $ua.Address) { continue }
                if ($ua.Address.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetwork -and
                    $ua.Address.IPAddressToString -eq $target) {
                    return $true
                }
            }
        }
    } catch {
        return $false
    }
    return $false
}

function Remove-Diacritics {
    param([string]$Text)
    if ([string]::IsNullOrEmpty($Text)) { return "" }
    $formD = $Text.Normalize([System.Text.NormalizationForm]::FormD)
    $sb = New-Object System.Text.StringBuilder
    for ($i = 0; $i -lt $formD.Length; $i++) {
        $ch = $formD[$i]
        $cat = [System.Globalization.CharUnicodeInfo]::GetUnicodeCategory($ch)
        if ($cat -ne [System.Globalization.UnicodeCategory]::NonSpacingMark) {
            [void]$sb.Append($ch)
        }
    }
    return $sb.ToString().Normalize([System.Text.NormalizationForm]::FormC)
}

function Normalize-SearchText {
    param([string]$Text)
    if ([string]::IsNullOrWhiteSpace($Text)) { return "" }
    $noAccents = Remove-Diacritics -Text $Text
    $lower = $noAccents.ToLowerInvariant()
    $clean = [System.Text.RegularExpressions.Regex]::Replace($lower, '\s+', ' ').Trim()
    return $clean
}

function Get-WordTokens {
    param([string]$NormalizedText)
    $tokens = New-Object 'System.Collections.Generic.List[string]'
    if ([string]::IsNullOrWhiteSpace($NormalizedText)) { return ,$tokens }
    $rxMatches = [System.Text.RegularExpressions.Regex]::Matches($NormalizedText, '[a-z0-9]+')
    foreach ($m in $rxMatches) {
        $v = $m.Value
        if (-not [string]::IsNullOrEmpty($v) -and (-not $tokens.Contains($v))) {
            $tokens.Add($v)
        }
    }
    return ,$tokens
}

function Normalize-AliasKey {
    param([string]$Alias)
    if ([string]::IsNullOrWhiteSpace($Alias)) { return "" }
    $noAccents = Remove-Diacritics -Text $Alias
    $lower = $noAccents.ToLowerInvariant().Trim()
    $slug = [System.Text.RegularExpressions.Regex]::Replace($lower, '[^a-z0-9_-]+', '-')
    $slug = [System.Text.RegularExpressions.Regex]::Replace($slug, '-{2,}', '-').Trim('-', '_')
    if ($slug.Length -gt 50) {
        $slug = $slug.Substring(0, 50).Trim('-', '_')
    }
    if ([string]::IsNullOrEmpty($slug)) { return "" }
    if ($slug -notmatch '^[a-z0-9][a-z0-9_-]{0,49}$') { return "" }
    if (Test-IsReservedKey -Key $slug) { return "" }
    return $slug
}

function Sanitize-DisplayText {
    param(
        [string]$Value,
        [int]$MaxLen = 80
    )
    if ([string]::IsNullOrWhiteSpace($Value)) { return "" }
    $clean = [System.Text.RegularExpressions.Regex]::Replace($Value, '[\x00-\x1f\x7f]+', ' ')
    $clean = [System.Text.RegularExpressions.Regex]::Replace($clean, '\s+', ' ').Trim()
    if ($clean.Length -gt $MaxLen) {
        return $clean.Substring(0, $MaxLen).Trim()
    }
    return $clean
}

function Sanitize-WhitelistAlias {
    param([string]$Value)
    if ([string]::IsNullOrWhiteSpace($Value)) { return "" }
    if ($Value -match '[\x00-\x1f\x7f]') { return "" }
    $clean = [System.Text.RegularExpressions.Regex]::Replace($Value, '\s+', ' ').Trim()
    # Aparar pontuacao de separacao inicial/final (:, -, ,, ., ;, !, ?, aspas)
    $clean = [System.Text.RegularExpressions.Regex]::Replace($clean, '^[\s:\-,\.;!\?"'']+', '')
    $clean = [System.Text.RegularExpressions.Regex]::Replace($clean, '[\s:\-,\.;!\?"'']+$', '')
    $clean = $clean.Trim()
    if ($clean.Length -lt 2 -or $clean.Length -gt 64) { return "" }
    return $clean
}

function Sanitize-ProfileDisplayName {
    param([string]$Name)
    $clean = Sanitize-DisplayText -Value $Name -MaxLen 80
    if ([string]::IsNullOrEmpty($clean)) { return "" }
    # SG-10 (LGPD): mascarar/remover tudo a partir de '@' se um email aparecer no nome do perfil
    $atIdx = $clean.IndexOf('@')
    if ($atIdx -ge 0) {
        $prefix = $clean.Substring(0, $atIdx).Trim()
        if ([string]::IsNullOrEmpty($prefix)) {
            return "Perfil"
        }
        return $prefix
    }
    return $clean
}

function Sanitize-UrlForAudit {
    param([string]$RawUrl)
    if ([string]::IsNullOrWhiteSpace($RawUrl)) { return "-" }
    $trimmed = $RawUrl.Trim()
    $uri = $null
    if ([System.Uri]::TryCreate($trimmed, [System.UriKind]::Absolute, [ref]$uri)) {
        $scheme = $uri.Scheme.ToLowerInvariant()
        $idnHost = $uri.IdnHost.ToLowerInvariant()
        $portPart = ""
        if (-not $uri.IsDefaultPort -and $uri.Port -gt 0) {
            $portPart = ":$($uri.Port)"
        }
        $pathPart = $uri.AbsolutePath
        if ([string]::IsNullOrEmpty($pathPart)) { $pathPart = "/" }
        return "${scheme}://${idnHost}${portPart}${pathPart}"
    }
    # Fallback para strings com ? ou # que nao parsearam como URI
    $noQuery = [System.Text.RegularExpressions.Regex]::Replace($trimmed, '[?#].*$', '')
    return $noQuery
}

function Sanitize-AuditField {
    param(
        [string]$Value,
        [int]$MaxLen = 120
    )
    if ([string]::IsNullOrEmpty($Value)) { return "-" }
    $clean = $Value
    # SG-08 / SG-10 (SEC-008): remover query (?...) e fragment (#...) de URLs (case-insensitive) e tokens sem esquema
    $urlEvaluator = [System.Text.RegularExpressions.MatchEvaluator]{
        param($m)
        return (Sanitize-UrlForAudit -RawUrl $m.Value)
    }
    $clean = [System.Text.RegularExpressions.Regex]::Replace(
        $clean,
        '(?i)https?://[^\s\|]+',
        $urlEvaluator
    )
    $clean = [System.Text.RegularExpressions.Regex]::Replace(
        $clean,
        '[?#][^\s\|]*',
        ''
    )
    # SG-10: mascarar qualquer endereco de email
    $clean = [System.Text.RegularExpressions.Regex]::Replace(
        $clean,
        '[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}',
        '[email-oculto]'
    )
    $clean = [System.Text.RegularExpressions.Regex]::Replace($clean, '[\x00-\x1f\x7f\|]+', ' ')
    $clean = [System.Text.RegularExpressions.Regex]::Replace($clean, '\s+', ' ').Trim()
    if ([string]::IsNullOrEmpty($clean)) { return "-" }
    if ($clean.Length -gt $MaxLen) {
        return $clean.Substring(0, $MaxLen)
    }
    return $clean
}

function Invoke-AuditLogRotation {
    param([string]$Path)
    try {
        if (-not [System.IO.File]::Exists($Path)) { return }
        $fi = New-Object System.IO.FileInfo($Path)
        if ($fi.Length -lt $AUDIT_MAX_BYTES) { return }

        # Rotacao: .2 -> .3, .1 -> .2, audit.log -> .1 (mantem no maximo 3 arquivos antigos)
        $oldest = "$Path.$AUDIT_MAX_BACKUPS"
        if ([System.IO.File]::Exists($oldest)) {
            [System.IO.File]::Delete($oldest)
        }
        for ($i = ($AUDIT_MAX_BACKUPS - 1); $i -ge 1; $i--) {
            $src = "$Path.$i"
            $dst = "$Path.$($i + 1)"
            if ([System.IO.File]::Exists($src)) {
                if ([System.IO.File]::Exists($dst)) {
                    [System.IO.File]::Delete($dst)
                }
                [System.IO.File]::Move($src, $dst)
            }
        }
        $firstBackup = "$Path.1"
        if ([System.IO.File]::Exists($firstBackup)) {
            [System.IO.File]::Delete($firstBackup)
        }
        [System.IO.File]::Move($Path, $firstBackup)
    } catch {
        # Nunca derrubar a ponte por falha pontual de rotacao de log
    }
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
        Invoke-AuditLogRotation -Path $Path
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

function New-RandomHex {
    param([int]$ByteCount = 16)
    $bytes = New-Object byte[] $ByteCount
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $rng.GetBytes($bytes)
    } finally {
        $rng.Dispose()
    }
    return ([System.BitConverter]::ToString($bytes).Replace("-", "").ToLowerInvariant())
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
        $json = $Payload | ConvertTo-Json -Depth 8 -Compress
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

function Sanitize-ParamObject {
    param([object]$RawParams)
    if ($null -eq $RawParams) {
        return [pscustomobject]@{ Ok = $true; Data = ([ordered]@{}) }
    }
    if (($RawParams -is [System.Array]) -or ($RawParams -is [string]) -or ($RawParams -is [ValueType])) {
        return [pscustomobject]@{ Ok = $false; Data = $null }
    }
    $clean = [ordered]@{}
    foreach ($p in $RawParams.PSObject.Properties) {
        $k = [string]$p.Name
        if (Test-IsReservedKey -Key $k) {
            return [pscustomobject]@{ Ok = $false; Data = $null }
        }
        $clean[$k] = $p.Value
    }
    $serialized = $clean | ConvertTo-Json -Depth 6 -Compress
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    if ($utf8NoBom.GetByteCount($serialized) -gt $MAX_PARAMS_JSON_BYTES) {
        return [pscustomobject]@{ Ok = $false; Data = $null }
    }
    return [pscustomobject]@{ Ok = $true; Data = $clean }
}

# ===== SG-01: Localizacao segura de chrome.exe =====
function Resolve-SafeChromeExe {
    param([string]$ConfiguredPath = "")

    $trustedRoots = New-Object 'System.Collections.Generic.List[string]'
    foreach ($rootCandidate in @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA)) {
        if (-not [string]::IsNullOrWhiteSpace($rootCandidate)) {
            try {
                $normRoot = [System.IO.Path]::GetFullPath($rootCandidate).TrimEnd('\')
                if (-not $trustedRoots.Contains($normRoot)) {
                    $trustedRoots.Add($normRoot)
                }
            } catch {}
        }
    }

    $candidates = New-Object 'System.Collections.Generic.List[string]'

    if (-not [string]::IsNullOrWhiteSpace($ConfiguredPath)) {
        $cfgTrim = $ConfiguredPath.Trim()
        if ([System.IO.Path]::IsPathRooted($cfgTrim)) {
            try {
                $fullCfg = [System.IO.Path]::GetFullPath($cfgTrim)
                if ($fullCfg.EndsWith("\chrome.exe", [System.StringComparison]::OrdinalIgnoreCase)) {
                    foreach ($root in $trustedRoots) {
                        if ($fullCfg.StartsWith($root + "\", [System.StringComparison]::OrdinalIgnoreCase)) {
                            $candidates.Add($fullCfg)
                            break
                        }
                    }
                }
            } catch {}
        }
    }

    foreach ($root in $trustedRoots) {
        $stdPath = Join-Path $root "Google\Chrome\Application\chrome.exe"
        if (-not $candidates.Contains($stdPath)) {
            $candidates.Add($stdPath)
        }
    }

    foreach ($candidate in $candidates) {
        if (-not [System.IO.File]::Exists($candidate)) { continue }
        # Encontrar a raiz confiavel correspondente e rejeitar qualquer ReparsePoint no caminho
        $matchedRoot = ""
        foreach ($root in $trustedRoots) {
            if ($candidate.StartsWith($root + "\", [System.StringComparison]::OrdinalIgnoreCase)) {
                $matchedRoot = $root
                break
            }
        }
        if ([string]::IsNullOrWhiteSpace($matchedRoot)) { continue }
        if (-not (Test-PathNoReparsePoint -Path $candidate -StopAtRoot $matchedRoot)) { continue }
        return $candidate
    }

    return $null
}

# ===== SG-10: Leitura segura de Chrome Local State (FileShare.ReadWrite, LGPD sem credenciais/emails) =====
function Get-ChromeUserDataDir {
    if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) { return "" }
    return (Join-Path $env:LOCALAPPDATA "Google\Chrome\User Data")
}

function Get-ChromeProfiles {
    $userDataDir = Get-ChromeUserDataDir
    if ([string]::IsNullOrWhiteSpace($userDataDir) -or (-not [System.IO.Directory]::Exists($userDataDir))) {
        return [pscustomobject]@{ Ok = $false; Profiles = @(); Error = "Diretorio User Data do Chrome nao encontrado." }
    }
    if (-not (Test-PathNoReparsePoint -Path $userDataDir -StopAtRoot $env:LOCALAPPDATA)) {
        return [pscustomobject]@{ Ok = $false; Profiles = @(); Error = "Diretorio User Data do Chrome invalido (ReparsePoint)." }
    }

    $localStatePath = Join-Path $userDataDir "Local State"
    if (-not [System.IO.File]::Exists($localStatePath)) {
        return [pscustomobject]@{ Ok = $false; Profiles = @(); Error = "Arquivo Local State do Chrome nao encontrado." }
    }
    if (-not (Test-PathNoReparsePoint -Path $localStatePath -StopAtRoot $userDataDir)) {
        return [pscustomobject]@{ Ok = $false; Profiles = @(); Error = "Arquivo Local State invalido (ReparsePoint)." }
    }

    $fi = New-Object System.IO.FileInfo($localStatePath)
    if ($fi.Length -le 0 -or $fi.Length -gt $LOCAL_STATE_MAX_BYTES) {
        return [pscustomobject]@{ Ok = $false; Profiles = @(); Error = "Arquivo Local State fora do tamanho esperado." }
    }

    $jsonText = ""
    $fs = $null
    $sr = $null
    try {
        $fs = New-Object System.IO.FileStream(
            $localStatePath,
            [System.IO.FileMode]::Open,
            [System.IO.FileAccess]::Read,
            [System.IO.FileShare]::ReadWrite
        )
        $sr = New-Object System.IO.StreamReader($fs, [System.Text.Encoding]::UTF8, $true)
        $jsonText = $sr.ReadToEnd()
    } catch {
        return [pscustomobject]@{ Ok = $false; Profiles = @(); Error = "Falha ao ler Local State do Chrome." }
    } finally {
        if ($null -ne $sr) { $sr.Dispose() }
        if ($null -ne $fs) { $fs.Dispose() }
    }

    $parsed = $null
    try {
        $parsed = $jsonText | ConvertFrom-Json
    } catch {
        return [pscustomobject]@{ Ok = $false; Profiles = @(); Error = "Arquivo Local State com JSON invalido." }
    }

    $profileNode = Get-JsonProp -Obj $parsed -Name "profile" -Default $null
    $infoCache = Get-JsonProp -Obj $profileNode -Name "info_cache" -Default $null
    if ($null -eq $infoCache) {
        return [pscustomobject]@{ Ok = $false; Profiles = @(); Error = "Secao profile.info_cache ausente no Local State." }
    }

    $profiles = New-Object 'System.Collections.Generic.List[object]'
    foreach ($prop in $infoCache.PSObject.Properties) {
        $dirKey = [string]$prop.Name
        # SG-02 / SG-10: aceitar apenas chaves estritas de diretorio de perfil
        if ($dirKey -cnotmatch '^(Default|Profile [1-9]\d{0,2})$') {
            continue
        }
        $profDirFull = Join-Path $userDataDir $dirKey
        if (-not [System.IO.Directory]::Exists($profDirFull)) {
            continue
        }
        if (-not (Test-PathNoReparsePoint -Path $profDirFull -StopAtRoot $userDataDir)) {
            continue
        }

        $entry = $prop.Value
        # SG-10: ler EXCLUSIVAMENTE name, shortcut_name e gaia_name (nunca ler chaves sensiveis ou credenciais)
        $rawName = [string](Get-JsonProp -Obj $entry -Name "name" -Default "")
        $rawShortcut = [string](Get-JsonProp -Obj $entry -Name "shortcut_name" -Default "")
        $rawGaia = [string](Get-JsonProp -Obj $entry -Name "gaia_name" -Default "")

        $safeName = Sanitize-ProfileDisplayName -Name $rawName
        $safeShortcut = Sanitize-ProfileDisplayName -Name $rawShortcut
        $safeGaia = Sanitize-ProfileDisplayName -Name $rawGaia

        if ([string]::IsNullOrWhiteSpace($safeName)) {
            if (-not [string]::IsNullOrWhiteSpace($safeShortcut)) {
                $safeName = $safeShortcut
            } else {
                $safeName = $dirKey
            }
        }

        $profiles.Add([pscustomobject]@{
            dir                  = $dirKey
            name                 = $safeName
            shortcut_name        = $safeShortcut
            gaia_name_match_only = $safeGaia
        })
    }

    if ($profiles.Count -eq 0) {
        return [pscustomobject]@{ Ok = $false; Profiles = @(); Error = "Nenhum perfil fisico valido do Chrome encontrado." }
    }

    $sorted = [object[]]@($profiles | Sort-Object -Property @{ Expression = { $_.name.ToLowerInvariant() } }, @{ Expression = { $_.dir } })
    return [pscustomobject]@{ Ok = $true; Profiles = $sorted; Error = "" }
}

function Get-ProfileAliasesNormalized {
    param([object]$ProfileObj)
    $list = New-Object 'System.Collections.Generic.List[string]'
    foreach ($v in @($ProfileObj.dir, $ProfileObj.name, $ProfileObj.shortcut_name, $ProfileObj.gaia_name_match_only)) {
        $n = Normalize-SearchText -Text ([string]$v)
        if (-not [string]::IsNullOrWhiteSpace($n) -and (-not $list.Contains($n))) {
            $list.Add($n)
        }
    }
    return ,$list
}

function Resolve-ChromeProfile {
    param(
        [string]$Query,
        [object[]]$Profiles
    )
    $qNorm = Normalize-SearchText -Text $Query
    if ([string]::IsNullOrWhiteSpace($qNorm) -or $null -eq $Profiles -or $Profiles.Count -eq 0) {
        return [pscustomobject]@{ Status = "NOT_FOUND"; Profile = $null; Candidates = @() }
    }

    # Camada 1: Match exato normalizado (dir, name, shortcut_name, gaia_name_match_only)
    $exactMatches = New-Object 'System.Collections.Generic.List[object]'
    foreach ($p in $Profiles) {
        $aliases = Get-ProfileAliasesNormalized -ProfileObj $p
        if ($aliases.Contains($qNorm)) {
            $exactMatches.Add($p)
        }
    }
    if ($exactMatches.Count -eq 1) {
        return [pscustomobject]@{ Status = "OK"; Profile = $exactMatches[0]; Candidates = @($exactMatches.ToArray()) }
    }
    if ($exactMatches.Count -gt 1) {
        return [pscustomobject]@{ Status = "AMBIGUOUS"; Profile = $null; Candidates = @($exactMatches.ToArray()) }
    }

    # Camada 2: Todos os tokens da consulta como palavras inteiras
    $qTokens = Get-WordTokens -NormalizedText $qNorm
    if ($qTokens.Count -gt 0) {
        $tokenMatches = New-Object 'System.Collections.Generic.List[object]'
        foreach ($p in $Profiles) {
            $aliases = Get-ProfileAliasesNormalized -ProfileObj $p
            $pTokens = New-Object 'System.Collections.Generic.List[string]'
            foreach ($a in $aliases) {
                $aToks = Get-WordTokens -NormalizedText $a
                foreach ($t in $aToks) {
                    if (-not $pTokens.Contains($t)) { $pTokens.Add($t) }
                }
            }
            $allPresent = $true
            foreach ($qt in $qTokens) {
                if (-not $pTokens.Contains($qt)) {
                    $allPresent = $false
                    break
                }
            }
            if ($allPresent) {
                $tokenMatches.Add($p)
            }
        }
        if ($tokenMatches.Count -eq 1) {
            return [pscustomobject]@{ Status = "OK"; Profile = $tokenMatches[0]; Candidates = @($tokenMatches.ToArray()) }
        }
        if ($tokenMatches.Count -gt 1) {
            return [pscustomobject]@{ Status = "AMBIGUOUS"; Profile = $null; Candidates = @($tokenMatches.ToArray()) }
        }

        # Camada 3a: Prefixo de token (somente se Camadas 1 e 2 = 0)
        $prefixMatches = New-Object 'System.Collections.Generic.List[object]'
        foreach ($p in $Profiles) {
            $aliases = Get-ProfileAliasesNormalized -ProfileObj $p
            $pTokens = New-Object 'System.Collections.Generic.List[string]'
            foreach ($a in $aliases) {
                $aToks = Get-WordTokens -NormalizedText $a
                foreach ($t in $aToks) {
                    if (-not $pTokens.Contains($t)) { $pTokens.Add($t) }
                }
            }
            $allPrefix = $true
            foreach ($qt in $qTokens) {
                $foundTok = $false
                foreach ($pt in $pTokens) {
                    if ($pt.StartsWith($qt, [System.StringComparison]::Ordinal)) {
                        $foundTok = $true
                        break
                    }
                }
                if (-not $foundTok) {
                    $allPrefix = $false
                    break
                }
            }
            if ($allPrefix) {
                $prefixMatches.Add($p)
            }
        }
        if ($prefixMatches.Count -eq 1) {
            return [pscustomobject]@{ Status = "OK"; Profile = $prefixMatches[0]; Candidates = @($prefixMatches.ToArray()) }
        }
        if ($prefixMatches.Count -gt 1) {
            return [pscustomobject]@{ Status = "AMBIGUOUS"; Profile = $null; Candidates = @($prefixMatches.ToArray()) }
        }
    }

    # Camada 3b: Substring em qualquer alias (somente se Camadas 1, 2 e 3a = 0)
    $subMatches = New-Object 'System.Collections.Generic.List[object]'
    foreach ($p in $Profiles) {
        $aliases = Get-ProfileAliasesNormalized -ProfileObj $p
        $matched = $false
        foreach ($a in $aliases) {
            if ($a.Contains($qNorm)) {
                $matched = $true
                break
            }
        }
        if ($matched) {
            $subMatches.Add($p)
        }
    }
    if ($subMatches.Count -eq 1) {
        return [pscustomobject]@{ Status = "OK"; Profile = $subMatches[0]; Candidates = @($subMatches.ToArray()) }
    }
    if ($subMatches.Count -gt 1) {
        return [pscustomobject]@{ Status = "AMBIGUOUS"; Profile = $null; Candidates = @($subMatches.ToArray()) }
    }

    # Camada 4: Nao encontrado
    return [pscustomobject]@{ Status = "NOT_FOUND"; Profile = $null; Candidates = @() }
}

function Format-ProfileCandidates {
    param([object[]]$Candidates)
    # SEC-007 (LGPD / SG-10): emitir apenas 'nome' (e 'diretorio' somente se houver nomes duplicados); nunca expor gaia_name
    $nameCounts = @{}
    foreach ($c in @($Candidates)) {
        $k = ([string]$c.name).ToLowerInvariant()
        if ($nameCounts.ContainsKey($k)) {
            $nameCounts[$k] = $nameCounts[$k] + 1
        } else {
            $nameCounts[$k] = 1
        }
    }
    $out = New-Object 'System.Collections.Generic.List[object]'
    foreach ($c in @($Candidates)) {
        $k = ([string]$c.name).ToLowerInvariant()
        $item = [ordered]@{
            nome = [string]$c.name
        }
        if ($nameCounts[$k] -gt 1) {
            $item["diretorio"] = [string]$c.dir
        }
        $out.Add($item)
    }
    return ,([object[]]@($out.ToArray()))
}

function Get-AvailableProfileNames {
    param([object[]]$Profiles)
    $names = New-Object 'System.Collections.Generic.List[string]'
    foreach ($p in @($Profiles)) {
        $names.Add([string]$p.name)
    }
    return ,([string[]]@($names.ToArray()))
}

# ===== SG-03 / SG-04: Validacao estrita de URL (Decisoes 2-A e 3-A) =====
function Get-CanonicalHostForOrigin {
    param([string]$IdnHost)
    $h = $IdnHost.ToLowerInvariant().Trim('[', ']')
    if ($h.StartsWith("www.", [System.StringComparison]::Ordinal)) {
        $rest = $h.Substring(4)
        if ($rest.Contains(".")) {
            return $rest
        }
    }
    return $h
}

function Get-OriginKeyFromUri {
    param([System.Uri]$Uri)
    $scheme = $Uri.Scheme.ToLowerInvariant()
    $canonHost = Get-CanonicalHostForOrigin -IdnHost $Uri.IdnHost
    return "${scheme}://${canonHost}:$($Uri.Port)"
}

function Get-SuggestedAliasFromHost {
    param([string]$IdnHost)
    $h = Get-CanonicalHostForOrigin -IdnHost $IdnHost
    $ipObj = $null
    if ([System.Net.IPAddress]::TryParse($h, [ref]$ipObj)) {
        return (Normalize-AliasKey -Alias ("site-" + $h.Replace('.', '-').Replace(':', '-')))
    }
    $parts = $h.Split('.')
    if ($parts.Length -ge 2) {
        $cand = Normalize-AliasKey -Alias $parts[0]
        if (-not [string]::IsNullOrEmpty($cand)) { return $cand }
    }
    $fallback = Normalize-AliasKey -Alias $h
    if (-not [string]::IsNullOrEmpty($fallback)) { return $fallback }
    return "site"
}

function Test-HasDangerousUrlChars {
    param([string]$Text)
    if ([string]::IsNullOrEmpty($Text)) { return $true }
    if ($Text.Length -gt $MAX_ALVO_CHARS) { return $true }
    if ($Text.StartsWith("-", [System.StringComparison]::Ordinal)) { return $true }
    if ($Text.StartsWith("\\", [System.StringComparison]::Ordinal) -or $Text.StartsWith("//", [System.StringComparison]::Ordinal)) { return $true }
    if ($Text -match '[\s\x00-\x1f\x7f"''`$|;<>\\^]') { return $true }
    if ($Text -imatch '%00|%0a|%0d') { return $true }
    return $false
}

function Validate-AndNormalizeUrl {
    param(
        [string]$RawUrl,
        [bool]$AllowLanHttp = $false,
        [string]$SelfBindIp = ""
    )
    if ([string]::IsNullOrWhiteSpace($RawUrl)) {
        return [pscustomobject]@{ Ok = $false; StatusCode = 400; Code = "URL_INVALIDA"; Error = "URL ausente."; LooksLikeUrl = $false }
    }
    $u = $RawUrl.Trim()

    if (Test-HasDangerousUrlChars -Text $u) {
        # Distincao limpa entre apelido com espacos (sem URL e sem caracteres perigosos) vs URL/entrada perigosa (SG-02/SG-03)
        $hasNonSpaceDanger = (
            ($u.Length -gt $MAX_ALVO_CHARS) -or
            $u.StartsWith("-", [System.StringComparison]::Ordinal) -or
            $u.StartsWith("\\", [System.StringComparison]::Ordinal) -or
            $u.StartsWith("//", [System.StringComparison]::Ordinal) -or
            ($u -match '[\x00-\x1f\x7f"''`$|;<>\\^]') -or
            ($u -imatch '%00|%0a|%0d') -or
            ($u -match '(?:^|\s)--')
        )
        $resemblesUrl = (
            ($u -imatch '^[a-z][a-z0-9+\-.]*:') -or
            ($u -imatch '(?:^|\s)[a-z0-9.-]+\.[a-z]{2,}(?:[:/\s]|$)') -or
            ($u.Contains("://")) -or
            ($u.StartsWith("//", [System.StringComparison]::Ordinal))
        )
        if ((-not $hasNonSpaceDanger) -and (-not $resemblesUrl) -and ($u -match '\s')) {
            return [pscustomobject]@{ Ok = $false; StatusCode = 400; Code = "URL_INVALIDA"; Error = "Endereco informado nao e uma URL valida."; LooksLikeUrl = $false }
        }
        return [pscustomobject]@{ Ok = $false; StatusCode = 400; Code = "URL_INVALIDA"; Error = "URL contem caracteres ou formato nao permitido."; LooksLikeUrl = $true }
    }

    $candidate = $u
    $looksLikeUrl = $false
    if ($u -imatch '^[a-z][a-z0-9+\-.]*:') {
        $looksLikeUrl = $true
        # Se parecer host:porta (sem ://), so normaliza se for dominio valido com porta
        if ($u -notmatch '^[a-zA-Z][a-zA-Z0-9+\-.]*://') {
            if ($u -match '^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}:\d{1,5}(?:/.*)?$') {
                $candidate = "https://$u"
            } else {
                return [pscustomobject]@{ Ok = $false; StatusCode = 400; Code = "URL_INVALIDA"; Error = "Esquema de URL nao permitido."; LooksLikeUrl = $true }
            }
        }
    } else {
        # Normalizar dominio sem esquema adicionando https:// apenas se parecer dominio valido
        if ($u -match '^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?::\d{1,5})?(?:/.*)?$' -and
            (-not $u.StartsWith(".")) -and (-not $u.Contains(".."))) {
            $looksLikeUrl = $true
            $candidate = "https://$u"
        } else {
            return [pscustomobject]@{ Ok = $false; StatusCode = 400; Code = "URL_INVALIDA"; Error = "Endereco informado nao e uma URL valida."; LooksLikeUrl = $false }
        }
    }

    # Rejeitar '&' fora da query string (antes de '?')
    $qIdx = $candidate.IndexOf('?')
    $preQuery = if ($qIdx -ge 0) { $candidate.Substring(0, $qIdx) } else { $candidate }
    if ($preQuery.Contains("&")) {
        return [pscustomobject]@{ Ok = $false; StatusCode = 400; Code = "URL_INVALIDA"; Error = "URL contem caractere nao permitido fora da query string."; LooksLikeUrl = $true }
    }

    $uri = $null
    if (-not [System.Uri]::TryCreate($candidate, [System.UriKind]::Absolute, [ref]$uri)) {
        return [pscustomobject]@{ Ok = $false; StatusCode = 400; Code = "URL_INVALIDA"; Error = "URL malformada."; LooksLikeUrl = $looksLikeUrl }
    }

    if (-not [string]::IsNullOrEmpty($uri.UserInfo)) {
        return [pscustomobject]@{ Ok = $false; StatusCode = 400; Code = "URL_INVALIDA"; Error = "URLs com credenciais (user@host) sao proibidas."; LooksLikeUrl = $true }
    }

    $scheme = $uri.Scheme.ToLowerInvariant()
    if ($scheme -ne "https" -and $scheme -ne "http") {
        return [pscustomobject]@{ Ok = $false; StatusCode = 400; Code = "URL_INVALIDA"; Error = "Esquema '$scheme' nao permitido."; LooksLikeUrl = $true }
    }

    if ($uri.Port -lt 1 -or $uri.Port -gt 65535) {
        return [pscustomobject]@{ Ok = $false; StatusCode = 400; Code = "URL_INVALIDA"; Error = "Porta de URL invalida."; LooksLikeUrl = $true }
    }

    $idnHost = $uri.IdnHost.ToLowerInvariant()
    $hostClean = $idnHost.Trim('[', ']')
    if ([string]::IsNullOrWhiteSpace($hostClean)) {
        return [pscustomobject]@{ Ok = $false; StatusCode = 400; Code = "URL_INVALIDA"; Error = "Host da URL ausente."; LooksLikeUrl = $true }
    }

    # Bloqueios permanentes (independente de AllowLanHttp)
    if ($hostClean -eq "localhost" -or $hostClean.EndsWith(".localhost", [System.StringComparison]::Ordinal)) {
        return [pscustomobject]@{ Ok = $false; StatusCode = 400; Code = "URL_INVALIDA"; Error = "Enderecos localhost sao bloqueados por seguranca."; LooksLikeUrl = $true }
    }
    if (-not [string]::IsNullOrWhiteSpace($SelfBindIp) -and $hostClean -eq $SelfBindIp.Trim()) {
        return [pscustomobject]@{ Ok = $false; StatusCode = 400; Code = "URL_INVALIDA"; Error = "Endereco reservado da ponte e bloqueado."; LooksLikeUrl = $true }
    }

    # Bloquear IPs ofuscados em formato inteiro/hex/octal
    if ($hostClean -match '^\d+$' -or $hostClean -match '^0x[0-9a-f]+$') {
        return [pscustomobject]@{ Ok = $false; StatusCode = 400; Code = "URL_INVALIDA"; Error = "Formato de host numerico ofuscado bloqueado."; LooksLikeUrl = $true }
    }

    $isPrivateLan = $false
    $ipObj = $null
    if ([System.Net.IPAddress]::TryParse($hostClean, [ref]$ipObj)) {
        if ($ipObj.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetworkV6) {
            if ($ipObj.IsIPv4MappedToIPv6) {
                $ipObj = $ipObj.MapToIPv4()
            } else {
                $b6 = $ipObj.GetAddressBytes()
                $isUnspecified = $true
                for ($i = 0; $i -lt 16; $i++) { if ($b6[$i] -ne 0) { $isUnspecified = $false; break } }
                # QA-06b: bloquear IPv6 IPv4-compativel legado ::/96 (12 primeiros bytes zero, ex.: [::127.0.0.1])
                $isIpv4Compat6 = $true
                for ($i = 0; $i -lt 12; $i++) { if ($b6[$i] -ne 0) { $isIpv4Compat6 = $false; break } }
                $isLoopback6 = [System.Net.IPAddress]::IsLoopback($ipObj)
                $isLinkLocal6 = ($b6[0] -eq 0xfe -and (($b6[1] -band 0xc0) -eq 0x80))
                $isUniqueLocal6 = (($b6[0] -band 0xfe) -eq 0xfc)
                $isMulticast6 = ($b6[0] -eq 0xff)
                if ($isUnspecified -or $isIpv4Compat6 -or $isLoopback6 -or $isLinkLocal6 -or $isUniqueLocal6 -or $isMulticast6) {
                    return [pscustomobject]@{ Ok = $false; StatusCode = 400; Code = "URL_INVALIDA"; Error = "Endereco IPv6 local ou reservado bloqueado."; LooksLikeUrl = $true }
                }
            }
        }
        if ($ipObj.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetwork) {
            # Exigir IPv4 canonico (sem zeros a esquerda / short form)
            if ($ipObj.IPAddressToString -ne $hostClean -and (-not $hostClean.Contains(":"))) {
                return [pscustomobject]@{ Ok = $false; StatusCode = 400; Code = "URL_INVALIDA"; Error = "Endereco IPv4 nao canonico bloqueado."; LooksLikeUrl = $true }
            }
            $b = $ipObj.GetAddressBytes()
            $o0 = [int]$b[0]; $o1 = [int]$b[1]
            # Sempre bloqueados: 0.0.0.0/8, 127.0.0.0/8, 169.254.0.0/16, 100.64.0.0/10 (Tailscale), >=224
            if ($o0 -eq 0 -or $o0 -eq 127 -or ($o0 -eq 169 -and $o1 -eq 254) -or ($o0 -eq 100 -and $o1 -ge 64 -and $o1 -le 127) -or $o0 -ge 224) {
                return [pscustomobject]@{ Ok = $false; StatusCode = 400; Code = "URL_INVALIDA"; Error = "Faixa de IP bloqueada pela politica de seguranca."; LooksLikeUrl = $true }
            }
            # RFC-1918: 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16
            if ($o0 -eq 10 -or ($o0 -eq 172 -and $o1 -ge 16 -and $o1 -le 31) -or ($o0 -eq 192 -and $o1 -eq 168)) {
                $isPrivateLan = $true
            }
        }
    } else {
        # Rejeitar IPv4 parcial/octal que nao passou pelo TryParse canonico
        if ($hostClean -match '^\d+(\.\d+){1,3}$') {
            return [pscustomobject]@{ Ok = $false; StatusCode = 400; Code = "URL_INVALIDA"; Error = "Endereco IPv4 invalido."; LooksLikeUrl = $true }
        }
        if ($hostClean -notmatch '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$') {
            return [pscustomobject]@{ Ok = $false; StatusCode = 400; Code = "URL_INVALIDA"; Error = "Nome de dominio invalido."; LooksLikeUrl = $true }
        }
        # Rejeitar TLD puramente numerico
        $lastLabel = $hostClean.Split('.')[-1]
        if ($lastLabel -match '^\d+$') {
            return [pscustomobject]@{ Ok = $false; StatusCode = 400; Code = "URL_INVALIDA"; Error = "Dominio com TLD numerico invalido."; LooksLikeUrl = $true }
        }
    }

    $isLanOrHttp = ($scheme -eq "http" -or $isPrivateLan)
    if ($isLanOrHttp -and (-not $AllowLanHttp)) {
        return [pscustomobject]@{
            Ok           = $false
            StatusCode   = 400
            Code         = "URL_REQUER_WHITELIST"
            Error        = "Enderecos http:// ou de rede local (LAN) precisam ser adicionados na whitelist antes de abrir."
            LooksLikeUrl = $true
        }
    }

    $canonicalUrl = $uri.AbsoluteUri
    if (Test-HasDangerousUrlChars -Text $canonicalUrl) {
        return [pscustomobject]@{ Ok = $false; StatusCode = 400; Code = "URL_INVALIDA"; Error = "URL canonica contem caracteres nao permitidos."; LooksLikeUrl = $true }
    }

    $hostExibicao = $idnHost
    if (-not $uri.IsDefaultPort) {
        $hostExibicao = "${idnHost}:$($uri.Port)"
    }

    return [pscustomobject]@{
        Ok             = $true
        StatusCode     = 200
        Code           = "OK"
        Error          = ""
        LooksLikeUrl   = $true
        Uri            = $uri
        CanonicalUrl   = $canonicalUrl
        Scheme         = $scheme
        IdnHost        = $idnHost
        Port           = $uri.Port
        OriginKey      = (Get-OriginKeyFromUri -Uri $uri)
        HostExibicao   = $hostExibicao
        Punycode       = $idnHost.Contains("xn--")
        IsLanOrHttp    = $isLanOrHttp
        SuggestedAlias = (Get-SuggestedAliasFromHost -IdnHost $idnHost)
    }
}

# ===== SG-09: CRUD atomico de whitelist-sites.json =====
function Read-WhitelistSafe {
    param(
        [string]$Dir,
        [string]$FilePath
    )
    if (-not (Test-PathNoReparsePoint -Path $Dir -StopAtRoot $env:LOCALAPPDATA)) {
        return [pscustomobject]@{ Ok = $false; Sites = $null; Error = "Diretorio da ponte invalido (ReparsePoint)." }
    }
    if (-not [System.IO.File]::Exists($FilePath)) {
        return [pscustomobject]@{ Ok = $true; Sites = ([ordered]@{}); Error = "" }
    }
    if (-not (Test-PathNoReparsePoint -Path $FilePath -StopAtRoot $Dir)) {
        return [pscustomobject]@{ Ok = $false; Sites = $null; Error = "Arquivo whitelist-sites.json invalido (ReparsePoint)." }
    }

    $fi = New-Object System.IO.FileInfo($FilePath)
    if ($fi.Length -gt $WHITELIST_MAX_BYTES) {
        return [pscustomobject]@{ Ok = $false; Sites = $null; Error = "Arquivo whitelist-sites.json excede o limite de 64 KB." }
    }

    $raw = ""
    try {
        $raw = [System.IO.File]::ReadAllText($FilePath, [System.Text.Encoding]::UTF8)
    } catch {
        return [pscustomobject]@{ Ok = $false; Sites = $null; Error = "Falha ao ler whitelist-sites.json." }
    }
    if ([string]::IsNullOrWhiteSpace($raw)) {
        return [pscustomobject]@{ Ok = $false; Sites = $null; Error = "Arquivo whitelist-sites.json esta vazio." }
    }

    $parsed = $null
    try {
        $parsed = $raw | ConvertFrom-Json
    } catch {
        return [pscustomobject]@{ Ok = $false; Sites = $null; Error = "Arquivo whitelist-sites.json com JSON corrompido." }
    }
    if ($null -eq $parsed -or ($parsed -is [System.Array])) {
        return [pscustomobject]@{ Ok = $false; Sites = $null; Error = "Estrutura de whitelist-sites.json invalida." }
    }

    $sitesNode = Get-JsonProp -Obj $parsed -Name "sites" -Default $null
    if ($null -eq $sitesNode -or ($sitesNode -is [System.Array]) -or ($sitesNode -is [string]) -or ($sitesNode -is [ValueType])) {
        return [pscustomobject]@{ Ok = $false; Sites = $null; Error = "Secao 'sites' ausente ou invalida em whitelist-sites.json." }
    }

    $sitesMap = [ordered]@{}
    foreach ($prop in $sitesNode.PSObject.Properties) {
        $rawKey = [string]$prop.Name
        if (Test-IsReservedKey -Key $rawKey) {
            return [pscustomobject]@{ Ok = $false; Sites = $null; Error = "Chave reservada detectada em whitelist-sites.json." }
        }
        $normKey = Normalize-AliasKey -Alias $rawKey
        if ([string]::IsNullOrEmpty($normKey)) {
            return [pscustomobject]@{ Ok = $false; Sites = $null; Error = "Chave de site invalida em whitelist-sites.json." }
        }
        $val = $prop.Value
        $entryUrl = ([string](Get-JsonProp -Obj $val -Name "url" -Default "")).Trim()
        if ([string]::IsNullOrWhiteSpace($entryUrl)) {
            return [pscustomobject]@{ Ok = $false; Sites = $null; Error = "Entrada sem URL em whitelist-sites.json." }
        }
        $entryApelido = Sanitize-DisplayText -Value ([string](Get-JsonProp -Obj $val -Name "apelido" -Default $normKey)) -MaxLen 60
        if ([string]::IsNullOrWhiteSpace($entryApelido)) { $entryApelido = $normKey }
        $entryPerfil = Sanitize-DisplayText -Value ([string](Get-JsonProp -Obj $val -Name "perfil_padrao" -Default "")) -MaxLen 80
        $entryCriado = [string](Get-JsonProp -Obj $val -Name "criado_em" -Default "")
        $entryAtualizado = [string](Get-JsonProp -Obj $val -Name "atualizado_em" -Default "")
        $entryOrigem = [string](Get-JsonProp -Obj $val -Name "origem" -Default "chat")

        $sitesMap[$normKey] = [ordered]@{
            apelido       = $entryApelido
            url           = $entryUrl
            perfil_padrao = $entryPerfil
            criado_em     = $entryCriado
            atualizado_em = $entryAtualizado
            origem        = $entryOrigem
        }
        if ($sitesMap.Count -gt $WHITELIST_MAX_ENTRIES) {
            return [pscustomobject]@{ Ok = $false; Sites = $null; Error = "whitelist-sites.json excede o limite de $WHITELIST_MAX_ENTRIES sites." }
        }
    }

    return [pscustomobject]@{ Ok = $true; Sites = $sitesMap; Error = "" }
}

function Save-WhitelistAtomic {
    param(
        [string]$Dir,
        [string]$FilePath,
        [System.Collections.IDictionary]$SitesMap
    )
    if (-not (Test-PathNoReparsePoint -Path $Dir -StopAtRoot $env:LOCALAPPDATA)) {
        throw "Diretorio base invalido (ReparsePoint)."
    }
    if ([System.IO.File]::Exists($FilePath) -and (-not (Test-PathNoReparsePoint -Path $FilePath -StopAtRoot $Dir))) {
        throw "Arquivo whitelist-sites.json invalido (ReparsePoint)."
    }
    if ($SitesMap.Count -gt $WHITELIST_MAX_ENTRIES) {
        throw "Limite maximo de $WHITELIST_MAX_ENTRIES sites excedido."
    }

    $sortedKeys = @($SitesMap.Keys | Sort-Object)
    $orderedSites = [ordered]@{}
    foreach ($k in $sortedKeys) {
        if (Test-IsReservedKey -Key $k) {
            throw "Chave reservada nao permitida."
        }
        $orderedSites[$k] = $SitesMap[$k]
    }

    $doc = [ordered]@{
        versao        = 1
        atualizado_em = [DateTimeOffset]::UtcNow.ToString("yyyy-MM-ddTHH:mm:ssZ")
        sites         = $orderedSites
    }

    $jsonText = ($doc | ConvertTo-Json -Depth 6) + [Environment]::NewLine
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $byteCount = $utf8NoBom.GetByteCount($jsonText)
    if ($byteCount -gt $WHITELIST_MAX_BYTES) {
        throw "whitelist-sites.json excede o limite maximo de 64 KB."
    }

    $tmpPath = Join-Path $Dir ("whitelist-sites." + [guid]::NewGuid().ToString("N") + ".tmp")
    $bakPath = Join-Path $Dir "whitelist-sites.json.bak"
    try {
        [System.IO.File]::WriteAllText($tmpPath, $jsonText, $utf8NoBom)
        # Validar JSON gravado antes de substituir o arquivo oficial
        $verifyText = [System.IO.File]::ReadAllText($tmpPath, [System.Text.Encoding]::UTF8)
        [void]($verifyText | ConvertFrom-Json)

        if ([System.IO.File]::Exists($FilePath)) {
            if ([System.IO.File]::Exists($bakPath) -and (-not (Test-PathNoReparsePoint -Path $bakPath -StopAtRoot $Dir))) {
                throw "Arquivo de backup invalido (ReparsePoint)."
            }
            [System.IO.File]::Replace($tmpPath, $FilePath, $bakPath, $true)
        } else {
            [System.IO.File]::Move($tmpPath, $FilePath)
        }
    } catch {
        if ([System.IO.File]::Exists($tmpPath)) {
            try { [System.IO.File]::Delete($tmpPath) } catch {}
        }
        throw
    }
}

function Find-WhitelistEntryByAlias {
    param(
        [System.Collections.IDictionary]$SitesMap,
        [string]$Query
    )
    if ([string]::IsNullOrWhiteSpace($Query) -or $null -eq $SitesMap -or $SitesMap.Count -eq 0) {
        return $null
    }
    $keyNorm = Normalize-AliasKey -Alias $Query
    if (-not [string]::IsNullOrEmpty($keyNorm) -and $SitesMap.Contains($keyNorm)) {
        return [pscustomobject]@{ Key = $keyNorm; Entry = $SitesMap[$keyNorm] }
    }
    $qNorm = Normalize-SearchText -Text $Query
    foreach ($k in $SitesMap.Keys) {
        $entry = $SitesMap[$k]
        $apelidoNorm = Normalize-SearchText -Text ([string]$entry["apelido"])
        if ($apelidoNorm -eq $qNorm) {
            return [pscustomobject]@{ Key = $k; Entry = $entry }
        }
    }
    return $null
}

function Find-WhitelistEntryByOrigin {
    param(
        [System.Collections.IDictionary]$SitesMap,
        [string]$OriginKey,
        [string]$SelfBindIp
    )
    if ([string]::IsNullOrWhiteSpace($OriginKey) -or $null -eq $SitesMap -or $SitesMap.Count -eq 0) {
        return $null
    }
    foreach ($k in $SitesMap.Keys) {
        $entry = $SitesMap[$k]
        $v = Validate-AndNormalizeUrl -RawUrl ([string]$entry["url"]) -AllowLanHttp $true -SelfBindIp $SelfBindIp
        if ($v.Ok -and ($v.OriginKey -ceq $OriginKey)) {
            return [pscustomobject]@{ Key = $k; Entry = $entry; UrlInfo = $v }
        }
    }
    return $null
}

# ===== SG-02: Lancamento seguro do Google Chrome via ProcessStartInfo =====
function Start-ChromeSafe {
    param(
        [string]$ChromeExe,
        [string]$ProfileDir,
        [string]$SafeUrl
    )
    if ([string]::IsNullOrWhiteSpace($ChromeExe) -or (-not [System.IO.File]::Exists($ChromeExe))) {
        throw "Binario do Chrome indisponivel."
    }
    $fullChromeExe = [System.IO.Path]::GetFullPath($ChromeExe)
    $matchedChromeRoot = ""
    foreach ($rootCandidate in @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA)) {
        if (-not [string]::IsNullOrWhiteSpace($rootCandidate)) {
            $normRoot = [System.IO.Path]::GetFullPath($rootCandidate).TrimEnd('\')
            if ($fullChromeExe.StartsWith($normRoot + "\", [System.StringComparison]::OrdinalIgnoreCase)) {
                $matchedChromeRoot = $normRoot
                break
            }
        }
    }
    if ([string]::IsNullOrWhiteSpace($matchedChromeRoot)) {
        throw "Binario do Chrome fora dos diretorios confiaveis."
    }
    if (-not (Test-PathNoReparsePoint -Path $fullChromeExe -StopAtRoot $matchedChromeRoot)) {
        throw "Binario do Chrome invalido (ReparsePoint)."
    }
    if ($ProfileDir -cnotmatch '^(Default|Profile [1-9]\d{0,2})$') {
        throw "Diretorio de perfil do Chrome invalido."
    }
    $userDataDir = Get-ChromeUserDataDir
    $profFullPath = Join-Path $userDataDir $ProfileDir
    if (-not [System.IO.Directory]::Exists($profFullPath) -or (-not (Test-PathNoReparsePoint -Path $profFullPath -StopAtRoot $userDataDir))) {
        throw "Pasta fisica do perfil do Chrome invalida."
    }
    if (Test-HasDangerousUrlChars -Text $SafeUrl) {
        throw "URL insegura rejeitada antes do lancamento."
    }

    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $ChromeExe
    $psi.Arguments = "`"--profile-directory=$ProfileDir`" -- `"$SafeUrl`""
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $false

    $proc = [System.Diagnostics.Process]::Start($psi)
    if ($null -ne $proc) {
        $proc.Dispose()
    }
}

# ===== 1. Validacao rigorosa de configuracao no boot =====
if (-not (Test-Path -LiteralPath $BaseDir)) {
    throw "Diretorio base nao encontrado: $BaseDir"
}
if (-not (Test-PathNoReparsePoint -Path $BaseDir -StopAtRoot $env:LOCALAPPDATA)) {
    throw "Diretorio base invalido (ReparsePoint): $BaseDir"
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

$defaultChromeProfile = "Arievilo Davidson"
$cfgDefaultProfile = Sanitize-DisplayText -Value ([string](Get-JsonProp -Obj $cfg -Name "default_chrome_profile" -Default "")) -MaxLen 80
if (-not [string]::IsNullOrWhiteSpace($cfgDefaultProfile)) {
    $defaultChromeProfile = $cfgDefaultProfile
}

$chromeExePathConfig = ([string](Get-JsonProp -Obj $cfg -Name "chrome_exe_path" -Default "")).Trim()

# ===== 2. Inicializacao auto-recuperavel do HttpListener exclusivamente no IP Tailscale =====
$prefix = "http://${bindIp}:${port}/"

# Estado em memoria: rate limits (global e abrir_site), nonces anti-replay (120s) e confirm_tokens (120s)
$rateWindowMs = New-Object 'System.Collections.Generic.Queue[long]'
$openSiteRateWindowMs = New-Object 'System.Collections.Generic.Queue[long]'
$seenNonces = @{}
$pendingConfirms = @{}

$listener = $null
$startRetryStep = 0
$lastStartError = ""
$lastStartErrorLogEpoch = [long]0

try {
    :listenerLifecycle while ($true) {
        # 2.1 Aguardar a interface Tailscale ($bindIp) ficar operacional (boot / sleep / hibernate)
        $waitLogged = $false
        $waitStep = 0
        while (-not (Test-LocalBindIpAvailable -Ip $bindIp)) {
            if (-not $waitLogged) {
                Write-AuditLog -Path $AuditPath -RemoteIp "local" -Status "INFO" -Acao "boot" -Alvo "-" -Motivo "Aguardando interface Tailscale ($bindIp) ficar disponivel..."
                $waitLogged = $true
            }
            $waitSec = if ($waitStep -eq 0) { 3 } elseif ($waitStep -eq 1) { 5 } else { 10 }
            $waitStep++
            Start-Sleep -Seconds $waitSec
        }

        # 2.2 Criar e iniciar HttpListener com recuperacao automatica em falha transitoria
        $listener = $null
        try {
            $listener = New-Object System.Net.HttpListener
            $listener.Prefixes.Add($prefix)
            $listener.Start()
        } catch {
            $errMsg = $_.Exception.Message
            $nowErrEpoch = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
            if (($errMsg -cne $lastStartError) -or (($nowErrEpoch - $lastStartErrorLogEpoch) -ge 60)) {
                Write-AuditLog -Path $AuditPath -RemoteIp "local" -Status "ERROR" -Acao "boot" -Alvo "-" -Motivo "Falha transitoria ao iniciar HttpListener (tentando novamente): $errMsg"
                $lastStartError = $errMsg
                $lastStartErrorLogEpoch = $nowErrEpoch
            }
            if ($null -ne $listener) {
                try { $listener.Close() } catch {}
                $listener = $null
            }
            $retrySec = if ($startRetryStep -eq 0) { 5 } elseif ($startRetryStep -eq 1) { 10 } else { 15 }
            $startRetryStep++
            Start-Sleep -Seconds $retrySec
            continue listenerLifecycle
        }

        $startRetryStep = 0
        $lastStartError = ""
        $lastStartErrorLogEpoch = [long]0
        Write-AuditLog -Path $AuditPath -RemoteIp "local" -Status "INFO" -Acao "boot" -Alvo "-" -Motivo "Ponte ATA v$BRIDGE_VERSION iniciada (porta=$port, sessao_interativa=$([Environment]::UserInteractive), perfil_padrao=$defaultChromeProfile)"

        try {
            :requestLoop while ($listener.IsListening) {
                $context = $null
                try {
                    $context = $listener.GetContext()
                } catch [System.Net.HttpListenerException] {
                    if ((-not $listener.IsListening) -or (-not (Test-LocalBindIpAvailable -Ip $bindIp))) { break }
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

            # 2. SG-08 (SEC-003): Validar IP de origem autorizado ANTES de rota e metodo HTTP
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

            # 3. Validar rota e metodo HTTP (somente POST /exec)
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

            # 5. Rate limit global (janela deslizante de 60 segundos em memoria)
            $nowUtc = [DateTimeOffset]::UtcNow
            $nowMs = $nowUtc.ToUnixTimeMilliseconds()
            $nowEpochSec = $nowUtc.ToUnixTimeSeconds()
            while ($rateWindowMs.Count -gt 0 -and ($nowMs - $rateWindowMs.Peek()) -gt 60000) {
                [void]$rateWindowMs.Dequeue()
            }
            if ($rateWindowMs.Count -ge $rateLimitPerMin) {
                Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao "-" -Alvo "-" -Motivo "Rate limit global excedido ($rateLimitPerMin/min)"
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

            $alvoRaw = Get-JsonProp -Obj $payload -Name "alvo" -Default ""
            if ($null -ne $alvoRaw -and (-not ($alvoRaw -is [string]))) {
                Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao $acao -Alvo "-" -Motivo "Campo alvo deve ser string"
                Send-JsonResponse -Response $resp -StatusCode 400 -Payload ([ordered]@{
                    ok         = $false
                    request_id = $requestId
                    codigo     = "ALVO_INVALIDO"
                    erro       = "Campo alvo invalido."
                })
                continue
            }
            $alvo = ([string]$alvoRaw).Trim()
            if ($alvo.Length -gt $MAX_ALVO_CHARS -or $alvo -match '[\x00-\x1f\x7f]') {
                Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao $acao -Alvo $alvo -Motivo "Alvo invalido"
                Send-JsonResponse -Response $resp -StatusCode 400 -Payload ([ordered]@{
                    ok         = $false
                    request_id = $requestId
                    codigo     = "ALVO_INVALIDO"
                    erro       = "Campo alvo invalido."
                })
                continue
            }

            $paramsRes = Sanitize-ParamObject -RawParams (Get-JsonProp -Obj $payload -Name "parametros" -Default $null)
            if (-not $paramsRes.Ok) {
                Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao $acao -Alvo $alvo -Motivo "Parametros invalidos ou chave reservada"
                Send-JsonResponse -Response $resp -StatusCode 400 -Payload ([ordered]@{
                    ok         = $false
                    request_id = $requestId
                    codigo     = "PARAMETROS_INVALIDOS"
                    erro       = "Campo parametros invalido."
                })
                continue
            }
            $parametros = $paramsRes.Data

            if (-not ($ALLOWED_ACTIONS -ccontains $acao)) {
                Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao $acao -Alvo $alvo -Motivo "Acao fora da whitelist"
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
                    $chromeExeFound = Resolve-SafeChromeExe -ConfiguredPath $chromeExePathConfig
                    $resultPayload = [ordered]@{
                        ok                     = $true
                        request_id             = $requestId
                        acao                   = "ping"
                        pc_online              = $true
                        codigo                 = "OK"
                        hostname               = $env:COMPUTERNAME
                        so                     = "windows"
                        versao_ponte           = $BRIDGE_VERSION
                        sessao_interativa      = [Environment]::UserInteractive
                        chrome_disponivel      = ($null -ne $chromeExeFound)
                        default_chrome_profile = $defaultChromeProfile
                        capacidades            = [string[]]@($ALLOWED_ACTIONS)
                    }
                    Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "ALLOW" -Acao "ping" -Alvo $alvo -Motivo "OK request_id=$requestId"
                    Send-JsonResponse -Response $resp -StatusCode 200 -Payload $resultPayload
                }

                "listar_perfis_chrome" {
                    $profRes = Get-ChromeProfiles
                    if (-not $profRes.Ok) {
                        Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "ERROR" -Acao $acao -Alvo "-" -Motivo $profRes.Error
                        Send-JsonResponse -Response $resp -StatusCode 503 -Payload ([ordered]@{
                            ok         = $false
                            request_id = $requestId
                            acao       = $acao
                            codigo     = "CHROME_LOCAL_STATE_INDISPONIVEL"
                            erro       = "Nao foi possivel ler os perfis do Google Chrome."
                        })
                        continue requestLoop
                    }

                    $defaultResolved = Resolve-ChromeProfile -Query $defaultChromeProfile -Profiles $profRes.Profiles
                    $defaultDir = if ($defaultResolved.Status -eq "OK") { $defaultResolved.Profile.dir } else { "Default" }

                    $outProfiles = New-Object 'System.Collections.Generic.List[object]'
                    foreach ($p in $profRes.Profiles) {
                        # SEC-007 (LGPD / SG-10): retornar apenas nome sanitizado, diretorio e padrao (nunca expor gaia_name/subtitulo)
                        $item = [ordered]@{
                            nome      = [string]$p.name
                            diretorio = [string]$p.dir
                            padrao    = ($p.dir -ceq $defaultDir)
                        }
                        $outProfiles.Add($item)
                    }

                    Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "ALLOW" -Acao $acao -Alvo "-" -Motivo "OK total=$($outProfiles.Count) request_id=$requestId"
                    Send-JsonResponse -Response $resp -StatusCode 200 -Payload ([ordered]@{
                        ok                     = $true
                        request_id             = $requestId
                        acao                   = $acao
                        codigo                 = "OK"
                        default_chrome_profile = $defaultChromeProfile
                        total                  = $outProfiles.Count
                        perfis                 = [object[]]@($outProfiles.ToArray())
                    })
                }

                "listar_whitelist" {
                    $wlRes = Read-WhitelistSafe -Dir $BaseDir -FilePath $WhitelistPath
                    if (-not $wlRes.Ok) {
                        Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "ERROR" -Acao $acao -Alvo "-" -Motivo $wlRes.Error
                        Send-JsonResponse -Response $resp -StatusCode 500 -Payload ([ordered]@{
                            ok         = $false
                            request_id = $requestId
                            acao       = $acao
                            codigo     = "WHITELIST_CORROMPIDA"
                            erro       = "Arquivo whitelist-sites.json esta corrompido ou invalido."
                        })
                        continue requestLoop
                    }

                    $siteList = New-Object 'System.Collections.Generic.List[object]'
                    foreach ($k in @($wlRes.Sites.Keys | Sort-Object)) {
                        $s = $wlRes.Sites[$k]
                        $siteList.Add([ordered]@{
                            chave         = [string]$k
                            apelido       = [string]$s["apelido"]
                            url           = [string]$s["url"]
                            perfil_padrao = [string]$s["perfil_padrao"]
                            criado_em     = [string]$s["criado_em"]
                            atualizado_em = [string]$s["atualizado_em"]
                        })
                    }

                    Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "ALLOW" -Acao $acao -Alvo "-" -Motivo "OK total=$($siteList.Count) request_id=$requestId"
                    Send-JsonResponse -Response $resp -StatusCode 200 -Payload ([ordered]@{
                        ok         = $true
                        request_id = $requestId
                        acao       = $acao
                        codigo     = "OK"
                        total      = $siteList.Count
                        limite     = $WHITELIST_MAX_ENTRIES
                        sites      = [object[]]@($siteList.ToArray())
                    })
                }

                "adicionar_whitelist" {
                    $apelidoDisplay = Sanitize-WhitelistAlias -Value $alvo
                    $aliasKey = Normalize-AliasKey -Alias $apelidoDisplay
                    if ([string]::IsNullOrEmpty($apelidoDisplay) -or [string]::IsNullOrEmpty($aliasKey)) {
                        Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao $acao -Alvo $alvo -Motivo "Apelido invalido"
                        Send-JsonResponse -Response $resp -StatusCode 400 -Payload ([ordered]@{
                            ok         = $false
                            request_id = $requestId
                            acao       = $acao
                            codigo     = "APELIDO_INVALIDO"
                            erro       = "Apelido invalido ou reservado para a whitelist."
                        })
                        continue requestLoop
                    }

                    $paramUrl = ([string](Get-JsonProp -Obj $parametros -Name "url" -Default "")).Trim()
                    # Decisao 2-A: na whitelist aceita https:// publico e http:// / LAN RFC-1918
                    $urlVal = Validate-AndNormalizeUrl -RawUrl $paramUrl -AllowLanHttp $true -SelfBindIp $bindIp
                    if (-not $urlVal.Ok) {
                        Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao $acao -Alvo $aliasKey -Motivo "URL rejeitada: $($urlVal.Code)"
                        Send-JsonResponse -Response $resp -StatusCode $urlVal.StatusCode -Payload ([ordered]@{
                            ok         = $false
                            request_id = $requestId
                            acao       = $acao
                            codigo     = $urlVal.Code
                            erro       = $urlVal.Error
                        })
                        continue requestLoop
                    }

                    $wlRes = Read-WhitelistSafe -Dir $BaseDir -FilePath $WhitelistPath
                    if (-not $wlRes.Ok) {
                        Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "ERROR" -Acao $acao -Alvo $aliasKey -Motivo $wlRes.Error
                        Send-JsonResponse -Response $resp -StatusCode 500 -Payload ([ordered]@{
                            ok         = $false
                            request_id = $requestId
                            acao       = $acao
                            codigo     = "WHITELIST_CORROMPIDA"
                            erro       = "Arquivo whitelist-sites.json esta corrompido ou invalido."
                        })
                        continue requestLoop
                    }

                    $perfilPadraoSaved = ""
                    $paramPerfilPadrao = Sanitize-DisplayText -Value ([string](Get-JsonProp -Obj $parametros -Name "perfil_padrao" -Default "")) -MaxLen 80
                    if (-not [string]::IsNullOrWhiteSpace($paramPerfilPadrao)) {
                        $profRes = Get-ChromeProfiles
                        if (-not $profRes.Ok) {
                            Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "ERROR" -Acao $acao -Alvo $aliasKey -Motivo $profRes.Error
                            Send-JsonResponse -Response $resp -StatusCode 503 -Payload ([ordered]@{
                                ok         = $false
                                request_id = $requestId
                                acao       = $acao
                                codigo     = "CHROME_LOCAL_STATE_INDISPONIVEL"
                                erro       = "Nao foi possivel validar o perfil do Chrome."
                            })
                            continue requestLoop
                        }
                        $resolvedProf = Resolve-ChromeProfile -Query $paramPerfilPadrao -Profiles $profRes.Profiles
                        if ($resolvedProf.Status -eq "AMBIGUOUS") {
                            Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao $acao -Alvo $aliasKey -Motivo "Perfil ambiguo: $paramPerfilPadrao"
                            Send-JsonResponse -Response $resp -StatusCode 409 -Payload ([ordered]@{
                                ok         = $false
                                request_id = $requestId
                                acao       = $acao
                                codigo     = "PERFIL_AMBIGUO"
                                erro       = "Mais de um perfil do Chrome corresponde ao nome informado."
                                detalhes   = [ordered]@{
                                    alvo_original     = $apelidoDisplay
                                    url_sugerida      = $urlVal.CanonicalUrl
                                    perfil_solicitado = $paramPerfilPadrao
                                    candidatos        = (Format-ProfileCandidates -Candidates $resolvedProf.Candidates)
                                }
                            })
                            continue requestLoop
                        }
                        if ($resolvedProf.Status -ne "OK") {
                            Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao $acao -Alvo $aliasKey -Motivo "Perfil nao encontrado: $paramPerfilPadrao"
                            Send-JsonResponse -Response $resp -StatusCode 404 -Payload ([ordered]@{
                                ok         = $false
                                request_id = $requestId
                                acao       = $acao
                                codigo     = "PERFIL_NAO_ENCONTRADO"
                                erro       = "Perfil do Chrome nao encontrado."
                                detalhes   = [ordered]@{
                                    perfil_solicitado  = $paramPerfilPadrao
                                    perfis_disponiveis = (Get-AvailableProfileNames -Profiles $profRes.Profiles)
                                }
                            })
                            continue requestLoop
                        }
                        $perfilPadraoSaved = [string]$resolvedProf.Profile.name
                    }

                    $sitesMap = $wlRes.Sites
                    $isUpdate = $sitesMap.Contains($aliasKey)
                    if ((-not $isUpdate) -and ($sitesMap.Count -ge $WHITELIST_MAX_ENTRIES)) {
                        Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao $acao -Alvo $aliasKey -Motivo "Whitelist cheia ($WHITELIST_MAX_ENTRIES)"
                        Send-JsonResponse -Response $resp -StatusCode 400 -Payload ([ordered]@{
                            ok         = $false
                            request_id = $requestId
                            acao       = $acao
                            codigo     = "WHITELIST_CHEIA"
                            erro       = "A whitelist atingiu o limite maximo de $WHITELIST_MAX_ENTRIES sites."
                        })
                        continue requestLoop
                    }

                    $nowIso = [DateTimeOffset]::UtcNow.ToString("yyyy-MM-ddTHH:mm:ssZ")
                    $criadoEm = if ($isUpdate -and (-not [string]::IsNullOrWhiteSpace([string]$sitesMap[$aliasKey]["criado_em"]))) {
                        [string]$sitesMap[$aliasKey]["criado_em"]
                    } else {
                        $nowIso
                    }

                    $sitesMap[$aliasKey] = [ordered]@{
                        apelido       = $apelidoDisplay
                        url           = $urlVal.CanonicalUrl
                        perfil_padrao = $perfilPadraoSaved
                        criado_em     = $criadoEm
                        atualizado_em = $nowIso
                        origem        = "chat"
                    }

                    try {
                        Save-WhitelistAtomic -Dir $BaseDir -FilePath $WhitelistPath -SitesMap $sitesMap
                    } catch {
                        Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "ERROR" -Acao $acao -Alvo $aliasKey -Motivo "Falha ao gravar whitelist"
                        Send-JsonResponse -Response $resp -StatusCode 500 -Payload ([ordered]@{
                            ok         = $false
                            request_id = $requestId
                            acao       = $acao
                            codigo     = "WHITELIST_ERRO_ESCRITA"
                            erro       = "Nao foi possivel salvar a whitelist com seguranca."
                        })
                        continue requestLoop
                    }

                    Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "ALLOW" -Acao $acao -Alvo $aliasKey -Motivo "OK url=$($urlVal.CanonicalUrl) request_id=$requestId"
                    Send-JsonResponse -Response $resp -StatusCode 200 -Payload ([ordered]@{
                        ok          = $true
                        request_id  = $requestId
                        acao        = $acao
                        codigo      = "OK"
                        atualizado  = $isUpdate
                        total_sites = $sitesMap.Count
                        site        = [ordered]@{
                            chave         = $aliasKey
                            apelido       = $apelidoDisplay
                            url           = $urlVal.CanonicalUrl
                            host_exibicao = $urlVal.HostExibicao
                            perfil_padrao = $perfilPadraoSaved
                        }
                    })
                }

                "remover_whitelist" {
                    $aliasKey = Normalize-AliasKey -Alias $alvo
                    if ([string]::IsNullOrEmpty($aliasKey)) {
                        Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao $acao -Alvo $alvo -Motivo "Apelido invalido"
                        Send-JsonResponse -Response $resp -StatusCode 400 -Payload ([ordered]@{
                            ok         = $false
                            request_id = $requestId
                            acao       = $acao
                            codigo     = "APELIDO_INVALIDO"
                            erro       = "Apelido invalido para remocao."
                        })
                        continue requestLoop
                    }

                    $wlRes = Read-WhitelistSafe -Dir $BaseDir -FilePath $WhitelistPath
                    if (-not $wlRes.Ok) {
                        Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "ERROR" -Acao $acao -Alvo $aliasKey -Motivo $wlRes.Error
                        Send-JsonResponse -Response $resp -StatusCode 500 -Payload ([ordered]@{
                            ok         = $false
                            request_id = $requestId
                            acao       = $acao
                            codigo     = "WHITELIST_CORROMPIDA"
                            erro       = "Arquivo whitelist-sites.json esta corrompido ou invalido."
                        })
                        continue requestLoop
                    }

                    $found = Find-WhitelistEntryByAlias -SitesMap $wlRes.Sites -Query $alvo
                    if ($null -eq $found) {
                        Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao $acao -Alvo $aliasKey -Motivo "Site nao encontrado na whitelist"
                        Send-JsonResponse -Response $resp -StatusCode 404 -Payload ([ordered]@{
                            ok         = $false
                            request_id = $requestId
                            acao       = $acao
                            codigo     = "SITE_NAO_ENCONTRADO"
                            erro       = "Site nao encontrado na whitelist."
                            detalhes   = [ordered]@{
                                alvo_solicitado = $alvo
                            }
                        })
                        continue requestLoop
                    }

                    $removedEntry = $found.Entry
                    $wlRes.Sites.Remove($found.Key)

                    try {
                        Save-WhitelistAtomic -Dir $BaseDir -FilePath $WhitelistPath -SitesMap $wlRes.Sites
                    } catch {
                        Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "ERROR" -Acao $acao -Alvo $found.Key -Motivo "Falha ao gravar whitelist apos remocao"
                        Send-JsonResponse -Response $resp -StatusCode 500 -Payload ([ordered]@{
                            ok         = $false
                            request_id = $requestId
                            acao       = $acao
                            codigo     = "WHITELIST_ERRO_ESCRITA"
                            erro       = "Nao foi possivel atualizar a whitelist com seguranca."
                        })
                        continue requestLoop
                    }

                    Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "ALLOW" -Acao $acao -Alvo $found.Key -Motivo "REMOVIDO url=$($removedEntry['url']) request_id=$requestId"
                    Send-JsonResponse -Response $resp -StatusCode 200 -Payload ([ordered]@{
                        ok          = $true
                        request_id  = $requestId
                        acao        = $acao
                        codigo      = "OK"
                        total_sites = $wlRes.Sites.Count
                        removido    = [ordered]@{
                            chave   = [string]$found.Key
                            apelido = [string]$removedEntry["apelido"]
                            url     = [string]$removedEntry["url"]
                        }
                    })
                }

                "abrir_site" {
                    # SG-04: Sub-rate-limit especifico para abrir_site (5 execucoes/min)
                    while ($openSiteRateWindowMs.Count -gt 0 -and ($nowMs - $openSiteRateWindowMs.Peek()) -gt 60000) {
                        [void]$openSiteRateWindowMs.Dequeue()
                    }
                    if ($openSiteRateWindowMs.Count -ge $OPEN_SITE_RATE_LIMIT_PER_MIN) {
                        Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao $acao -Alvo $alvo -Motivo "Sub-rate-limit abrir_site excedido ($OPEN_SITE_RATE_LIMIT_PER_MIN/min)"
                        Send-JsonResponse -Response $resp -StatusCode 429 -Payload ([ordered]@{
                            ok         = $false
                            request_id = $requestId
                            acao       = $acao
                            codigo     = "RATE_LIMITED"
                            erro       = "Limite de aberturas de site por minuto excedido ($OPEN_SITE_RATE_LIMIT_PER_MIN/min)."
                        })
                        continue requestLoop
                    }
                    $openSiteRateWindowMs.Enqueue($nowMs)

                    # SG-01: Localizar chrome.exe apenas em caminhos confiaveis sem ReparsePoint
                    $chromeExe = Resolve-SafeChromeExe -ConfiguredPath $chromeExePathConfig
                    if ([string]::IsNullOrWhiteSpace($chromeExe)) {
                        Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "ERROR" -Acao $acao -Alvo $alvo -Motivo "chrome.exe nao encontrado em caminhos confiaveis"
                        Send-JsonResponse -Response $resp -StatusCode 503 -Payload ([ordered]@{
                            ok         = $false
                            request_id = $requestId
                            acao       = $acao
                            codigo     = "CHROME_NAO_ENCONTRADO"
                            erro       = "Google Chrome nao foi encontrado nos diretorios confiaveis do sistema."
                        })
                        continue requestLoop
                    }

                    # SG-09: Ler whitelist (fail-closed se corrompida)
                    $wlRes = Read-WhitelistSafe -Dir $BaseDir -FilePath $WhitelistPath
                    if (-not $wlRes.Ok) {
                        Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "ERROR" -Acao $acao -Alvo $alvo -Motivo $wlRes.Error
                        Send-JsonResponse -Response $resp -StatusCode 500 -Payload ([ordered]@{
                            ok         = $false
                            request_id = $requestId
                            acao       = $acao
                            codigo     = "WHITELIST_CORROMPIDA"
                            erro       = "Arquivo whitelist-sites.json esta corrompido ou invalido."
                        })
                        continue requestLoop
                    }

                    $paramUrl = ([string](Get-JsonProp -Obj $parametros -Name "url" -Default "")).Trim()
                    $paramPerfil = Sanitize-DisplayText -Value ([string](Get-JsonProp -Obj $parametros -Name "perfil" -Default "")) -MaxLen 80
                    $paramConfirmToken = ([string](Get-JsonProp -Obj $parametros -Name "confirm_token" -Default "")).Trim()
                    $paramSalvarRaw = Get-JsonProp -Obj $parametros -Name "salvar_whitelist" -Default $false
                    $paramSalvar = ($paramSalvarRaw -is [bool] -and $paramSalvarRaw -eq $true)
                    $paramApelido = Sanitize-DisplayText -Value ([string](Get-JsonProp -Obj $parametros -Name "apelido" -Default "")) -MaxLen 60

                    if ([string]::IsNullOrWhiteSpace($alvo) -and [string]::IsNullOrWhiteSpace($paramUrl)) {
                        Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao $acao -Alvo "-" -Motivo "Alvo e URL ausentes"
                        Send-JsonResponse -Response $resp -StatusCode 400 -Payload ([ordered]@{
                            ok         = $false
                            request_id = $requestId
                            acao       = $acao
                            codigo     = "ALVO_INVALIDO"
                            erro       = "Informe o apelido ou endereco do site."
                        })
                        continue requestLoop
                    }

                    # Resolver site contra whitelist (apelido ou origem parseada)
                    $inWhitelist = $false
                    $matchedEntry = $null
                    $matchedKey = ""
                    $urlInfo = $null

                    if ([string]::IsNullOrWhiteSpace($paramUrl) -and (-not [string]::IsNullOrWhiteSpace($alvo))) {
                        $byAlias = Find-WhitelistEntryByAlias -SitesMap $wlRes.Sites -Query $alvo
                        if ($null -ne $byAlias) {
                            $vSaved = Validate-AndNormalizeUrl -RawUrl ([string]$byAlias.Entry["url"]) -AllowLanHttp $true -SelfBindIp $bindIp
                            if (-not $vSaved.Ok) {
                                Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "ERROR" -Acao $acao -Alvo $byAlias.Key -Motivo "URL salva na whitelist falhou validacao"
                                Send-JsonResponse -Response $resp -StatusCode 500 -Payload ([ordered]@{
                                    ok         = $false
                                    request_id = $requestId
                                    acao       = $acao
                                    codigo     = "WHITELIST_CORROMPIDA"
                                    erro       = "A URL salva na whitelist falhou na validacao de seguranca."
                                })
                                continue requestLoop
                            }
                            $inWhitelist = $true
                            $matchedEntry = $byAlias.Entry
                            $matchedKey = $byAlias.Key
                            $urlInfo = $vSaved
                        }
                    }

                    if ($null -eq $urlInfo) {
                        $candidateUrl = if (-not [string]::IsNullOrWhiteSpace($paramUrl)) { $paramUrl } else { $alvo }
                        # Validar primeiro com AllowLanHttp=$true para testar correspondencia de origem na whitelist (Decisao 3-A)
                        $vAny = Validate-AndNormalizeUrl -RawUrl $candidateUrl -AllowLanHttp $true -SelfBindIp $bindIp
                        if (-not $vAny.Ok) {
                            if ((-not $vAny.LooksLikeUrl) -and [string]::IsNullOrWhiteSpace($paramUrl)) {
                                Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao $acao -Alvo $alvo -Motivo "Apelido nao encontrado na whitelist e sem URL"
                                Send-JsonResponse -Response $resp -StatusCode 404 -Payload ([ordered]@{
                                    ok         = $false
                                    request_id = $requestId
                                    acao       = $acao
                                    codigo     = "SITE_NAO_ENCONTRADO_SEM_URL"
                                    erro       = "Site nao encontrado na whitelist e nenhum endereco valido foi informado."
                                    detalhes   = [ordered]@{
                                        alvo_solicitado = $alvo
                                    }
                                })
                                continue requestLoop
                            }
                            Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao $acao -Alvo $candidateUrl -Motivo "URL invalida: $($vAny.Code)"
                            Send-JsonResponse -Response $resp -StatusCode $vAny.StatusCode -Payload ([ordered]@{
                                ok         = $false
                                request_id = $requestId
                                acao       = $acao
                                codigo     = $vAny.Code
                                erro       = $vAny.Error
                            })
                            continue requestLoop
                        }

                        # Decisao 3-A: match de whitelist por origem exata (Scheme + IdnHost[sem www] + Port)
                        $byOrigin = Find-WhitelistEntryByOrigin -SitesMap $wlRes.Sites -OriginKey $vAny.OriginKey -SelfBindIp $bindIp
                        if ($null -ne $byOrigin) {
                            $inWhitelist = $true
                            $matchedEntry = $byOrigin.Entry
                            $matchedKey = $byOrigin.Key
                            $urlInfo = $vAny
                        } else {
                            # Fora da whitelist (ad-hoc): Decisao 2-A bloqueia http:// e LAN RFC-1918
                            if ($vAny.IsLanOrHttp) {
                                Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao $acao -Alvo $vAny.CanonicalUrl -Motivo "http ou LAN fora da whitelist"
                                Send-JsonResponse -Response $resp -StatusCode 400 -Payload ([ordered]@{
                                    ok         = $false
                                    request_id = $requestId
                                    acao       = $acao
                                    codigo     = "URL_REQUER_WHITELIST"
                                    erro       = "Enderecos http:// ou de rede local (LAN) precisam ser adicionados na whitelist antes de abrir."
                                    detalhes   = [ordered]@{
                                        url_canonica  = $vAny.CanonicalUrl
                                        host_exibicao = $vAny.HostExibicao
                                    }
                                })
                                continue requestLoop
                            }
                            $inWhitelist = $false
                            $urlInfo = $vAny
                        }
                    }

                    # SG-10: Ler perfis do Chrome e aplicar precedencia
                    # Precedencia: perfil pedido -> perfil_padrao da whitelist -> default_chrome_profile -> "Default"
                    $profRes = Get-ChromeProfiles
                    if (-not $profRes.Ok) {
                        Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "ERROR" -Acao $acao -Alvo $urlInfo.CanonicalUrl -Motivo $profRes.Error
                        Send-JsonResponse -Response $resp -StatusCode 503 -Payload ([ordered]@{
                            ok         = $false
                            request_id = $requestId
                            acao       = $acao
                            codigo     = "CHROME_LOCAL_STATE_INDISPONIVEL"
                            erro       = "Nao foi possivel ler os perfis do Google Chrome."
                        })
                        continue requestLoop
                    }

                    $selectedProfile = $null
                    $explicitProfileRequested = (-not [string]::IsNullOrWhiteSpace($paramPerfil))

                    if ($explicitProfileRequested) {
                        $rProf = Resolve-ChromeProfile -Query $paramPerfil -Profiles $profRes.Profiles
                        if ($rProf.Status -eq "AMBIGUOUS") {
                            Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao $acao -Alvo $urlInfo.CanonicalUrl -Motivo "Perfil ambiguo: $paramPerfil"
                            Send-JsonResponse -Response $resp -StatusCode 409 -Payload ([ordered]@{
                                ok         = $false
                                request_id = $requestId
                                acao       = $acao
                                codigo     = "PERFIL_AMBIGUO"
                                erro       = "Mais de um perfil do Chrome corresponde ao nome informado."
                                detalhes   = [ordered]@{
                                    alvo_original     = $alvo
                                    url_sugerida      = $urlInfo.CanonicalUrl
                                    perfil_solicitado = $paramPerfil
                                    candidatos        = (Format-ProfileCandidates -Candidates $rProf.Candidates)
                                }
                            })
                            continue requestLoop
                        }
                        if ($rProf.Status -ne "OK") {
                            Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao $acao -Alvo $urlInfo.CanonicalUrl -Motivo "Perfil nao encontrado: $paramPerfil"
                            Send-JsonResponse -Response $resp -StatusCode 404 -Payload ([ordered]@{
                                ok         = $false
                                request_id = $requestId
                                acao       = $acao
                                codigo     = "PERFIL_NAO_ENCONTRADO"
                                erro       = "Perfil do Chrome nao encontrado."
                                detalhes   = [ordered]@{
                                    perfil_solicitado  = $paramPerfil
                                    perfis_disponiveis = (Get-AvailableProfileNames -Profiles $profRes.Profiles)
                                }
                            })
                            continue requestLoop
                        }
                        $selectedProfile = $rProf.Profile
                    } else {
                        # 2) perfil_padrao do site na whitelist
                        if ($null -ne $matchedEntry -and (-not [string]::IsNullOrWhiteSpace([string]$matchedEntry["perfil_padrao"]))) {
                            $rSiteProf = Resolve-ChromeProfile -Query ([string]$matchedEntry["perfil_padrao"]) -Profiles $profRes.Profiles
                            if ($rSiteProf.Status -eq "OK") {
                                $selectedProfile = $rSiteProf.Profile
                            }
                        }
                        # 3) default_chrome_profile do config.json
                        if ($null -eq $selectedProfile -and (-not [string]::IsNullOrWhiteSpace($defaultChromeProfile))) {
                            $rDefProf = Resolve-ChromeProfile -Query $defaultChromeProfile -Profiles $profRes.Profiles
                            if ($rDefProf.Status -eq "OK") {
                                $selectedProfile = $rDefProf.Profile
                            }
                        }
                        # 4) fallback final "Default" (ou primeiro perfil fisico valido)
                        if ($null -eq $selectedProfile) {
                            $rFallback = Resolve-ChromeProfile -Query "Default" -Profiles $profRes.Profiles
                            if ($rFallback.Status -eq "OK") {
                                $selectedProfile = $rFallback.Profile
                            } else {
                                $selectedProfile = $profRes.Profiles[0]
                            }
                        }
                    }

                    # Limpar confirm_tokens expirados (> 120s)
                    $expiredConfirmKeys = @()
                    foreach ($ck in $pendingConfirms.Keys) {
                        if (($nowEpochSec - [long]$pendingConfirms[$ck]["created_at"]) -gt $CONFIRM_TOKEN_TTL_SEC) {
                            $expiredConfirmKeys += $ck
                        }
                    }
                    foreach ($ck in $expiredConfirmKeys) {
                        $pendingConfirms.Remove($ck)
                    }

                    $salvoNaWhitelist = $false
                    $apelidoFinal = if ($null -ne $matchedEntry) { [string]$matchedEntry["apelido"] } else { [string]$urlInfo.SuggestedAlias }

                    if (-not $inWhitelist) {
                        # SG-05: Site fora da whitelist exige confirm_token efemero de uso unico
                        if ([string]::IsNullOrWhiteSpace($paramConfirmToken)) {
                            if ($pendingConfirms.Count -ge $MAX_PENDING_CONFIRMS) {
                                $oldestCk = $null
                                $oldestCTs = [long]::MaxValue
                                foreach ($ck in $pendingConfirms.Keys) {
                                    $cts = [long]$pendingConfirms[$ck]["created_at"]
                                    if ($cts -lt $oldestCTs) {
                                        $oldestCTs = $cts
                                        $oldestCk = $ck
                                    }
                                }
                                if ($null -ne $oldestCk) {
                                    $pendingConfirms.Remove($oldestCk)
                                }
                            }

                            $newConfirmToken = New-RandomHex -ByteCount 16
                            $apelidoSug = if (-not [string]::IsNullOrWhiteSpace($paramApelido)) { $paramApelido } else { [string]$urlInfo.SuggestedAlias }
                            $pendingConfirms[$newConfirmToken] = @{
                                url_canonica     = $urlInfo.CanonicalUrl
                                perfil_dir       = $selectedProfile.dir
                                perfil_nome      = $selectedProfile.name
                                apelido_sugerido = $apelidoSug
                                created_at       = $nowEpochSec
                            }

                            Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "CONFIRM" -Acao $acao -Alvo $urlInfo.CanonicalUrl -Motivo "SITE_NAO_LISTADO perfil=$($selectedProfile.dir) request_id=$requestId"
                            Send-JsonResponse -Response $resp -StatusCode 409 -Payload ([ordered]@{
                                ok         = $false
                                request_id = $requestId
                                acao       = $acao
                                codigo     = "SITE_NAO_LISTADO"
                                erro       = "Site fora da whitelist. Confirmacao explicita necessaria antes de abrir."
                                detalhes   = [ordered]@{
                                    confirm_token    = $newConfirmToken
                                    url_canonica     = $urlInfo.CanonicalUrl
                                    host_exibicao    = $urlInfo.HostExibicao
                                    apelido_sugerido = $apelidoSug
                                    perfil_nome      = [string]$selectedProfile.name
                                    perfil_diretorio = [string]$selectedProfile.dir
                                    punycode         = [bool]$urlInfo.Punycode
                                }
                            })
                            continue requestLoop
                        }

                        # Validar confirm_token (regex 32-hex, existencia, TTL <= 120s, url_canonica e perfil_dir exatos)
                        if ($paramConfirmToken -cnotmatch '^[0-9a-f]{32}$' -or (-not $pendingConfirms.ContainsKey($paramConfirmToken))) {
                            Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao $acao -Alvo $urlInfo.CanonicalUrl -Motivo "confirm_token invalido ou expirado"
                            Send-JsonResponse -Response $resp -StatusCode 401 -Payload ([ordered]@{
                                ok         = $false
                                request_id = $requestId
                                acao       = $acao
                                codigo     = "CONFIRM_TOKEN_INVALIDO"
                                erro       = "Token de confirmacao invalido, ja utilizado ou expirado."
                            })
                            continue requestLoop
                        }

                        $pendingEntry = $pendingConfirms[$paramConfirmToken]
                        # Uso unico: deletar imediatamente ao validar
                        $pendingConfirms.Remove($paramConfirmToken)

                        $tokenAge = $nowEpochSec - [long]$pendingEntry["created_at"]
                        if ($tokenAge -gt $CONFIRM_TOKEN_TTL_SEC -or
                            ([string]$pendingEntry["url_canonica"] -cne $urlInfo.CanonicalUrl) -or
                            ([string]$pendingEntry["perfil_dir"] -cne $selectedProfile.dir)) {
                            Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao $acao -Alvo $urlInfo.CanonicalUrl -Motivo "confirm_token nao corresponde a URL/perfil ou expirou"
                            Send-JsonResponse -Response $resp -StatusCode 401 -Payload ([ordered]@{
                                ok         = $false
                                request_id = $requestId
                                acao       = $acao
                                codigo     = "CONFIRM_TOKEN_INVALIDO"
                                erro       = "Token de confirmacao expirado ou divergente da URL/perfil solicitado."
                            })
                            continue requestLoop
                        }

                        if ($paramSalvar) {
                            $rawSaveApelido = if (-not [string]::IsNullOrWhiteSpace($paramApelido)) {
                                $paramApelido
                            } else {
                                [string]$pendingEntry["apelido_sugerido"]
                            }
                            $saveApelidoDisplay = Sanitize-WhitelistAlias -Value $rawSaveApelido
                            $saveKey = Normalize-AliasKey -Alias $saveApelidoDisplay
                            if ([string]::IsNullOrEmpty($saveApelidoDisplay) -or [string]::IsNullOrEmpty($saveKey)) {
                                Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao $acao -Alvo $urlInfo.CanonicalUrl -Motivo "Apelido invalido ao salvar na whitelist"
                                Send-JsonResponse -Response $resp -StatusCode 400 -Payload ([ordered]@{
                                    ok         = $false
                                    request_id = $requestId
                                    acao       = $acao
                                    codigo     = "APELIDO_INVALIDO"
                                    erro       = "Apelido invalido para salvar na whitelist."
                                })
                                continue requestLoop
                            }

                            $sitesMap = $wlRes.Sites
                            $isUpdate = $sitesMap.Contains($saveKey)
                            if ((-not $isUpdate) -and ($sitesMap.Count -ge $WHITELIST_MAX_ENTRIES)) {
                                Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "DENY" -Acao $acao -Alvo $urlInfo.CanonicalUrl -Motivo "Whitelist cheia ao confirmar abertura"
                                Send-JsonResponse -Response $resp -StatusCode 400 -Payload ([ordered]@{
                                    ok         = $false
                                    request_id = $requestId
                                    acao       = $acao
                                    codigo     = "WHITELIST_CHEIA"
                                    erro       = "A whitelist atingiu o limite maximo de $WHITELIST_MAX_ENTRIES sites."
                                })
                                continue requestLoop
                            }

                            $nowIso = [DateTimeOffset]::UtcNow.ToString("yyyy-MM-ddTHH:mm:ssZ")
                            $criadoEm = if ($isUpdate -and (-not [string]::IsNullOrWhiteSpace([string]$sitesMap[$saveKey]["criado_em"]))) {
                                [string]$sitesMap[$saveKey]["criado_em"]
                            } else {
                                $nowIso
                            }
                            $perfilSave = if (-not ([string]$selectedProfile.name).Equals($defaultChromeProfile, [System.StringComparison]::OrdinalIgnoreCase)) { [string]$selectedProfile.name } else { "" }

                            $sitesMap[$saveKey] = [ordered]@{
                                apelido       = $saveApelidoDisplay
                                url           = $urlInfo.CanonicalUrl
                                perfil_padrao = $perfilSave
                                criado_em     = $criadoEm
                                atualizado_em = $nowIso
                                origem        = "chat"
                            }
                            try {
                                Save-WhitelistAtomic -Dir $BaseDir -FilePath $WhitelistPath -SitesMap $sitesMap
                                $salvoNaWhitelist = $true
                                $inWhitelist = $true
                                $apelidoFinal = $saveApelidoDisplay
                            } catch {
                                Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "ERROR" -Acao $acao -Alvo $saveKey -Motivo "Falha ao salvar whitelist na confirmacao"
                                Send-JsonResponse -Response $resp -StatusCode 500 -Payload ([ordered]@{
                                    ok         = $false
                                    request_id = $requestId
                                    acao       = $acao
                                    codigo     = "WHITELIST_ERRO_ESCRITA"
                                    erro       = "Nao foi possivel salvar o site na whitelist."
                                })
                                continue requestLoop
                            }
                        }
                    }

                    # SG-02: Lancar Chrome via ProcessStartInfo (UseShellExecute=$false)
                    try {
                        Start-ChromeSafe -ChromeExe $chromeExe -ProfileDir $selectedProfile.dir -SafeUrl $urlInfo.CanonicalUrl
                    } catch {
                        Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "ERROR" -Acao $acao -Alvo $urlInfo.CanonicalUrl -Motivo "Falha ao iniciar Google Chrome"
                        Send-JsonResponse -Response $resp -StatusCode 500 -Payload ([ordered]@{
                            ok         = $false
                            request_id = $requestId
                            acao       = $acao
                            codigo     = "CHROME_EXEC_ERROR"
                            erro       = "Falha ao abrir o Google Chrome no PC."
                        })
                        continue requestLoop
                    }

                    Write-AuditLog -Path $AuditPath -RemoteIp $remoteIp -Status "ALLOW" -Acao $acao -Alvo $urlInfo.CanonicalUrl -Motivo "OK perfil=$($selectedProfile.dir) salvo=$salvoNaWhitelist request_id=$requestId"
                    Send-JsonResponse -Response $resp -StatusCode 200 -Payload ([ordered]@{
                        ok                 = $true
                        request_id         = $requestId
                        acao               = $acao
                        codigo             = "OK"
                        url                = $urlInfo.CanonicalUrl
                        host_exibicao      = $urlInfo.HostExibicao
                        apelido            = $apelidoFinal
                        perfil_nome        = [string]$selectedProfile.name
                        perfil_diretorio   = [string]$selectedProfile.dir
                        na_whitelist       = $inWhitelist
                        salvo_na_whitelist = $salvoNaWhitelist
                    })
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
            if ($null -ne $listener) {
                try {
                    if ($listener.IsListening) { $listener.Stop() }
                } catch {}
                try { $listener.Close() } catch {}
                $listener = $null
            }
        }

        Write-AuditLog -Path $AuditPath -RemoteIp "local" -Status "INFO" -Acao "reconnect" -Alvo "-" -Motivo "Listener interrompido; aguardando reconexao da interface Tailscale..."
        Start-Sleep -Seconds 3
    }
} finally {
    if ($null -ne $listener) {
        try {
            if ($listener.IsListening) { $listener.Stop() }
        } catch {}
        try { $listener.Close() } catch {}
    }
    Write-AuditLog -Path $AuditPath -RemoteIp "local" -Status "INFO" -Acao "shutdown" -Alvo "-" -Motivo "Ponte ATA encerrada"
}
