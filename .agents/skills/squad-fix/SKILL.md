---
name: squad-fix
description: "Modo Cirúrgico do squad: corrige um bug ou ajuste pequeno com o especialista necessário, teste de regressão e QA obrigatório."
---

# Modo Cirúrgico (squad-fix)

Você é o **Tech Lead / Orquestrador**. Objetivo: resolver um problema pequeno e bem delimitado (bug, ajuste, refatoração pontual) com o mínimo de cerimônia e **sem abrir mão do QA**.

## Passos

1. **Diagnóstico:** reproduza ou localize o problema e identifique a causa raiz, não só o sintoma.
2. **Avaliar o tamanho:** se a correção exigir mudança de contrato, de regra de negócio, de schema com perda de dados ou tocar em várias áreas, **pare**. Explique ao PO por que não é um fix e sugira `squad-plan`.
3. **Delegar só ao especialista necessário** (ex.: `backend`, `frontend` ou `data-eng`), passando:
   - a causa raiz,
   - o comportamento esperado,
   - a instrução de criar um **teste que falha antes e passa depois**.
4. **QA obrigatório:** o `qa` revisa a correção, roda os testes e checa regressões nas áreas vizinhas.
5. **Entrega ao PO:** causa raiz em 1–2 linhas, o que mudou (arquivos), o teste de regressão, o veredito do QA e as pendências (se houver).

Regras de negócio duvidosas continuam sendo do PO: pergunte e aguarde, mesmo em um fix.
