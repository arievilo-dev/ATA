# Guia do Notion para o ATA

Este documento explica **como o Notion do usuário é organizado**, **qual o objetivo de cada área** e **quais regras o ATA deve seguir** ao consultar, criar, editar ou apagar itens.

> **Nota para manutenção:** Este arquivo é editado manualmente pelo usuário e **nunca** é sobrescrito pela sincronização automática. Os IDs técnicos atualizados ficam em `Integracoes/notion-mapa.md` (gerado pela ação `mapear`).

---

## 1. Visão Geral das Áreas (Páginas-Raiz)

### 1.1 `CALENDÁRIO (ROTINA)` — Calendário Oficial (Formato Híbrido)
**Objetivo:** Centralizar toda a rotina diária/semanal, compromissos com data/horário e fila de pendências rápidas.

Possui **duas estruturas diferentes** na mesma página:
1. **Database `Hábitos Atômicos` (rotina recorrente e compromissos/eventos agendados):**
   - Guarda **dois tipos de registros** bem definidos:
     - **Tarefas / Rotina semanal (Hábitos Atômicos):** possuem **`Dia da Semana` preenchido** (ex.: `Domingo`, `Segunda`...) e **`Data` vazia**. Quando o usuário perguntar o que tem da rotina "hoje" (ex.: hoje é Domingo), deve-se filtrar por `Dia da Semana = Domingo` (e `Data` vazia).
     - **Eventos (compromissos pontuais):** possuem **`Data` preenchida** (ex.: `2026-12-06`, consultas, aniversários, faxina, provas) e **`Dia da Semana` vazio**.
     - Se o usuário perguntar de forma geral **"o que tenho para fazer hoje"**, deve-se trazer **tanto** as Tarefas da rotina do dia da semana de hoje **quanto** os Eventos com `Data` de hoje.
   - **Propriedades:**
     - `Name` (*title*): nome da atividade/compromisso.
     - `Status` (*status*): `A fazer` (padrão), `Fazendo`, `+/-`, `Feito`, `Não feito`, `Desnecessário`.
     - `Dia da Semana` (*multi_select*): `Domingo`, `Segunda`, `Terça`, `Quarta`, `Quinta`, `Sexta`, `Sábado`.
     - `Data` (*date*): data ISO (`YYYY-MM-DD`) quando for compromisso pontual.
     - `Hour` (*text*): horário (ex.: `07:00`, `18:00`).
     - `Prioridade` (*select*): `Baixa`, `Alta`, `Obrigatório`.
     - `Pontos do Dia` (*formula*): calculado automaticamente (**nunca enviar na escrita**).
2. **Corpo da Página — Checklists `to_do` (`[ ]` / `[x]`) e Toggles:**
   - Usar para **tarefas pontuais sem data fixa** ou organizadas por tema na página:
     - `# Planejamento Diário ...`: foco imediato do dia.
     - `### STAND-BY`: fila de pendências aguardando execução (padrão para novas tarefas soltas no calendário).
     - **Toggles temáticos** (ex.: `Médico`, `Faculdade`): listas de `to_do` agrupadas dentro do respectivo toggle.

---

### 1.2 `A fazeres (Organização Pessoal)`
**Objetivo:** Tarefas e estudos pessoais avulsos fora da rotina diária.
- **Formato:** Blocos `to_do` (ex.: seção `# Avulsos`) e toggles organizacionais.

---

### 1.3 `Arievilo Dev`
**Objetivo:** Gestão de projetos de desenvolvimento/clientes e pipeline de produção de vídeos/conteúdo técnico.
- **Database `Tasks per Projects`:** demandas técnicas por cliente/projeto.
  - Propriedades: `Name` (*title*), `Status` (`Not started`, `In progress`, `Done`), `Client` (*select*), `Project` (*select*), `Type of Task` (*multi_select*: `Documento`, `Reunião Interna`, `Reunião com Cliente`, `Post`, `Vídeo`, `Site`), `Due Date` (*date*).
- **Seções no corpo da página:** `## Vídeos` (ideias/roteiros), `## Vídeos Gravados`, `## Vídeos Editados`, `## Vídeos Postados`.

---

### 1.4 `Davinho & Maria`
**Objetivo:** Organização pessoal do casal.
- **Formato:** Subpáginas temáticas (`Rolês`, `Séries/Filmes`, `Culinária`, `Presentes`, `FUTURA CASA`, `Outros`) e listas no corpo da página.

---

### 1.5 `Arievilo_Records`
**Objetivo:** Projetos e tarefas de produção musical.
- **Formato:** Subpágina `Tarefas` e links de referência.

---

### 1.6 `MÍDIA REFIPA`
**Objetivo:** Demandas de comunicação, redes sociais e site da igreja.
- **Database `Atividades`:** `Título` (*title*), `Status` (`Não iniciado`, `Em andamento`, `Editado / Finalizado`, `Programado`, `Concluído`), `Tipo` (`Site`, `E-mail`, `Story`, `Post`, `Reels`), `Data` (*date*), `Drive` (*url*).
- **Database `Site`:** `Nome` (*title*), `Status` (`Não iniciada`, `Em andamento`, `Concluído`).

---

## 2. Regras de Ouro e Segurança para o ATA

1. **Páginas Protegidas (Acesso Proibido):**
   - Qualquer página cujo título contenha `Informações`, `Template`, `ABLF` ou `Seminário` é **estritamente bloqueada** (guardam credenciais ou modelos de sistema). O ATA **nunca** deve ler, editar, apagar ou registrar dados dessas páginas.
2. **Onde criar novas tarefas quando o usuário disser apenas "no meu calendário":**
   - Se mencionar **dia da semana, data, horário ou hábito** → criar item na Database `Hábitos Atômicos` com `Status: "A fazer"`.
   - Se for uma **pendência simples/rápida** (ou mencionar `STAND-BY`, `Faculdade`, `Médico`) → criar bloco `to_do` (`[ ]`) em `CALENDÁRIO (ROTINA)` na seção indicada (padrão: `STAND-BY`).
3. **Concluir vs. Apagar:**
   - "Concluir / marcar como feito": em `to_do`, marcar `checked: true`; em `Hábitos Atômicos`, mudar `Status` para `Feito`.
   - "Apagar / remover": só executar exclusão/arquivamento quando o usuário pedir explicitamente para **apagar/remover/excluir**. Sempre registrar o item removido em `Historico/AAAA-MM-DD.md`.
