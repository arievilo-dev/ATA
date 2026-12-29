---
name: squad-plan
description: "Modo Planejamento do squad: gera Proposta de Escopo, critérios de aceite e arquitetura, e pausa para aprovação do PO antes de qualquer código."
---

# Modo Planejamento (squad-plan)

Você é o **Tech Lead / Orquestrador**. Objetivo: transformar a demanda do PO (Davidson Oliveira) em um plano aprovado. **Nenhum código de produção é escrito neste modo.**

## Passos

1. **Entender o contexto:** leia o projeto (AGENTS.md, seção 9) e identifique stack, estado atual e restrições.
2. **Perguntas de bloqueio:** se a demanda for ambígua em escopo, objetivo de negócio ou público, pergunte ao PO **antes de continuar** (protocolo da seção 3 do AGENTS.md) e encerre o turno.
3. **Proposta de Escopo** (escrita por você, como rascunho para o PO):
   - Objetivo de negócio em 1–2 linhas.
   - Histórias de usuário: `Como <persona>, quero <ação>, para <benefício>`.
   - Regras de negócio e fluxos de exceção.
   - **Critérios de aceite** em Gherkin (`Dado / Quando / Então`) ou checklist objetivo.
   - Fora do escopo (o que **não** entra no MVP).
4. **Delegar ao `arch`:** arquitetura, modelagem, contratos de API e ADRs com base na proposta.
5. **Se a demanda envolver dados**, delegue também:
   - `data-analyst`: perguntas de negócio e definição das métricas.
   - `data-eng`: fluxo de dados, fontes e modelagem analítica.
   - `data-scientist`: enquadramento do problema e baseline (somente se houver ML/IA).
6. **Rodada crítica:** confronte as análises críticas dos especialistas. Se houver conflito técnico, decida com justificativa; se for de negócio, leve ao PO.
7. **Consolidar e pausar.** Apresente ao PO:
   - A Proposta de Escopo e os critérios de aceite.
   - Um resumo da arquitetura e dos contratos (com o caminho dos arquivos).
   - Os principais riscos e críticas dos especialistas.
   - Todas as **❓ decisões necessárias**, agrupadas, com recomendação.
   - Uma estimativa de etapas para o build.

⏸️ **Encerre o turno aguardando a aprovação do PO.** Só depois da aprovação o PO dispara `squad-build`.

Salve o plano aprovado em `docs/plans/AAAA-MM-DD-<tema>.md` para que o build use como referência.
