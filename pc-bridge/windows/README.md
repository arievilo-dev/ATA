# Ponte Segura ATA ↔ PC Windows 11 (`pc-bridge/windows` — `v1.1.0`)

Receptor nativo em PowerShell (`.NET HttpListener`) para comunicação segura entre o servidor Linux do **ATA** e o seu **PC Windows 11** via **Tailscale**, com validação de IP antes de rota/método, autenticação **HMAC-SHA256**, janela anti-replay (`±30s` + nonce), rate limit local (`10 req/min` global e `5 abrir_site/min`), kill switch instantâneo, auditoria rotacionada (`5 MB × 3`) e zero dependências extras (sem Python, Node ou Go).

---

## 1. Pré-requisitos

- **Tailscale** instalado e conectado na **mesma tailnet** nos dois equipamentos:
  - No **servidor Linux do ATA**: obtenha o IP Tailscale com `tailscale ip -4` (ex.: `100.64.10.20`).
  - No **PC Windows 11**: confirme que o Tailscale está conectado (`tailscale ip -4`, ex.: `100.64.10.50`).
- **Windows 11** com PowerShell nativo (5.1 ou 7+) e **Google Chrome** instalado em caminho padrão (`ProgramFiles`, `ProgramFiles(x86)` ou `LOCALAPPDATA`).

---

## 2. Instalação ou Atualização no Windows 11 (1 comando)

### Instalação inicial
1. Copie a pasta `pc-bridge/windows/` (contendo `ata-pc-bridge.ps1`, `install.ps1` e `uninstall.ps1`) para o seu PC Windows 11.
2. Abra o **Terminal / PowerShell como Administrador** dentro dessa pasta e execute:

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1 -ServerTailscaleIp 100.64.10.20
```

> Substitua `100.64.10.20` pelo IP Tailscale real do servidor Linux do ATA. Se omitir `-ServerTailscaleIp`, o instalador perguntará o IP (ou permitirá pressionar Enter para liberar toda a sub-rede `100.64.0.0/10`).
> Você pode opcionalmente definir outro perfil padrão do Chrome com `-DefaultChromeProfile "Nome do Perfil"` (padrão: `"Arievilo Davidson"`).

### Atualização preservando o segredo (`v1.0.0` → `v1.1.0`)
Se a ponte já estava instalada neste PC:
1. Copie os arquivos atualizados (`ata-pc-bridge.ps1` e `install.ps1`) para a pasta de instalação no Windows 11.
2. Execute o instalador como Administrador:

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1 -ServerTailscaleIp 100.64.10.20
```

3. Quando o instalador perguntar:
   `Ja existe um segredo em config.json. Deseja manter o atual (M) ou rotacionar (R)? [M/r]`
   digite **`M`** (ou pressione **Enter**).
   - O segredo (`ATA_PC_SECRET`), `whitelist-sites.json`, `default_chrome_profile`, `chrome_exe_path` e `rate_limit_per_min` existentes serão preservados — **não é preciso alterar o `.env` do servidor Linux**.

**O que o instalador faz automaticamente:**
- Detecta o IP Tailscale local (`100.64.0.0/10`) e valida que nunca faz bind em `0.0.0.0`.
- Cria `%LOCALAPPDATA%\ATA-PC-Bridge\` com permissão restrita ao seu usuário e `SYSTEM`.
- Gera (ou preserva) o segredo criptográfico de 256 bits e `default_chrome_profile` em `config.json`, preservando `whitelist-sites.json`.
- Registra a URLACL (`netsh http`) e a regra de Firewall `ATA-PC-Bridge-Tailscale` restrita ao servidor ATA.
- Cria e inicia a Tarefa Agendada `ATA-PC-Bridge` em execução silenciosa via `conhost.exe --headless` (sem janela visível no Windows 11), na sua **Sessão Interativa (Sessão 1)** e sem privilégios de Administrador em runtime.

---

## 3. Configuração no servidor ATA (Linux)

1. Na primeira instalação, adicione as duas linhas exibidas pelo instalador no arquivo `.env` na raiz do projeto ATA:

```dotenv
ATA_PC_URL=http://100.64.10.50:8765
ATA_PC_SECRET=<segredo_hex_64_caracteres_gerado_pelo_install>
```

2. Caso tenha alterado o `.env`, recrie **apenas** o container `n8n` (na atualização preservando `M`, pule este passo):

```bash
docker compose up -d --no-deps --force-recreate n8n
```

3. Importe os workflows atualizados no `n8n`:

```bash
docker exec n8n n8n import:workflow --input=/workflows/ata-pc-acoes.json
docker exec n8n n8n import:workflow --input=/workflows/ata-assistente.json
```

4. Abra o painel do n8n na rede local (`http://<IP_LOCAL>:5678`) e clique em **Publish** (ou confirme que estão ativos) nos workflows **`ATA - Ponte de Acoes no PC (Windows)`** e **`ATA - Assistente Unificado (Web e Voz)`**.

---

## 4. Ações Suportadas (`v1.1.0`)

A ponte aceita exclusivamente a allowlist estática de **6 ações** via `POST /exec` (assinado com HMAC-SHA256):

