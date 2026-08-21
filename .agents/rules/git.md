# Regras de Git e Versionamento

Este documento define as regras obrigatórias de Git e padronização de commits para os agentes de IA.

---

## 1. Execução Estrita sob Demanda
- **NUNCA** execute comandos de `git commit` ou `git push` por iniciativa própria ou de forma automática.
- Operações de commit e push só devem ser realizadas se forem **estrita e explicitamente solicitadas pelo usuário**.

---

## 2. Separação de Commits (Commits Atômicos)
- **SEMPRE** separe os commits se as alterações pertencerem a tópicos, contextos ou escopos diferentes.
- Nunca agrupe alterações de naturezas distintas em um único commit.
- Organize os arquivos em *stage* (`git add`) e faça commits separados para cada mudança lógica.

---

## 3. Padrão de Mensagens de Commit (Conventional Commits)

As mensagens de commit devem seguir rigorosamente o padrão **Conventional Commits**:

```text
<tipo>(<escopo>): <descrição>
```

### Tipos Permitidos e Exemplos:

| Tipo | Finalidade | Exemplo |
| :--- | :--- | :--- |
| **`feat`** | Nova funcionalidade | `feat(student): add name to serializer` |
| **`fix`** | Correção de bug | `fix(auth): fix password reset token validation` |
| **`docs`** | Alterações apenas na documentação | `docs(readme): update install instructions` |
| **`style`** | Alterações de formatação/estilo que não afetam a lógica | `style(student): remove unused import` |
| **`test`** | Criar ou ajustar testes | `test(student): add test for creation view` |
| **`ci`** | Alterações em pipelines de CI/CD | `ci(github): add test job and coverage badge` |
| **`chore`** | Tarefas de infra, dependências, scripts, configurações | `chore(deps): update djangorestframework` |
| **`build`** | Alterações no sistema de build ou Docker | `build(docker): add entrypoint for production` |
| **`perf`** | Melhorias de performance real | `perf(query): add index to student foreign key` |
