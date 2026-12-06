# Memória Relacional de Pessoas no Obsidian (`ATA/Pessoas/`)

Este guia mostra como ativar e usar o módulo de **Pessoas** do ATA (`n8n/workflows/ata-pessoas.json` + domínio `"pessoas"` no PWA/voz).

---

## 1. Subir a Estrutura da Pasta e Importar os Fluxos

```bash
cd ~/projects/ATA

# 1. Roda o vault-init para criar ATA/Pessoas/ e sua nota raiz com permissão 1000:1000 (sem sobrescrever nada existente)
docker compose up -d --force-recreate vault-init

# 2. Importa o novo fluxo de Pessoas e atualiza o Assistente Unificado
docker exec n8n n8n import:workflow --input=/workflows/ata-pessoas.json
docker exec n8n n8n import:workflow --input=/workflows/ata-assistente.json
```

Depois, abra `http://192.168.1.83:5678` e clique em **Publish** em:
- **`ATA - Memoria de Pessoas (Obsidian)`**
- **`ATA - Assistente Unificado (Web e Voz)`**

---

## 2. Exemplos de Uso por Voz ou Texto (no PWA do ATA)

- **Cadastrar cônjuge (vínculo bidirecional automático):**
  > *"Registra para mim Maria Eduarda Barros Neves de Oliveira como minha esposa"*
  - Cria `ATA/Pessoas/Maria Eduarda Barros Neves de Oliveira.md` com `conjuge: "[[Davidson Costa de Oliveira]]"`;
  - Atualiza `ATA/Pessoas/Davidson Costa de Oliveira.md` com `conjuge: "[[Maria Eduarda Barros Neves de Oliveira]]"`.
- **Enriquecer um cadastro existente sem apagar notas anteriores:**
  > *"Adiciona o apelido Duda na nota da minha esposa e anota que ela gosta de café sem açúcar"*
- **Cadastrar vínculos indiretos (prontos para o futuro grafo):**
  > *"Registra Fulano de Tal como pai da Maria Eduarda"*
- **Consultar e listar:**
  > *"Quem é a minha esposa?"*
  > *"Quais pessoas estão cadastradas na minha memória?"*

---

## 3. Testes Diretos via `curl` (`POST /webhook/ata/pessoas`)

```bash
# Cadastrar / atualizar pessoa diretamente
curl -X POST http://192.168.1.83:5678/webhook/ata/pessoas \
  -H 'Content-Type: application/json' \
  -d '{
    "acao": "registrar",
    "nome": "Maria Eduarda Barros Neves de Oliveira",
    "relacao": "esposa",
    "apelidos": ["Maria", "Duda"]
  }'

# Consultar por relação ou apelido
curl -X POST http://192.168.1.83:5678/webhook/ata/pessoas \
  -H 'Content-Type: application/json' \
  -d '{"acao": "consultar", "busca": "esposa"}'

# Listar todas as pessoas ativas
curl -X POST http://192.168.1.83:5678/webhook/ata/pessoas \
  -H 'Content-Type: application/json' \
  -d '{"acao": "listar"}'
```
