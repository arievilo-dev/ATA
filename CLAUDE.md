# ATA — Instruções para Agentes (Claude Code)

As regras deste repositório ficam em **`.agents/rules/`**, que é a fonte única de verdade e é lida
nativamente pelo Antigravity. O Claude Code carrega os mesmos arquivos pelos imports abaixo.
Para mudar uma regra, edite o arquivo em `.agents/rules/`, nunca este `CLAUDE.md`.

## Regras obrigatórias

@.agents/rules/development.md
@.agents/rules/git.md

## Adaptação para o Claude Code

- **"Plano em artefato"** (`development.md` §1): no Claude Code, apresente o plano em um arquivo `.md`
  (ou pelo modo de planejamento) antes de alterar arquivos. Se o usuário já colar um plano aprovado
  e pedir para executar, isso conta como aprovação.
- **Infraestrutura** (`development.md` §3): não rode `docker exec`, `docker compose up/down/restart` etc.
  Informe ao usuário os comandos exatos e o resultado esperado.
- **Commits** (`git.md`): só quando o usuário pedir, com Conventional Commits, escopo e descrição em
  português, até 50 caracteres.
- **SemVer**: em toda tarefa que altera o projeto, informe se é `MAJOR`, `MINOR` ou `PATCH` e explique por quê.

## Contexto rápido do projeto

- Visão geral, versão atual e histórico: `README.md`.
- PWA: `web/` (`app.js`, `sw.js`; atualize o `CACHE_NAME` em `sw.js` a cada versão).
- Fluxos do n8n: `n8n/workflows/*.json` (o código dos nós `Code` fica em `jsCode`). Depois de alterar,
  o usuário precisa reimportar o fluxo e clicar em **Publish** no n8n.
- Documentação complementar: `docs/`.
