# Documentação da Criação do ATA (Assistente de Trabalho Autônomo)

## Ferramentas
- docker (Objetivo: Mater tudo rodando no windows de forma isolada)
- ollama (Objetivo: rodar LLM)
- obsidian (Objetivo: Ter uma base de conhecimento)
- n8n (Objetivo: Orquestrar tudo)

Obs. A ordem do deploy deve ser seguida conforme abaixo, pois um depende do outro, principalmente o n8n que precisa ser feito o deploy linkado ao obsidian para poder acessar a base de conhecimento, e o ollama que precisa estar rodando para o n8n poder se comunicar com ele.

## Deploy Rápido (Recomendado)

### Opção de Deploy via Docker Compose
```bash
docker-compose up -d
```

### stop/continue via Docker Compose
```bash
# Pra parar
docker-compose stop
# Pra continuar
docker-compose start
```

## Deploy Manual (Passo a Passo)

### Deploy do Ollama
OBS. Para esse projeto utilizei de base o llama3.1 (versão 8b) por ser leve e inteligente 'o suficiente' para as tarefas que ele executa, porém fique a vontade para usar qualquer outro modelo, e se achar por bem até modelos em nuvem.
- Criação do disco virtual
```bash
docker volume create ollama_data
```
- Criação do container
```bash
docker run -d \
    --gpus all \
    --name ollama \
    -v ollama_data:/root/.ollama \
    -p 11434:11434 \
    ollama/ollama
```

### Deploy do Obsidian
- Criação do disco virtual
```bash
docker volume create obsidian_vault
```
- Criação do container
```bash
docker run -d \
    --name obsidian \
    -p 3000:3000 \
    -v obsidian_vault:/config \
    lscr.io/linuxserver/obsidian:latest
```

### Deploy do n8n
- Criação do disco virtual
```bash
docker volume create n8n_data
```
- Criação do container
```bash
docker run -d \
    --name n8n \
    -p 5678:5678 \
    -v n8n_data:/home/node/.n8n \
    -v obsidian_vault:/obsidian \
    docker.n8n.io/n8nio/n8n
```

### stop/continue após Deploy
```bash
# Pra parar
docker stop n8n ollama obsidian
# Pra continuar
docker start n8n ollama obsidian
```

## OBS: Na primeira vez que você for rodar o docker, você deve:
- Baixar o modelo
```bash
docker exec -it ollama ollama pull llama3.1:8b
```
- Fazer o login/configuração inicial no obsidian
- Fazer login/configuração inicial no n8n

## Acessos
- Ollama: http://localhost:11434
- Obsidian: http://localhost:3000
- n8n: http://localhost:5678