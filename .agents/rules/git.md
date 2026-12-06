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

### 3.1. Idioma Obrigatório
- O tipo (`feat`, `fix`, `docs`, `chore`, `build`, etc.) permanece no padrão Conventional Commits em inglês.
- O escopo e a **descrição do commit DEVEM ser OBRIGATORIAMENTE em Português**.

### 3.2. Tipos Permitidos e Exemplos:

| Tipo | Finalidade | Exemplo |
| :--- | :--- | :--- |
| **`feat`** | Nova funcionalidade | `feat(aluno): adicionar nome ao serializer` |
| **`fix`** | Correção de bug | `fix(auth): corrigir validacao do token` |
| **`docs`** | Alterações na documentação | `docs(readme): atualizar instrucoes de deploy` |
| **`style`** | Formatação/estilo sem alterar lógica | `style(aluno): remover imports nao utilizados` |
| **`test`** | Criar ou ajustar testes | `test(aluno): adicionar teste de criacao` |
| **`ci`** | Alterações em pipelines de CI/CD | `ci(github): adicionar job de testes` |
| **`chore`** | Tarefas de infra, deps, configs gerais | `chore(deps): atualizar dependencias` |
| **`build`** | Sistema de build ou Docker | `build(docker): adicionar entrypoint no compose` |
| **`perf`** | Melhorias de performance | `perf(banco): adicionar indice na busca` |

---

## 4. Limite de Tamanho da Mensagem
- A mensagem do commit **NUNCA deve ultrapassar 50 caracteres** no total (incluindo tipo, escopo e descrição).
- Seja direto e conciso para manter a mensagem dentro do limite estrito de 50 caracteres.

---

## 5. Versionamento Semântico (SemVer `X.Y.Z`)
- O projeto utiliza **Semantic Versioning (`MAJOR.MINOR.PATCH`)** mantido oficialmente no `README.md` (e em tags Git `vX.Y.Z` quando solicitado):
  - **`MAJOR` (`X`)**: mudanças incompatíveis de arquitetura ou marco `1.0.0` de produção estável (permanece `0` durante a fase de MVP).
  - **`MINOR` (`Y`)**: adição de novas funcionalidades ou integrações retrocompatíveis (`feat`).
  - **`PATCH` (`Z`)**: correções de bugs, ajustes operacionais de infra/build ou melhorias sem nova funcionalidade (`fix`, `build`, `perf`, `style`).
- **Classificação Obrigatória em Toda Tarefa:** em **toda** tarefa que envolva alteração no projeto, o agente deve verificar e informar explicitamente no chat se a mudança é **`MAJOR`**, **`MINOR`** ou **`PATCH`**, **justificando o motivo** dessa classificação.
- Sempre que o usuário solicitar fechar/publicar uma nova entrega com commits, verifique se a versão em `README.md` (e seu histórico resumido) deve ser incrementada conforme a classificação justificada.
