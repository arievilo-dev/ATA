# Teste de Conexão n8n + Obsidian + Ollama (Beta)

Fluxo pronto: `n8n/workflows/ata-ler-obsidian.json` (**ATA - Ler nota do Obsidian**).

---

## 1. Pré-requisitos
- Stack rodando: `docker compose up -d`
- Conta owner criada no n8n (http://IP_LOCAL:5678)
- A nota `preferencias.md` já é criada automaticamente pelo `vault-init` (a partir de `vault-template/ATA/`)

## 2. Importar o fluxo
```bash
docker exec n8n n8n import:workflow --input=/workflows/ata-ler-obsidian.json
```
Recarregue o n8n no navegador: o workflow aparece na lista. Reimportar o mesmo arquivo atualiza o workflow (o `id` é fixo).

## 3. O que o fluxo faz

```mermaid
flowchart LR
  W["Webhook POST /webhook/ata"] --> N[Normalizar entrada]
  M[Teste manual] --> T[Entrada de teste] --> N
  N --> R["Ler /obsidian/ATA/nota.md"] --> E{Nota existe?}
  E -- sim --> X[Extrair texto] --> P[Montar prompt] --> O["Ollama /api/generate"]
  O --> H[Montar registro] --> C[Converter registro] --> S["Append em Historico/AAAA-MM-DD.md"] --> J[Responder JSON]
  E -- não --> F[Responder 404]
```

| Nó | Função |
| :--- | :--- |
| Webhook / Teste manual | Entrada: `nota` (sem `.md`) e `pergunta` |
| Normalizar entrada | Define padrões e remove `..` e `/` inicial do nome da nota |
| Ler nota do Obsidian | `Read/Write Files from Disk` em `/obsidian/ATA/<nota>.md` |
| Perguntar ao Ollama | `HTTP Request` para `http://ollama:11434/api/generate` (rede interna do Docker, sem credenciais) |
| Salvar no Historico | Adiciona (append) o registro no arquivo diário do histórico |

## 4. Testes

### 4.1 Pelo editor (sem ativar)
Abra o workflow e clique em **Execute workflow**: usa o nó **Teste manual** com a nota `preferencias`.
Os nós de resposta ao webhook são ignorados nesse modo.

### 4.2 Pela rede (webhook de teste)
No editor, clique em **Execute workflow** com o Webhook selecionado (ele fica "escutando") e rode:
```bash
curl -X POST http://IP_LOCAL:5678/webhook-test/ata \
  -H 'Content-Type: application/json' \
  -d '{"nota":"preferencias","pergunta":"Qual é a minha ferramenta de calendário oficial?"}'
```

### 4.3 Produção (workflow ativo)
Ative o workflow (**Publish/Activate**) e use `/webhook/ata`:
```bash
curl -X POST http://IP_LOCAL:5678/webhook/ata \
  -H 'Content-Type: application/json' \
  -d '{"nota":"preferencias","pergunta":"Qual é o tom de voz do agente?"}'
```
Resposta esperada:
```json
{ "ok": true, "nota": "preferencias", "pergunta": "...", "resposta": "...", "historico": "ATA/Historico/2026-12-05.md" }
```

### 4.4 Nota inexistente
```bash
curl -i -X POST http://IP_LOCAL:5678/webhook/ata \
  -H 'Content-Type: application/json' -d '{"nota":"nao-existe"}'
```
Esperado: `HTTP 404` com `{"ok":false,"erro":"Nota não encontrada: ATA/nao-existe.md"}`.

> Com 2 CPUs e sem GPU, a primeira chamada demora mais (o modelo é carregado na memória). Depois disso, ele fica carregado por 30 min (`OLLAMA_KEEP_ALIVE`).
