# Ponte Segura ATA ↔ PC Windows 11 (`pc-bridge/windows`)

Receptor nativo em PowerShell (`.NET HttpListener`) para comunicação segura entre o servidor Linux do **ATA** e o seu **PC Windows 11** via **Tailscale**, com autenticação **HMAC-SHA256**, janela anti-replay (`±30s` + nonce), rate limit local (`10 req/min`), kill switch instantâneo e zero dependências extras (sem Python, Node ou Go).

---

## 1. Pré-requisitos

- **Tailscale** instalado e conectado na **mesma tailnet** nos dois equipamentos:
  - No **servidor Linux do ATA**: obtenha o IP Tailscale com `tailscale ip -4` (ex.: `100.64.10.20`).
  - No **PC Windows 11**: confirme que o Tailscale está conectado (`tailscale ip -4`, ex.: `100.64.10.50`).
- **Windows 11** com PowerShell nativo (5.1 ou 7+).

---

## 2. Instalação no Windows 11 (1 comando)

1. Copie a pasta `pc-bridge/windows/` (contendo `ata-pc-bridge.ps1`, `install.ps1` e `uninstall.ps1`) para o seu PC Windows 11.
2. Abra o **Terminal / PowerShell como Administrador** dentro dessa pasta e execute:

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1 -ServerTailscaleIp 100.64.10.20
```

> Substitua `100.64.10.20` pelo IP Tailscale real do servidor Linux do ATA. Se omitir `-ServerTailscaleIp`, o instalador perguntará o IP (ou permitirá pressionar Enter para liberar toda a sub-rede `100.64.0.0/10`).

**O que o instalador faz automaticamente:**
- Detecta o IP Tailscale local (`100.64.0.0/10`) e valida que nunca faz bind em `0.0.0.0`.
- Cria `%LOCALAPPDATA%\ATA-PC-Bridge\` com permissão restrita ao seu usuário e `SYSTEM`.
- Gera um segredo criptográfico de 256 bits (`config.json`) e cria `whitelist-sites.json`.
- Registra a URLACL (`netsh http`) e a regra de Firewall `ATA-PC-Bridge-Tailscale` restrita ao servidor ATA.
- Cria e inicia a Tarefa Agendada `ATA-PC-Bridge` em execução silenciosa via `conhost.exe --headless` (sem janela visível no Windows 11), na sua **Sessão Interativa (Sessão 1)** e sem privilégios de Administrador em runtime.

Ao final, copie as 2 linhas exibidas (`ATA_PC_URL` e `ATA_PC_SECRET`).

---

## 3. Configuração no servidor ATA (Linux)

1. Adicione as duas linhas geradas pelo instalador no arquivo `.env` na raiz do projeto ATA:

```dotenv
ATA_PC_URL=http://100.64.10.50:8765
ATA_PC_SECRET=<segredo_hex_64_caracteres_gerado_pelo_install>
```

2. Recrie **apenas** o container `n8n` para carregar as novas variáveis e recarregue o `caddy` para aplicar o novo header `Content-Security-Policy`:

```bash
docker compose up -d --no-deps --force-recreate n8n
docker compose exec caddy caddy reload --config /etc/caddy/Caddyfile
```

3. Importe os workflows atualizados no `n8n`:

```bash
docker exec n8n n8n import:workflow --input=/workflows/ata-pc-acoes.json
docker exec n8n n8n import:workflow --input=/workflows/ata-assistente.json
```

4. Abra o painel do n8n na rede local (`http://<IP_LOCAL>:5678`) e clique em **Publish** (ou confirme que estão ativos) nos workflows **`ATA - Ponte de Acoes no PC (Windows)`** e **`ATA - Assistente Unificado (Web e Voz)`**.

---

## 4. Como testar via chat

1. Acesse o PWA do ATA autenticado com uma conta de perfil **`admin`** (perfis `morador` e `casa` são bloqueados com `403`).
2. Envie no chat:
   - `ATA, meu PC está online?` (ou `status do PC` / `ping pc`)
3. **Resultado esperado:**
   - **PC ligado e Tailscale ativo:** resposta instantânea com selo `⚡` informando que o PC está online, hostname e sistema (com a latência em ms no tooltip do selo `⚡`).
   - **PC desligado, Tailscale desconectado ou Kill Switch ativo:** resposta amigável em até 4 segundos sem travar o chat.

---

## 5. Kill Switch local e Auditoria (`audit.log`)

Você pode pausar o receptor no Windows em **1 segundo** (sem precisar de Admin e sem desinstalar):

```powershell
# Ativar Kill Switch (rejeita imediatamente novos comandos)
New-Item "$env:LOCALAPPDATA\ATA-PC-Bridge\disabled" -ItemType File -Force

# Desativar Kill Switch (retoma operação normal)
Remove-Item "$env:LOCALAPPDATA\ATA-PC-Bridge\disabled" -Force
```

Para acompanhar o log de auditoria em tempo real (cada comando recebido, IP de origem e resultado):

```powershell
Get-Content "$env:LOCALAPPDATA\ATA-PC-Bridge\audit.log" -Tail 30 -Wait
```

Para conferir o estado da tarefa no Windows:

```powershell
Get-ScheduledTask -TaskName "ATA-PC-Bridge"
```

---

## 6. Desinstalação completa

Abra o PowerShell como **Administrador** na pasta `pc-bridge/windows/` e execute:

```powershell
# Remove tarefa, processo, regra de firewall, URLACL e pasta %LOCALAPPDATA%\ATA-PC-Bridge
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1

# Opcional: desinstala mantendo apenas o arquivo audit.log
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1 -KeepLogs
```

---

## 7. Hardening extra: Rate Limiting gratuito no `/api/auth/login` (Cloudflare WAF)

Proteja o endpoint de login contra força bruta na borda usando a regra gratuita do Cloudflare WAF (5 passos):

1. No painel da **Cloudflare**, selecione o domínio do ATA (`arievilo-dev.com.br`) e abra **Security → WAF → Rate limiting rules**.
2. Clique em **Create rule** e nomeie como `ATA - Rate Limit Login`.
3. Em **If incoming requests match**: escolha `URI Path` → `equals` → `/api/auth/login` (e opcionalmente `AND Request Method equals POST`).
4. Em **When rate exceeds**: configure **5 requests** por **10 seconds** (ou **1 minute**, conforme o período disponível no plano Free) agrupado por **IP**.
5. Em **Then take action**: selecione **Block** (duração padrão do plano Free) e clique em **Deploy**.
