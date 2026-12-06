# Documentação da Criação do ATA (Assistente de Trabalho Autônomo)

## Ferramentas
- **docker**: mantém tudo rodando isolado no servidor Linux
- **ollama**: roda o LLM local (`llama3.2:1b`, leve para CPU)
- **obsidian**: base de conhecimento e memória/histórico do ATA
- **n8n**: orquestra tudo (recebe pedidos, lê o Obsidian, consulta o Ollama, grava o histórico)

```mermaid
flowchart LR
  U["Você (app/site/curl)"] -->|webhook| N[n8n]
  N -->|lê notas| V[("Vault ATA")]
  N -->|pergunta| O[Ollama]
  N -->|grava histórico| V
  B["Obsidian (navegador)"] --- V
```

## Deploy

```bash
docker compose up -d
```

Ordem de inicialização (automática, via `depends_on`):
1. `vault-init` cria a estrutura inicial do vault a partir de `vault-template/` (não sobrescreve notas existentes) e sai.
2. `ollama` e `obsidian` sobem.
3. `n8n` sobe por último.

### Parar e continuar
```bash
docker compose stop    # para
docker compose start   # continua
```

## Na primeira vez
- O modelo `llama3.2:1b` é baixado automaticamente pelo Ollama. Para acompanhar:
  ```bash
  docker logs -f ollama
  ```
  ou acesse http://localhost:11434/api/tags
- **n8n**: acesse e crie a conta de dono (owner).
- **Obsidian**: acesse, clique em **"Open folder as vault"** e escolha `/config/ATA`.
- **Importar o fluxo do n8n** (ver abaixo).

## Acessos

| Serviço | No servidor | Na rede local (`IP_LOCAL` do `.env`) |
| :--- | :--- | :--- |
| n8n | http://localhost:5678 | http://IP_LOCAL:5678 |
| Obsidian | http://localhost:3000 | **https**://IP_LOCAL:3001 (aceite o certificado autoassinado) |
| Ollama (API) | http://localhost:11434 | http://IP_LOCAL:11434 |

> O Obsidian (imagem linuxserver) exige HTTPS para funcionar fora do `localhost`. Por isso, na rede local (PC ou celular), use a porta **3001** com `https://`.

Se o firewall estiver ativo, libere as portas `5678`, `3001` e `11434`.

## Vault do ATA

O vault fica no volume `ata_vault`, compartilhado entre os containers:
- Obsidian: `/config/ATA`
- n8n: `/obsidian/ATA`

```
ATA/
├── preferencias.md   # preferências do usuário (contexto para a IA)
├── Historico/        # gerado pelo n8n: um arquivo por dia (AAAA-MM-DD.md)
└── Tarefas/          # reservado para as próximas fases
```

## Fluxos do n8n

Os workflows ficam versionados em `n8n/workflows/` e são montados no container em `/workflows`.

### Importar
```bash
docker exec n8n n8n import:workflow --input=/workflows/ata-ler-obsidian.json
```
Depois, abra o workflow no n8n e clique em **Publish/Activate** para ativar o webhook de produção.

### `ATA - Ler nota do Obsidian`
Recebe `{ nota, pergunta }`, lê `ATA/<nota>.md`, pergunta ao Ollama usando a nota como contexto, registra tudo em `ATA/Historico/AAAA-MM-DD.md` e devolve a resposta.

```bash
curl -X POST http://IP_LOCAL:5678/webhook/ata \
  -H 'Content-Type: application/json' \
  -d '{"nota":"preferencias","pergunta":"Qual é a minha ferramenta de calendário oficial?"}'
```

Detalhes e testes: [docs/n8n/deploy-test-beta.md](docs/n8n/deploy-test-beta.md)
