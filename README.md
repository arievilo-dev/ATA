# Documentação da Criação do ATA (Assistente de Trabalho Autônomo)

![Versão](https://img.shields.io/badge/versão-0.22.1-blue)

> **Versão atual:** `0.22.1` *(Versionamento Semântico `MAJOR.MINOR.PATCH`)*

## Ferramentas
- **docker**: mantém os serviços isolados no servidor Linux
- **caddy + pwa (`web/`)**: interface web instalável (Chat texto/voz + abas visuais de **Tarefas Diárias** e **Calendário**) com login por senha e proxy reverso HTTPS seguro (~15 MB de RAM)
- **google ai (`gemini-3.5-flash-lite` + `gemini-3.8-flash-lite-tts`)**: transcrição multimodal de voz, interpretação de linguagem natural e síntese de voz neural (TTS)
- **obsidian**: base de conhecimento, tarefas diárias, calendário, memória relacional de pessoas e histórico do ATA
- **n8n**: orquestra autenticação, tarefas/calendário, pessoas, notas do Obsidian, Gemini e futuras integrações de casa inteligente
- **ollama** *(opcional, profile `local-llm`)* e **cloudflared** *(opcional, profile `internet`)*

```mermaid
flowchart LR
  U["Celular / PC (PWA ATA)<br/>Chat Voz/Texto + Tarefas + Calendário"] -->|HTTPS :8443 LAN<br/>ou Cloudflare Tunnel| CD[Caddy Gateway]
  CD -->|"/api/*" autenticado| N[n8n]
  N -->|lê/grava tarefas, pessoas e log| V[("Vault ATA (Obsidian)")]
  N -->|áudio, intenção e TTS| G["Google AI (Gemini)"]
  B["Obsidian (navegador)"] --- V
```

## Configuração Inicial

1. Copie `.env.example` para `.env` e preencha `IP_LOCAL` e `GEMINI_API_KEY`:
   ```bash
   cp -n .env.example .env
   ```
2. Cadastre seu usuário e senha (salvo com hash SHA-256 em `config/usuarios-ata.json`, fora do Git e do Obsidian):
   ```bash
   python3 scripts/gerar-usuario.py arievilo --nome "Davidson" --perfil admin
   ```

## Deploy

```bash
docker compose up -d
```

### Parar e continuar
```bash
docker compose stop    # para
docker compose start   # continua
```

## Acessos

| Serviço | No servidor | Na rede local (`IP_LOCAL` do `.env`) | Na internet (Domínio Oficial — Cloudflare Tunnel) |
| :--- | :--- | :--- | :--- |
| **App ATA (PWA)** | http://localhost:8080 | **https**://IP_LOCAL:8443 | **https://ata.arievilo-dev.com.br** |
| **n8n (Admin)** | http://localhost:5678 | http://IP_LOCAL:5678 | *Não exposto (somente LAN)* |
| **Obsidian** | http://localhost:3000 | **https**://IP_LOCAL:3001 | *Não exposto (somente LAN)* |

> Para gravar áudio pelo celular na rede Wi-Fi local, use sempre **`https://IP_LOCAL:8443`** (navegadores bloqueiam o microfone em conexões `http://`).

Guia completo de usuários, instalação no celular e Tailscale Funnel / domínio próprio: [docs/frontend/setup-pwa-e-internet.md](docs/frontend/setup-pwa-e-internet.md)

## Estrutura de Dados e Credenciais

- **Credenciais de acesso ao ATA (`config/usuarios-ata.json`):** montado somente-leitura no n8n em `/auth/usuarios-ata.json`, preparado para múltiplos perfis (`admin`, `morador`, `casa`) e tokens fixos de dispositivos IoT.
- **Vault do Obsidian (`ata_vault`):**
  ```
  ATA/
  ├── preferencias.md              # preferências do usuário (contexto para a IA)
  ├── Tarefas/
  │   ├── rotina.md                # rotina semanal (dias, horário, prioridade, status) e pendências (STAND-BY)
  │   └── calendario.md            # eventos e compromissos datados (AAAA-MM-DD, prioridade, status)
  ├── Pessoas/                     # memória relacional (1 nota .md por pessoa com YAML + wikilinks)
  └── Historico/                   # gerado pelo n8n: um arquivo por dia (AAAA-MM-DD.md)
  ```

## Fluxos do n8n

### Importar / Atualizar todos os fluxos
```bash
docker exec n8n n8n import:workflow --input=/workflows/ata-ler-obsidian.json
docker exec n8n n8n import:workflow --input=/workflows/ata-auth.json
docker exec n8n n8n import:workflow --input=/workflows/ata-pessoas.json
docker exec n8n n8n import:workflow --input=/workflows/ata-tarefas.json
docker exec n8n n8n import:workflow --input=/workflows/ata-briefing.json
docker exec n8n n8n import:workflow --input=/workflows/ata-pc-acoes.json
docker exec n8n n8n import:workflow --input=/workflows/ata-assistente.json
```
Depois, abra cada workflow em `http://IP_LOCAL:5678` e clique em **Publish**.

| Fluxo | Endpoint | Função |
| :--- | :--- | :--- |
| `ATA - Autenticacao Web` | `POST /webhook/ata/auth/login` | Valida `usuarios-ata.json` e emite token assinado (30 dias) para o PWA. |
| `ATA - Assistente Unificado (Web e Voz)` | `POST /webhook/ata/assistente` | **Orquestrador main:** valida token, transcreve áudio, divide o pedido em até 5 ações, executa cada uma no motor certo (Tarefas/Pessoas/Briefing/Obsidian/Conversa), sintetiza uma resposta única, gera TTS opcional e grava histórico. |
| `ATA - Briefing Diario (Obsidian + Clima)` | `POST /webhook/ata/briefing` | Gera briefing diário dinâmico (manhã, tarde e noite) com clima local via Open-Meteo, Pontos do Dia, rotina pendente, eventos de hoje/amanhã, pendências críticas e aniversariantes, salvando em `ATA/Briefings/AAAA-MM-DD.md`. |
| `ATA - Tarefas e Calendario (Obsidian)` | `POST /webhook/ata/tarefas` | API autenticada (`/api/tarefas`) e motor interno de CRUD para `ATA/Tarefas/rotina.md` (rotina semanal + pendências STAND-BY + reset manual) e `ATA/Tarefas/calendario.md` (eventos datados), com prioridades, status e Pontos do Dia. |
| `ATA - Memoria de Pessoas (Obsidian)` | `POST /webhook/ata/pessoas` | Cria, atualiza (com vínculo bidirecional `[[...]]`) e consulta pessoas em `ATA/Pessoas/*.md`. |
| `ATA - Ponte de Acoes no PC (Windows)` | `POST /webhook/ata/pc-acoes` | Motor privado (`admin` humano + `X-ATA-Internal-Auth`) que valida anti-SSRF (`100.64.0.0/10`) e assina chamadas HMAC-SHA256 + timestamp + nonce para o receptor Windows via Tailscale. |
| `ATA - Ler nota do Obsidian` | `POST /webhook/ata` | Busca no vault sem exigir o nome exato: resumo do `Historico/` por período (`data_inicio`/`data_fim`), nota por nome aproximado (`nota`) ou as 3 notas mais relevantes por assunto (`termos`), e responde com Gemini. |

### Orquestrador main (múltiplas ações)

O `ATA - Assistente Unificado` é o nó main: ele só planeja e distribui. Cada motor faz **uma única tarefa** por chamada.

```mermaid
flowchart LR
  G["Gemini planeja<br/>lista de ações"] --> R[Rotear acoes]
  R --> L{{"Loop acoes<br/>(1 por vez, em ordem)"}}
  L -->|próxima| S{Qual ferramenta?}
  S -->|tarefas| T[Motor Tarefas/Calendário]
  S -->|pessoas| P[Motor Pessoas]
  S -->|obsidian| O[Fluxo Obsidian]
  S -->|resposta direta| RR
  T & P & O --> RR[Registrar resultado] --> L
  L -->|terminou| F["Síntese única + TTS + Historico"]
```

- **Exemplo:** "altera a tarefa X para fazer e a tarefa Y para feito" vira 2 chamadas ao motor de Tarefas e uma resposta só.
- **Limite:** 5 ações por mensagem. Se uma falhar, as outras continuam feitas e o ATA diz o que faltou.
- **Exclusão:** cada `apagar` só passa se o verbo (apagar/remover/excluir) estiver no trecho da própria ação.
- **Adicionar uma ferramenta nova:** crie o fluxo com webhook próprio (uma tarefa só) e, no main, (1) descreva o domínio no prompt de `Montar requisicao multimodal`, (2) monte o `body` em `Rotear acoes`, (3) adicione uma regra no Switch `Qual ferramenta?` e (4) ligue um nó HTTP dessa saída até `Registrar resultado`.

Documentação complementar:
- [docs/frontend/setup-pwa-e-internet.md](docs/frontend/setup-pwa-e-internet.md)
- [docs/n8n/pessoas-setup.md](docs/n8n/pessoas-setup.md)
- [docs/n8n/deploy-test-beta.md](docs/n8n/deploy-test-beta.md)
- [pc-bridge/windows/README.md](pc-bridge/windows/README.md)

## Histórico de Versões

| Versão | Escopo da Entrega |
| :--- | :--- |
| **`0.22.1`** | Ajuste do **Núcleo 3D do ATA** (`web/js/jarvis-orb.js`): remoção completa do rastreamento de mouse, amplificação da respiração orgânica (`±6,8%` na esfera neural sincronizada com o núcleo luminoso, sem clipping de `140px` a `760px`), rotação 3D autônoma e precessão orbital mais vivas em 60 FPS na `/home`, com cache PWA sincronizado para `0.22.1`. |
| **`0.22.0`** | **Confirmação Inteligente de Whitelist (Gemini + HMAC) e Auto-Start Resiliente no Windows 11**: ao pedir para adicionar um site público sem ditar a URL (ex.: *"Adiciona o instagram na whitelist"*), o Gemini sugere a URL `https://` oficial (validada estritamente em ASCII público, sem homógrafos nem IPs privados) e pede confirmação assinada por HMAC (`confirmar_whitelist`, TTL 120s); para sistemas internos/desconhecidos abre `informar_url_whitelist` com suporte a continuação natural; erros de domínio `pc` (`PC_OFFLINE`, `BRIDGE_DISABLED`) respondem deterministicamente sem síntese Gemini; ponte Windows (`ata-pc-bridge.ps1` + `install.ps1`) passa a aguardar o Tailscale no boot e se reconectar após suspensão/hibernação (`:listenerLifecycle`, delay `PT15S` em `AtLogOn`, trigger `SessionUnlock` e `RestartCount 99`). |
| **`0.21.1`** | Correção de parsing nos comandos instantâneos da Ponte PC (`ata-assistente.json`): remoção de sufixos de dispositivo/navegador (`no PC`, `no meu computador`, `no notebook`, `no Chrome`) em `abrir_site` e limpeza de pontuação separadora (`:`, `-`) nos apelidos de `adicionar_whitelist`, além de `Sanitize-WhitelistAlias` e distinção segura entre apelido com espaços e URL inválida em `ata-pc-bridge.ps1`. |
| **`0.21.0`** | **Fase 2 da Ponte PC Windows 11 (Google Chrome + 12 Perfis + Whitelist via Chat)**: abertura segura de sites no Chrome (`ProcessStartInfo`, sem shell) com seleção dinâmica dos perfis via `Local State` (padrão `Arievilo Davidson` / `Davidson Oliveira`, matching anti-colisão e detecção de ambiguidade), gestão completa de `whitelist-sites.json` pelo chat (`adicionar_whitelist`, `listar_whitelist`, `listar_perfis_chrome`, `remover_whitelist`), fluxo de confirmação segura multi-turno em texto e voz (`confirm_token` uso único + `pendencia` assinada por HMAC, 120s), política de URLs `https://` público ad-hoc + `http://`/LAN na whitelist, comandos instantâneos `⚡` e endurecimento completo (`SG-01`..`SG-10`, rotação `audit.log` 5 MB × 3 e 1 ação PC/turno). |
| **`0.20.1`** | **Organização interna da pasta `web/`**: separação dos arquivos estáticos em `web/css/` (`styles.css`) e `web/js/` (`app.js`, `agenda.js`, `jarvis-orb.js`, `telemetry.js`), mantendo na raiz apenas os arquivos obrigatórios do PWA (`index.html`, `sw.js`, `manifest.webmanifest`, `icon.svg`) com cache sincronizado em `0.20.1`. |
| **`0.20.0`** | **Reordenação livre em Pendências (`STAND-BY`)**: remoção de qualquer ordenação automática nas pendências (`ata-tarefas.json` e `agenda.js`), nova ação `reordenar_pendencias` persistindo a ordem manual diretamente na tabela de `ATA/Tarefas/rotina.md` (com proteção anti-perda de dados e novas pendências entrando no final), arrastar e soltar estilo Notion com alça `⋮⋮` e linha indicadora de posição no desktop, atalho de teclado `Alt+↑`/`Alt+↓`, botões discretos `↑`/`↓` no celular/touch e fila otimista com rollback. |
| **`0.19.0`** | **HUD de Telemetria do Servidor no Palco da Home**: painel minimalista no canto inferior esquerdo dos 60% desktop (`/home`) exibindo CPU, RAM, Disco `/`, HD secundário `DRIVE_REDE` (extensível via `METRICS_EXTRA_DISKS`), Temperatura (`k10temp Tctl` com barra/tooltip até 70 °C) e Uptime em tempo real (polling 5s com pausa automática fora de `/home`, em aba oculta ou no mobile); novo micro-serviço ultraleve `ata-metrics` (`python:3.12-alpine`, stdlib pura, ~15 MiB RAM, `read_only`, `user: 65534:65534`, `cap_drop: ALL`, sem portas no host) atrás do Caddy em `GET /api/sistema` restrito a `admin` humano (`Bearer ata1.*`, `no-store`, `Semaphore(16)` e sanitização CWE-200). |
| **`0.18.0`** | **MVP Ponte Segura ATA ↔ PC Windows 11 via Tailscale**: receptor nativo em PowerShell (`pc-bridge/windows/`) rodando invisível em Sessão Interativa (`conhost.exe --headless`, sem Admin) com bind exclusivo no IP Tailscale (`100.64.0.0/10`), autenticação `HMAC-SHA256` + timestamp (`±30s`) + cache anti-replay (`120s`), rate limit local, Kill Switch (`disabled`), `audit.log` e preparação de `whitelist-sites.json`; novo motor n8n `ata-pc-acoes.json` restrito a `admin` humano + anti-SSRF; comando instantâneo `⚡` (*"ATA, meu PC está online?"*) no orquestrador `ata-assistente.json`; endurecimento do `Caddyfile` com `Content-Security-Policy` estrito e proteção de segredos no `.gitignore`. |
| **`0.17.2`** | **Núcleo 3D Esfera Neural J.A.R.V.I.S.** no palco desktop (`/home`, ~70% responsivo via `ResizeObserver`) em Canvas 2D puro (prata/platina, 154 filamentos de circuito pré-gerados em 3 sub-cascas sem alocação por quadro, 2 anéis orbitais 3D com oclusão frente/fundo, moldura HUD minimalista, título `ATA` acima do núcleo, rastreamento *look-at* expressivo do mouse, FPS adaptativo, `prefers-reduced-motion` dinâmico e 2D leve coerente no mobile/topbar). |
| **`0.16.0`** | **Comandos instantâneos sem chamar IA** no orquestrador `ata-assistente.json` (rotina, pontos do dia, mudança rápida de status, pendências `STAND-BY`, calendário, pessoas e utilidades com 0 chamadas ao Gemini), rota rápida com fallback determinístico contra `503/429` no Briefing Diário e selo `⚡` de execução instantânea no chat do PWA. |
| **`0.15.1`** | Redesign estilo **Notion Dark Mode** nas abas **Tarefas Diárias** (`/tasks`, cards compactos de altura fixa, colunas limitadas à tela com scroll vertical interno por status e criação rápida por coluna) e **Calendário** (`/calendar`, grade plana com cards de prioridade/status, destaque em fundo verde desfocado para `Feito` e riscado translúcido para `Não feito`). |
| **`0.14.2`** | Redesign da **Home (`/home`)** com topbar unificada, layout desktop **60/40** (palco visual à esquerda com núcleo **HUD tecnológico estilo J.A.R.V.I.S.** com `ATA` ao centro, engrenagens contra-rotativas, conexões de circuito e equalizador reativo em `<canvas>` HiDPI + chat à direita com atalhos rápidos) e proteção `CDN-Cache-Control: no-store` no Caddy. |
| **`0.13.1`** | Correção de bugs na edição de eventos/tarefas/pessoas via chat: mapeamento completo de verbos de alteração (`mudar`, `remarcar`, `mover`, `adiar` etc.), desambiguação estrita entre Calendário, Rotina e Pendências em `buscarItem`, validação de datas/horários sem *no-op* silencioso, trava de veracidade na síntese e eliminação de *race condition* de recarga (`invalidate`) no PWA. |
| **`0.13.0`** | **Briefing Diário dinâmico** estilo Jarvis (`ata-briefing.json`) adaptado para **Manhã**, **Tarde** e **Noite**, com saudação incluindo localização e clima local multi-cidade via Open-Meteo (**Nova Friburgo** e **Saquarema**), salvamento automático em `ATA/Briefings/AAAA-MM-DD.md` e botão rápido **Briefing** no topo do PWA. |
| **`0.12.1`** | Quadro **Kanban** interativo com arrastar e soltar (*drag-and-drop*) por status na aba **Tarefas Diárias** (`/tasks`), com atualização otimista dos Pontos do Dia, ordenação por prioridade dentro de cada coluna e colunas na ordem **Não feito → Desnecessário → A fazer → Fazendo → +/- → Feito**. |
| **`0.11.0`** | Rotas SPA dedicadas no PWA (`/home`, `/tasks`, `/calendar`) com preservação de página no `F5` e histórico do navegador; ordenação por prioridade (**Obrigatório → Alta → Baixa**) em Tarefas Diárias; pendências unificadas em `STAND-BY`; calendário mensal em largura total com modal do dia e CSS responsivo para todas as telas; correção dos filtros de Mês e **Pendentes** (`A fazer`) na visão Lista do calendário. |
| **`0.10.0`** | Substituição completa do Notion pelo Obsidian para rotina e calendário (`ATA/Tarefas/rotina.md` e `calendario.md`), nova API CRUD autenticada (`/api/tarefas`), novas abas **Tarefas Diárias** (com Pontos do Dia, prioridades, status, pendências STAND-BY e botão manual **Tudo p/ A fazer**) e **Calendário** (grade mensal + visão lista) no PWA, além de integração total por linguagem natural no chat e remoção da integração e logo do Notion. |
| **`0.9.0`** | Busca inteligente no Obsidian: resumo do histórico por período ("o que fizemos hoje/ontem/essa semana"), nota encontrada por nome aproximado, ranking por assunto e sugestões quando nada é encontrado, sem precisar informar o nome do arquivo. |
| **`0.8.0`** | Orquestrador main com múltiplas ações: o pedido é dividido em até 5 ações executadas em sequência (Loop + Switch por ferramenta no n8n), com síntese única, falha parcial reportada, trava de exclusão por trecho e registro de cada ação no `Historico/`. |
| **`0.7.0`** | Voz única do Gemini (remoção da "Voz Rápida" do aparelho e do seletor de voz) e controle para parar a resposta em áudio (botão **Parar voz** no topo e **Parar** no balão). |
| **`0.6.1`** | Memória de conversa confiável: contexto estruturado (`ultima_pessoa` + `pendencia`) enviado pelo PWA e mesclado por código no n8n (pronomes como "ela" e respostas curtas completam a ação pendente), exclusões nunca completadas automaticamente, remoção de markdown e de saudações repetidas, e indicador de memória no `Historico/`. |
| **`0.6.0`** | Memória relacional de Pessoas no Obsidian (`ATA/Pessoas/` com YAML Frontmatter e wikilinks bidirecionais), memória curta da conversa ativa no PWA (com reset no botão Limpar) e respostas proativas quando faltam dados. |
| **`0.5.1`** | Aceleração da reprodução da Voz IA (`1.25x`) mantendo o timbre natural e atualização das regras em `.agents/` (plano sempre em artefato e classificação SemVer obrigatória). |
| **`0.5.0`** | Publicação oficial em `https://ata.arievilo-dev.com.br` via Cloudflare Tunnel + cabeçalhos de segurança no Caddy, consulta inteligente de "Hoje" (tarefas da rotina semanal + eventos datados + pendentes) e correção do prefixo falado no TTS. |
| **`0.4.1`** | Refinamento visual do PWA: botão de limpar conversa da tela, remoção de emojis, tema em tons de grafite, logo central ampliada e selos das integrações ativas. |
| **`0.4.0`** | Interface Web/PWA instalável (`web/`), gateway HTTPS Caddy, login multiusuário/IoT via `usuarios-ata.json`, entrada por voz com transcrição multimodal Gemini, respostas faladas (TTS nativo e Gemini TTS) e preparação para Tailscale Funnel / Cloudflare Tunnel. |
| **`0.3.0`** | Integração inicial de calendário/CRUD e migração da IA para Google AI (`Gemini 3.5 Flash-Lite`). |
| **`0.2.0`** | Vault dedicado (`ata_vault`), template inicial do Obsidian e primeiro fluxo do n8n lendo notas e gravando histórico diário. |
| **`0.1.1`** | Criação automática de volumes persistentes, auto-pull inicial e padronização do Docker Compose e regras do repositório. |
| **`0.1.0`** | Estrutura inicial da stack Docker (n8n, Obsidian e Ollama) com acesso na rede local. |
