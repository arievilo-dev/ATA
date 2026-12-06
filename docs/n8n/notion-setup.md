# Integração do ATA com o Notion + Gemini Flash-Lite

Este guia mostra como conectar o ATA ao seu Notion e ao Google AI Studio (`Gemini Flash-Lite`) para **mapear, consultar, criar, editar e apagar** itens por JSON direto ou por **linguagem natural** em poucos segundos — registrando toda a auditoria em `ATA/Historico/AAAA-MM-DD.md`.

---

## 1. Chaves Necessárias no `.env`

1. **Notion (`NOTION_API_KEY`):**
   - Crie uma integração *Internal* chamada `ATA` em https://www.notion.so/profile/integrations (*Read*, *Update* e *Insert content*).
   - No Notion, conecte as páginas-raiz desejadas (`•••` → **Conexões** → `ATA`). Não conecte páginas de Template; subpáginas sensíveis (`Informações`, `ABLF`, `Seminário`) já são barradas automaticamente pela `BLOCKLIST`.
2. **Google AI Studio (`GEMINI_API_KEY`):**
   - Gere sua API Key gratuita em **https://aistudio.google.com/apikey**.
3. Preencha no `.env`:
   ```env
   IP_LOCAL=192.168.1.83
   NOTION_API_KEY=ntn_seu_token_aqui
   GEMINI_API_KEY=AIza_sua_chave_aqui
   GEMINI_MODEL=gemini-3.5-flash-lite
   ```

---

## 2. Aplicar Alterações na Stack e Reimportar Workflows

```bash
# 1. Parar e remover o container antigo do Ollama (libera ~1,3 GB de RAM) e recriar o n8n com as novas variáveis
docker rm -f ollama 2>/dev/null || true
docker compose up -d

# 2. Atualizar o notion-guia.md no volume com a regra de eventos fora da rotina (opcional caso já existisse)
docker cp vault-template/ATA/Integracoes/notion-guia.md n8n:/obsidian/ATA/Integracoes/notion-guia.md

# 3. Importar/atualizar os fluxos no n8n
docker exec n8n n8n import:workflow --input=/workflows/ata-ler-obsidian.json
docker exec n8n n8n import:workflow --input=/workflows/ata-notion.json
docker exec n8n n8n import:workflow --input=/workflows/ata-notion-assistente.json
```

> **Importante no n8n 2.x:** após reimportar um workflow já publicado, abra cada um na interface (`http://IP_LOCAL:5678`) e clique em **Publish** para colocar a nova versão ativa no webhook de produção.

---

## 3. Testes com Linguagem Natural (`POST /webhook/ata/notion/comando`)

O assistente lê suas preferências e o `notion-guia.md`, interpreta sua frase com o Gemini Flash-Lite, consulta/altera o Notion, formula uma resposta objetiva em português (`resposta`) e salva no `Historico/`:

```bash
# Perguntar sobre compromissos agendados fora da rotina semanal nos próximos 7 dias
curl -X POST http://192.168.1.83:5678/webhook/ata/notion/comando \
  -H 'Content-Type: application/json' \
  -d '{"comando":"Quais eventos fora da rotina tenho nos próximos 7 dias?"}'

# Consultar pendências em STAND-BY
curl -X POST http://192.168.1.83:5678/webhook/ata/notion/comando \
  -H 'Content-Type: application/json' \
  -d '{"comando":"O que tem pendente em STAND-BY no meu calendário?"}'

# Criar, concluir e apagar tarefa em linguagem natural
curl -X POST http://192.168.1.83:5678/webhook/ata/notion/comando \
  -H 'Content-Type: application/json' \
  -d '{"comando":"Adiciona comprar cabo de rede em STAND-BY no meu calendário"}'

curl -X POST http://192.168.1.83:5678/webhook/ata/notion/comando \
  -H 'Content-Type: application/json' \
  -d '{"comando":"Marca como concluída a tarefa comprar cabo de rede no calendário"}'

curl -X POST http://192.168.1.83:5678/webhook/ata/notion/comando \
  -H 'Content-Type: application/json' \
  -d '{"comando":"Apaga a tarefa comprar cabo de rede do meu calendário"}'
```

---

## 4. Testes no Motor Direto (`POST /webhook/ata/notion`)

```bash
# Mapear páginas, databases e seções em ATA/Integracoes/notion-mapa.md
curl -X POST http://192.168.1.83:5678/webhook/ata/notion \
  -H 'Content-Type: application/json' \
  -d '{"acao":"mapear"}'

# Ler eventos fora da rotina por janela de datas diretamente
curl -X POST http://192.168.1.83:5678/webhook/ata/notion \
  -H 'Content-Type: application/json' \
  -d '{"acao":"ler","alvo":"Hábitos Atômicos","fora_da_rotina":true,"data_inicio":"2026-12-05","data_fim":"2026-12-12"}'
```
