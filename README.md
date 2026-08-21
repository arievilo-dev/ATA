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

## OBS: Na primeira vez que você for rodar o docker:
- O modelo `llama3.1:8b` será baixado automaticamente pelo container do Ollama.
- Caso queira conferir o download acesse seu navegador: http://localhost:11434/api/tags ou:
```bash
docker logs -f ollama
```
- Faça o login/configuração inicial no Obsidian.
- Faça o login/configuração inicial no n8n.

## Acessos
- Ollama: http://localhost:11434
- Obsidian: http://localhost:3000
- n8n: http://localhost:5678

Caso queira acessar pelo celular você vai descobrir seu IP_LOCAL e fazer o acesso por ele.

No arquivo .env você pode configurar o IP_LOCAL.
- Ollama: [IP_LOCAL]:11434
- Obsidian: [IP_LOCAL]:3000
- Obsidian mobile: [IP_LOCAL]:3001
- n8n: [IP_LOCAL]:5678

Obs. Lembre-se de liberar as portas na firewall do windows para que o acesso externo seja permitido, caso contrário não será possível acessar de outros dispositivos.