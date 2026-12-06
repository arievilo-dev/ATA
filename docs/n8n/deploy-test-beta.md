# Teste de Conexão n8n + Obsidian + Gemini (Beta)

Fluxo pronto: `n8n/workflows/ata-ler-obsidian.json` (**ATA - Ler nota do Obsidian**).

---

## 1. Pré-requisitos
- `GEMINI_API_KEY` configurada no `.env` (gerada em https://aistudio.google.com/apikey)
- Stack rodando: `docker compose up -d`
- Conta owner criada no n8n (`http://IP_LOCAL:5678`)

## 2. Importar o fluxo
```bash
docker exec n8n n8n import:workflow --input=/workflows/ata-ler-obsidian.json
```
Abra o workflow no n8n e clique em **Publish / Activate**.

## 3. Teste pela rede (produção)
```bash
curl -X POST http://IP_LOCAL:5678/webhook/ata \
  -H 'Content-Type: application/json' \
  -d '{"nota":"preferencias","pergunta":"Qual é a minha ferramenta de calendário oficial?"}'
```
Resposta esperada (~1–2 segundos):
```json
{ "ok": true, "nota": "preferencias", "pergunta": "...", "resposta": "...", "historico": "ATA/Historico/AAAA-MM-DD.md" }
```
