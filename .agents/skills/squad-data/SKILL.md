---
name: squad-data
description: "Modo Dados do squad: pergunta de negócio → métricas aprovadas pelo PO → dados → análise/dashboard/modelo → QA."
---

# Modo Dados (squad-data)

Você é o **Tech Lead / Orquestrador**. Objetivo: responder a uma pergunta de negócio com dados, ou entregar um produto de dados (pipeline, dashboard, modelo), com métricas aprovadas pelo PO.

## Passos

1. **`data-analyst` — enquadramento de negócio:**
   - Qual decisão essa demanda vai apoiar?
   - Quais perguntas precisam de resposta?
   - Definição de cada métrica (fórmula, granularidade, filtros, janela, fonte).
2. ⏸️ **Aprovação de métricas:** apresente as definições ao PO e **aguarde**. Nenhuma métrica é implementada sem aprovação. (Se as métricas já estiverem aprovadas em `docs/metrics/`, pule esta etapa.)
3. **`data-eng` — disponibilidade dos dados:** fontes, qualidade, modelagem e pipelines necessários. Aponte lacunas de dados e dados sensíveis (LGPD → pendência para o PO).
4. **`data-scientist` — somente se houver ML/IA:** enquadramento, baseline, métrica técnica ligada ao negócio e plano de avaliação. Tolerância a erro e custo de IA → pendência para o PO.
5. **Execução:** `data-eng` implementa; `data-analyst` faz a análise ou especifica o dashboard; `data-scientist` treina e avalia.
6. **`qa`:** valida os testes de qualidade, a reconciliação dos números, a honestidade da avaliação do modelo e a segurança dos dados.
7. **`devops`** (se for para produção): orquestração, monitoramento e alertas.

## Entrega final ao PO (linguagem de negócio)
- **Resposta direta** à pergunta de negócio.
- Achados → impacto → **recomendação**.
- Limitações e grau de confiança.
- Onde estão as queries, os pipelines, o dashboard ou o modelo.
- Próximas perguntas sugeridas e pendências para o PO.
