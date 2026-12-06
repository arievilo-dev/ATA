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
- **Saída em voz (`Auto-voz` / `Mudo`)** *(desde a `v0.7.0`, só a voz do Gemini)*:
  - **Auto-voz:** toda resposta vem com síntese neural `gemini-3.8-flash-lite-tts` (voz `Orus`), tocada automaticamente em `1.25x`.
  - **Mudo:** nenhum áudio é gerado (resposta mais rápida e sem chamada extra de TTS); essas respostas ficam sem o botão **Ouvir**.
  - **Parar:** enquanto o áudio toca, aparece **Parar voz** no topo e o **Ouvir** do balão vira **Parar**.
  - **Sem áudio:** se o Gemini TTS falhar (ex.: pico 503), a resposta aparece só em texto com a indicação "sem áudio". Não existe fallback para a voz do aparelho.
  - Mensagens restauradas após recarregar a página não guardam o áudio, então não mostram **Ouvir**.

---

## 4. Acesso Oficial na Internet (`https://ata.arievilo-dev.com.br`) com Cloudflare Tunnel

O acesso público do ATA é feito via **Cloudflare Tunnel (`ata-tunnel`)**, com certificado HTTPS automático, sem abrir portas no roteador e expondo **apenas** o PWA e as rotas `/api/auth/login` e `/api/assistente` (n8n e Obsidian continuam acessíveis somente na rede local).

### Configuração no Registro.br + Cloudflare
1. **Cloudflare (`dash.cloudflare.com`):** adicione o domínio `arievilo-dev.com.br` no plano Free e copie os 2 Nameservers fornecidos.
2. **Registro.br:** em **DNS → Alterar Servidores DNS**, substitua pelos 2 Nameservers da Cloudflare e salve.
3. **Cloudflare Zero Trust (`Networks → Tunnels`):** crie o túnel `ata-servidor` (`Cloudflared` → `Docker`), copie o token (`eyJ...`) para o `.env` e adicione a rota pública:
   - **Subdomain:** `ata` | **Domain:** `arievilo-dev.com.br`
   - **Service URL:** `http://caddy:8080`
4. **No `.env` do servidor:**
   ```env
   COMPOSE_PROFILES=internet
   CLOUDFLARE_TUNNEL_TOKEN=eyJ_seu_token_aqui
   ```
   E suba com `docker compose up -d`.

---

## 5. Alternativa Gratuita sem Domínio Próprio (Tailscale Funnel)

Caso precise subir em outro servidor sem domínio próprio:
```bash
sudo tailscale up
sudo tailscale funnel --bg 8080
tailscale funnel status
```
