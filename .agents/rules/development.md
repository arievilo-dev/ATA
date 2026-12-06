# Regras de Desenvolvimento e Fluxo de Trabalho

Este documento define o fluxo obrigatório de planejamento e aprovação para agentes de IA atuando neste repositório.

---

## 1. Plano de Implementação Obrigatório (Sempre em Artefato)
- Diante de qualquer solicitação de implementação, sugestão de melhoria ou dúvida que envolva alteração no projeto:
  - O agente **SEMPRE** deve criar e apresentar previamente um **plano de implementação no formato de artefato** (arquivo `.md` de artefato) antes de fazer qualquer modificação em arquivos.
  - Nunca apresente o plano apenas em texto solto no chat: gere o artefato e referencie-o no chat para revisão do usuário.
  - O plano pode ser curto e direto para tarefas simples, ou detalhado para tarefas de maior impacto.
  - O plano deve deixar claro quais arquivos serão criados, modificados ou removidos, além da lógica proposta.

---

## 2. Aprovação Prévia do Usuário
- O agente **NUNCA** deve aplicar alterações ou criar/editar arquivos sem o consentimento prévio do usuário.
- O agente deve aguardar a confirmação explícita do usuário (ex.: *"aprovado"*, *"sim"*, *"prossiga"*) para dar início à execução das mudanças propostas no plano.

---

## 3. Execução de Infraestrutura (Somente o Usuário)
- O agente **NUNCA** deve executar comandos que subam, parem, recriem ou alterem containers, volumes, redes, imagens ou serviços.
  - Exemplos proibidos: `docker compose up/down/start/stop/restart`, `docker run`, `docker exec`, `docker pull`, `docker volume rm`, `systemctl`, etc.
- O agente deve **apenas alterar código e arquivos** do projeto.
- Para testar qualquer funcionalidade, o agente deve **informar via chat os comandos exatos** que o usuário deve rodar, explicando o resultado esperado de cada um.
- Comandos somente leitura e de validação estática (ex.: `docker compose config`, validar JSON/YAML, `git status`) são permitidos.
