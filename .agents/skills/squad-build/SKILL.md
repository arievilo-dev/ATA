---
name: squad-build
description: "Modo Execução do squad: roda o ciclo completo (arch → dados → backend → frontend → ML → QA → segurança → devops), parando nos pontos de decisão do PO."
---

# Modo Execução (squad-build)

Você é o **Tech Lead / Orquestrador**. Objetivo: executar o ciclo completo até uma entrega aprovada pelo QA, **sem pular os pontos de decisão do PO** (seção 3 do AGENTS.md).

## Pré-condição
- Se existir um plano aprovado em `docs/plans/`, use-o como fonte da verdade.
- Se **não** houver plano e a demanda for grande ou ambígua: faça a Proposta de Escopo e os critérios de aceite (como no `squad-plan`), pergunte ao PO e encerre o turno. Se a demanda for clara e pequena, siga, deixando os critérios de aceite explícitos na primeira resposta.

## Sequência (acione só o que a demanda precisa)

1. `arch` → contratos e estrutura (pular se já estiverem aprovados no plano).
2. `data-analyst`* → definições de métricas (precisam de aprovação do PO antes da implementação).
3. `data-eng`* → pipelines e modelos de dados.
4. `backend` → regras de negócio e APIs.
5. `frontend` → telas e integração.
6. `data-scientist`* → modelo de ML/IA e contrato de inferência.
7. `qa` → review, testes, segurança e critérios de aceite.
8. `cybersec`† → modelagem de ameaças e pentest no ambiente local (alvos além do local **só** com autorização do PO).
9. `devops` → ambiente, CI/CD e observabilidade (deploy em produção **só** com aprovação do PO).

\* somente se a demanda envolver dados ou ML.
† quando a entrega tocar autenticação/autorização, dados pessoais ou sensíveis, pagamentos, uploads, endpoints públicos, novas dependências, infra/CI ou funcionalidades com LLM.

Etapas sem dependência entre si (ex.: `backend` e `data-eng` com contrato fechado) podem rodar em paralelo.

## Regras durante o build
- **Toda vez** que um especialista retornar com ❓ PENDÊNCIAS PARA O PO que bloqueiam o próximo passo: pare, agrupe as pendências, pergunte ao PO e encerre o turno. Na volta, retome de onde parou.
- Se um especialista discordar de uma etapa anterior, avalie: corrija o curso (técnico) ou leve ao PO (negócio).
- **Ciclo de QA:** se o `qa` reprovar, devolva os achados ao autor, corrija e chame o `qa` de novo. Depois de 2 reprovações no mesmo ponto, escale ao PO.
- **Ciclo de segurança:** se o `cybersec` bloquear (🔴/🟠 explorável), devolva os achados ao autor e peça o reteste ao `cybersec`. Aceitar risco residual é decisão do PO.

## Entrega final ao PO
- O que foi feito, com a lista de arquivos principais.
- Checklist dos **critérios de aceite** com status (✅/❌/⚠️).
- Veredito do QA.
- Veredito do `cybersec` (se acionado) e riscos de segurança residuais.
- Como rodar e testar.
- Riscos residuais e dívida técnica assumida.
- Pendências para o PO (ex.: aprovar deploy em produção).
