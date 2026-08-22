# Teste de Conexão n8n com Obsidian (Beta)

Após fazer o deploy do n8n, acesse [http://localhost:5678](http://localhost:5678) e faça a configuração inicial.

Nesse teste iremos conectar o n8n ao Obsidian para ler uma nota e reescrever ou sobrescrever a mesma.

---

## 1. Configuração no Obsidian
- No Obsidian, crie um novo vault (aqui chamaremos de **ATA**).
- Crie uma nota chamada `preferencias.md` dentro desse vault.

---

## 2. Passo a Passo no n8n

### Passo 1: Gatilho e Leitura Inicial
- **Nó 1 (Gatilho):** `On clicking 'Execute'` *(Manual Trigger)*
- **Nó 2 (Leitura):** `Read/Write Files from Disk`
  - **Operation:** `Read File(s) from Disk`
  - **File Path:** `/obsidian/ATA/preferencias.md` *(ajuste "ATA" para o nome do seu vault, se for diferente)*

---

### Passo 2: Extrair o Texto Puro
- **Nó:** `Extract from File`
  - **Operation:** `Extract From Text File`
  - **Input Binary Field:** `data`
  - **Destination Output Field:** `data`
  - *(Transforma o arquivo físico em uma string de texto legível para o sistema)*

---

### Passo 3: Editar / Somar o Texto (Nó Set)
- **Nó:** `Edit Fields (Set)`
  - Clique em **Add Field**:
    - **Name:** `texto_atualizado`
    - **Type:** `String`
    - **Value:** Mude de *"Fixed"* para *"Expression"* e insira:
      ```javascript
      {{ $json.data }}

      * Agente conectado com sucesso ao Cérebro!
      ```
  - *(Pega o texto original lido no passo 2 e junta com a nova frase de teste)*

---

### Passo 4: Empacotar de Volta para Arquivo
- **Nó:** `Convert to File`
  - **Ação:** `Convert to text file`
  - **Text:** Mude para *"Expression"* e insira: `{{ $json.texto_atualizado }}`
  - **Destination Field Name:** `data`
  - *(Transforma o texto modificado no formato de arquivo virtual exigido pelo n8n)*

---

### Passo 5: Salvar / Sobrescrever no Disco
- **Nó:** `Read/Write Files from Disk`
  - **Operation:** `Write File to Disk`
  - **File Path:** `/obsidian/ATA/preferencias.md` *(o mesmo caminho da leitura)*
  - **Input Binary Field:** `data`