| Ação | Função |
|---|---|
| `ping` | Verifica se o PC está online, versão da ponte (`1.1.0`), disponibilidade do Chrome, perfil padrão e capacidades. |
| `abrir_site` | Abre um site no Google Chrome usando um perfil específico (ou o padrão), respeitando a whitelist e confirmação de uso único para sites fora dela. |
| `adicionar_whitelist` | Cadastra ou atualiza um apelido + URL (+ `perfil_padrao` opcional) em `whitelist-sites.json` com gravação atômica. |
| `remover_whitelist` | Remove um site da `whitelist-sites.json` com gravação atômica. |
| `listar_whitelist` | Lista os sites cadastrados na `whitelist-sites.json` (limite de 100 entradas). |
| `listar_perfis_chrome` | Lista os perfis físicos do Google Chrome lidos dinamicamente de `Local State` (sem expor e-mails nem credenciais). |

---

## 5. Perfis do Google Chrome e Whitelist via Chat

### Perfis do Chrome (`Local State`)
- A ponte lê `%LOCALAPPDATA%\Google\Chrome\User Data\Local State` em modo `FileShare.ReadWrite` (funciona mesmo com o Chrome aberto).
- **Precedência ao abrir um site:**
  1. Perfil mencionado explicitamente no comando (ex.: *"abre o GitHub no perfil Arievilo Dev"*). Se não existir ou for ambíguo, falha fechado (`404` / `409`) sem abrir no perfil errado.
  2. `perfil_padrao` cadastrado para aquele site em `whitelist-sites.json`.
  3. `default_chrome_profile` em `config.json` (padrão: **`Arievilo Davidson`**).
  4. Fallback `"Default"`.
- **Matching anti-colisão (4 camadas):** correspondência exata primeiro (ex.: `"David"` não confunde com `"Davidson Oliveira"`), depois tokens inteiros (ex.: `"uerj"` resolve `grad.iprj.uerj.br`; `"batista"` lista os candidatos em `409 PERFIL_AMBIGUO`), depois prefixo/substring.
- **Privacidade (LGPD):** jamais lê, loga ou retorna credenciais, e-mails ou identificadores internos; se algum nome de perfil contiver `@`, o sufixo é mascarado.

### Gestão da Whitelist e Política de URLs
- **Comandos no chat (perfil `admin`):**
  - `ATA, meu PC está online?`
  - `listar perfis do chrome`
  - `listar whitelist`
  - `adiciona o GitHub na whitelist como https://github.com/arievilo no perfil Arievilo Dev`
  - `abre o GitHub` / `abre o GitHub no perfil Arievilo Dev`
  - `remove o GitHub da whitelist`
- **Sites na whitelist:** correspondência por **origem (`scheme + host + port`, tolerando `www.`)** — qualquer página do domínio aprovado abre direto. Na whitelist são aceitos `https://` públicos **e** `http://`/endereços LAN RFC-1918 (`192.168.*`, `10.*`, `172.16.0.0/12`).
- **Sites fora da whitelist (ad-hoc):** aceitam apenas **`https://` público** e exigem **confirmação explícita em 2 turnos** (`confirm_token` efêmero de uso único com TTL de 120s). `http://` ou LAN fora da whitelist retornam `400 URL_REQUER_WHITELIST`.
- **Sempre bloqueados:** `file://`, `javascript:`, `data:`, `chrome://`, `ms-*`, caminhos UNC (`\\...`), credenciais (`user:pass@host`), `localhost`, `127.0.0.0/8`, `[::1]`, `0.0.0.0`, `169.254.0.0/16`, `fe80::/10`, `fc00::/7` e `100.64.0.0/10` (Tailscale).

---

## 6. Kill Switch local e Auditoria (`audit.log`)

Você pode pausar o receptor no Windows em **1 segundo** (sem precisar de Admin e sem desinstalar):

```powershell
# Ativar Kill Switch (rejeita imediatamente novos comandos)
New-Item "$env:LOCALAPPDATA\ATA-PC-Bridge\disabled" -ItemType File -Force

# Desativar Kill Switch (retoma operação normal)
Remove-Item "$env:LOCALAPPDATA\ATA-PC-Bridge\disabled" -Force
```

O `audit.log` possui **rotação automática** ao atingir **5 MB** (mantendo até 3 backups `.1`, `.2`, `.3`, ~20 MB total) e grava URLs sanitizadas sem `?query`, `#fragment` ou e-mails:

```powershell
Get-Content "$env:LOCALAPPDATA\ATA-PC-Bridge\audit.log" -Tail 30 -Wait
```

Para conferir o estado da tarefa no Windows:

```powershell
Get-ScheduledTask -TaskName "ATA-PC-Bridge"
```

---

## 7. Desinstalação completa

Abra o PowerShell como **Administrador** na pasta `pc-bridge/windows/` e execute:

```powershell
# Remove tarefa, processo, regra de firewall, URLACL e pasta %LOCALAPPDATA%\ATA-PC-Bridge
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1

# Opcional: desinstala mantendo apenas o arquivo audit.log
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1 -KeepLogs
```

---

## 8. Hardening extra: Rate Limiting gratuito no `/api/auth/login` (Cloudflare WAF)

Proteja o endpoint de login contra força bruta na borda usando a regra gratuita do Cloudflare WAF (5 passos):

1. No painel da **Cloudflare**, selecione o domínio do ATA (`arievilo-dev.com.br`) e abra **Security → WAF → Rate limiting rules**.
2. Clique em **Create rule** e nomeie como `ATA - Rate Limit Login`.
3. Em **If incoming requests match**: escolha `URI Path` → `equals` → `/api/auth/login` (e opcionalmente `AND Request Method equals POST`).
4. Em **When rate exceeds**: configure **5 requests** por **10 seconds** (ou **1 minute**, conforme o período disponível no plano Free) agrupado por **IP**.
5. Em **Then take action**: selecione **Block** (duração padrão do plano Free) e clique em **Deploy**.
