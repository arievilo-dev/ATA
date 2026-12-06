# Interface Web / PWA, Voz, Login e Acesso na Internet (`v0.4.0`)

Este guia mostra como cadastrar usuários em `config/usuarios-ata.json`, subir o PWA do ATA na rede local e ativar a **URL HTTPS fixa gratuita na internet via Tailscale Funnel** (Opção A).

---

## 1. Cadastrar seu Usuário e Senha (`config/usuarios-ata.json`)

As credenciais ficam fora do Obsidian e ignoradas pelo Git em `config/usuarios-ata.json` (com senha protegida por hash `SHA-256 + salt`).

Para criar ou alterar a senha do seu usuário principal:
```bash
cd ~/projects/ATA
python3 scripts/gerar-usuario.py arievilo --nome "Davidson" --perfil admin
```
*(O script pede a senha de forma oculta, grava o hash em `config/usuarios-ata.json` e garante que `ATA_AUTH_SECRET` exista no `.env`).*

### Comandos úteis para o futuro (Moradores e Casa Inteligente)
```bash
# Listar usuários cadastrados
python3 scripts/gerar-usuario.py --listar

# Adicionar outro morador no futuro
python3 scripts/gerar-usuario.py maria --nome "Maria" --perfil morador

# Gerar token fixo de API para automação / painel de casa inteligente / ESP32 (sem expirar em 30 dias)
python3 scripts/gerar-usuario.py tablet-sala --nome "Painel Sala" --perfil casa --gerar-token

# Remover usuário
python3 scripts/gerar-usuario.py --remover tablet-sala
```
> Não é necessário reiniciar o n8n ao adicionar, alterar senha ou remover alguém em `config/usuarios-ata.json`: a validação lê o arquivo atualizado a cada requisição.

---

## 2. Subir o Gateway Web (Caddy) e Importar os Fluxos no n8n

```bash
cd ~/projects/ATA
docker compose up -d

# Importar o fluxo atualizado do Notion + os dois novos fluxos da interface Web
docker exec n8n n8n import:workflow --input=/workflows/ata-notion.json
docker exec n8n n8n import:workflow --input=/workflows/ata-auth.json
docker exec n8n n8n import:workflow --input=/workflows/ata-assistente.json
```

Depois, abra o painel do n8n (`http://192.168.1.83:5678`) e clique em **Publish** nos fluxos:
- **`ATA - Notion CRUD e Mapeamento`**
- **`ATA - Autenticacao Web`**
- **`ATA - Assistente Unificado (Web e Voz)`**

---

## 3. Acessar na Rede Local e Instalar como Aplicativo (PWA)

Na mesma rede Wi-Fi (PC ou celular), acesse com **`https://`** na porta **`8443`**:
- **URL Local:** `https://192.168.1.83:8443` *(aceite o aviso de certificado local na primeira vez; o HTTPS libera o uso do microfone).*
- **Instalar no Celular:**
  - **Android (Chrome):** menu `⋮` → **Instalar aplicativo / Adicionar à tela inicial**.
  - **iPhone (Safari):** botão **Compartilhar** → **Adicionar à Tela de Início**.

### Modos de Voz na Interface
- **Entrada por voz (`🎤`):** grava no aparelho, envia ao Gemini 3.5 Flash-Lite, exibe o texto transcrito no balão e executa a tarefa.
- **Saída em voz (`🔊 Auto-voz`):**
  - **Voz Rápida (Aparelho):** síntese nativa `pt-BR` do próprio celular/navegador (latência zero, sem consumo extra de API).
  - **Voz IA (Gemini):** síntese neural com `gemini-3.8-flash-lite-tts` (voz `Orus`).

---

## 4. Opção A — URL HTTPS Fixa na Internet com Tailscale Funnel (Grátis)

O **Tailscale Funnel** cria uma URL pública fixa `https://<nome-do-servidor>.<sua-tailnet>.ts.net` com certificado Let's Encrypt válido (cadeado verde sem aviso no 4G/5G e sem abrir portas no roteador), encaminhando apenas para a porta `8080` do Caddy (onde **somente** o PWA e `/api/auth/login` + `/api/assistente` existem — o painel do n8n continua inacessível na internet).

### Passo a passo no servidor Linux:
```bash
# 1. Instalar o Tailscale (caso ainda não esteja instalado)
curl -fsSL https://tailscale.com/install.sh | sh

# 2. Autenticar o servidor na sua conta Tailscale (abre um link para login)
sudo tailscale up

# 3. Publicar a porta 8080 do Caddy em background com HTTPS fixo público
sudo tailscale funnel --bg 8080
```
*(Na primeira vez que rodar o comando 3, se o Funnel ainda não estiver habilitado na sua conta, o próprio terminal exibirá um link de 1 clique do painel do Tailscale para ativar o HTTPS/Funnel).*

Para consultar sua URL fixa a qualquer momento ou desligar o acesso público:
```bash
# Ver a URL pública exata (https://....ts.net)
tailscale funnel status

# Desativar o acesso público na internet (mantendo a rede local funcionando)
sudo tailscale funnel --https=443 off
```

---

## 5. Futuro — Quando seu Domínio Próprio Estiver Pronto (Cloudflare Tunnel)

Assim que seu domínio estiver registrado na Cloudflare:
1. Crie um túnel em *Cloudflare Zero Trust → Networks → Tunnels* apontando `ata.seudominio.com` para `http://caddy:8080`.
2. Cole o token em `CLOUDFLARE_TUNNEL_TOKEN=` no `.env`.
3. Rode `docker compose --profile internet up -d` (e desligue o Tailscale Funnel com `sudo tailscale funnel --https=443 off`).
