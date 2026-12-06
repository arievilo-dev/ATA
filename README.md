# Documentação da Criação do ATA (Assistente de Trabalho Autônomo)

![Versão](https://img.shields.io/badge/versão-0.3.0-blue)

> **Versão atual:** `0.3.0` *(Versionamento Semântico `MAJOR.MINOR.PATCH`)*

## Ferramentas
- **docker**: mantém os serviços isolados no servidor Linux
- **google ai (gemini flash-lite)**: modelo leve e rápido via API (`GEMINI_API_KEY`) para linguagem natural, síntese de respostas e futuras transcrições multimodais — sem sobrecarregar CPU/RAM locais
- **obsidian**: base de conhecimento e memória/histórico do ATA
- **n8n**: orquestra tudo (recebe pedidos, lê o Obsidian, consulta o Gemini, opera o Notion e grava o histórico)
- **ollama** *(opcional, desativado por padrão via profile `local-llm`)*: disponível no `docker-compose.yaml` apenas para máquinas com GPU/hardware dedicado

```mermaid
flowchart LR
  U["Você (app/site/curl)"] -->|webhook| N[n8n]
  N -->|lê contexto e guia| V[("Vault ATA")]
  N -->|interpreta e sintetiza| G["Google AI (Gemini Flash-Lite)"]
  N -->|CRUD seguro| NT[Notion]
  N -->|grava histórico e mapa| V
  B["Obsidian (navegador)"] --- V
```

## Configuração Inicial (`.env`)

Copie `.env.example` para `.env` e preencha:
- `IP_LOCAL`: IP do servidor na rede local
- `NOTION_API_KEY`: token da integração interna `ATA` em https://www.notion.so/profile/integrations
- `GEMINI_API_KEY`: chave gerada em https://aistudio.google.com/apikey
- `GEMINI_MODEL`: modelo leve padrão (`gemini-3.5-flash-lite`)

```bash
cp -n .env.example .env
```

## Deploy

```bash
docker compose up -d
```

Ordem de inicialização:
1. `vault-init` copia arquivos novos de `vault-template/` para o volume `ata_vault` (sem sobrescrever notas existentes) e encerra.
2. `obsidian` sobe.
3. `n8n` sobe por último.

*(O `ollama` não sobe no deploy padrão para economizar ~1,3 GB de RAM. Caso queira subi-lo em outro hardware: `docker compose --profile local-llm up -d`).*

### Parar e continuar
```bash
docker compose stop    # para
docker compose start   # continua
```

## Acessos

| Serviço | No servidor | Na rede local (`IP_LOCAL` do `.env`) |
| :--- | :--- | :--- |
| n8n | http://localhost:5678 | http://IP_LOCAL:5678 |
| Obsidian | http://localhost:3000 | **https**://IP_LOCAL:3001 (aceite o certificado autoassinado) |

> O Obsidian (imagem linuxserver) exige HTTPS para funcionar fora do `localhost`. Na rede local (PC ou celular), use a porta **3001** com `https://`.

## Vault do ATA

O vault fica no volume `ata_vault`, compartilhado entre os containers:
- Obsidian: `/config/ATA`
- n8n: `/obsidian/ATA`

```
ATA/
├── preferencias.md              # preferências do usuário (contexto para a IA)
├── Integracoes/
│   ├── notion-guia.md           # objetivos e regras de cada área do Notion (manual)
│   └── notion-mapa.md           # IDs, colunas e seções sincronizados pelo n8n (automático)
├── Historico/                   # gerado pelo n8n: um arquivo por dia (AAAA-MM-DD.md)
└── Tarefas/                     # reservado para as próximas fases
```

## Fluxos do n8n

Os workflows ficam versionados em `n8n/workflows/` e são montados no container em `/workflows`.

### Importar / Atualizar
```bash
docker exec n8n n8n import:workflow --input=/workflows/ata-ler-obsidian.json
docker exec n8n n8n import:workflow --input=/workflows/ata-notion.json
docker exec n8n n8n import:workflow --input=/workflows/ata-notion-assistente.json
```
Depois, abra cada workflow no n8n e clique em **Publish / Activate** para ativar a versão mais recente nos webhooks de produção.

### 1. `ATA - Ler nota do Obsidian` (`POST /webhook/ata`)
Lê `ATA/<nota>.md`, responde à pergunta com o Gemini Flash-Lite usando a nota como contexto e registra em `ATA/Historico/AAAA-MM-DD.md`.
- Guia detalhado: [docs/n8n/deploy-test-beta.md](docs/n8n/deploy-test-beta.md)

### 2. `ATA - Notion CRUD e Mapeamento` (`POST /webhook/ata/notion`)
Mapeia páginas/databases do Notion em `Integracoes/notion-mapa.md` e executa `ler`, `criar`, `editar` e `apagar` em listas `to_do`, toggles e databases (incluindo filtros de eventos fora da rotina e intervalos de datas), com bloqueio automático de páginas sensíveis.

### 3. `ATA - Notion Assistente (IA)` (`POST /webhook/ata/notion/comando`)
Recebe perguntas ou ordens em português natural, consulta `preferencias.md` + `notion-guia.md`, usa o Gemini Flash-Lite para planejar a ação, executa no Notion, sintetiza uma resposta direta em português e grava tudo no `Historico/`.
- Guia completo: [docs/n8n/notion-setup.md](docs/n8n/notion-setup.md)

## Histórico de Versões

| Versão | Escopo da Entrega |
| :--- | :--- |
| **`0.3.0`** | Integração completa com Notion (mapeamento, CRUD em páginas/databases, eventos fora da rotina e blocklist de segurança) e migração da IA para Google AI (`Gemini 3.5 Flash-Lite`). |
| **`0.2.0`** | Vault dedicado (`ata_vault`), template inicial do Obsidian e primeiro fluxo do n8n lendo notas e gravando histórico diário. |
| **`0.1.1`** | Criação automática de volumes persistentes, auto-pull inicial e padronização do Docker Compose e regras do repositório. |
| **`0.1.0`** | Estrutura inicial da stack Docker (n8n, Obsidian e Ollama) com acesso na rede local. |
