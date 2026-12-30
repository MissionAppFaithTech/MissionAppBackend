# Deploy da API

Uma imagem serve para tudo ([ADR-0053](../architecture/decisions/0053-imagem-unica-da-api.md)).

## Construir e testar

```bash
docker build -t missionapp-api .
node --test infra/docker/api-image.test.mjs
```

O CI faz o mesmo em todo PR. Para publicar no GHCR, rode o workflow **Deploy** no GitHub.

## Colocar uma versão no ar

Nesta ordem:

1. **Migrations**, uma vez. Se falhar, pare: a versão antiga continua atendendo.

   ```bash
   node ace.js migration:run --force --no-schema-generate
   ```

2. **Índices da busca:** `node ace.js search:reindex-catalogs`.
3. **Workers**, um processo de cada, com a imagem nova.
4. **Servidor:** `node bin/server.js`, o comando padrão. Só mande tráfego depois de `GET /health/ready` responder 200.

| Worker                                     | O que faz                                |
| ------------------------------------------ | ---------------------------------------- |
| `node ace.js queue:workers`                | E-mails e os demais jobs                 |
| `node ace.js queue:counters-sync`          | Contadores de curtidas e seguidores      |
| `node ace.js queue:auth-cleanup`           | Limpeza de sessões e tentativas de senha |
| `node ace.js queue:media-assets-cleanup`   | Limpeza de envios abandonados            |
| `node ace.js queue:security-notifications` | Avisos de segurança por e-mail           |

Na primeira instalação, rode também `node ace.js storage:setup` (cria os buckets) e `node ace.js admin:create`.

## Configuração

- As variáveis estão no `.env.example`. Em produção a API não sobe sem as obrigatórias.
- `NODE_ENV=production`, `HOST`, `PORT=3333` e `TZ` já vêm na imagem.
- Some `DB_POOL_MAX` de todos os processos: precisa caber no `max_connections` do PostgreSQL.
- O usuário do site no Dragonfly principal fica num arquivo lido ao iniciar (`--aclfile`; exemplo em `infra/stack/prepare.mjs`).
  Criado por comando, ele some quando o Dragonfly reinicia, e ninguém mais entra.
- `METRICS_TOKEN` liga as medidas que o Prometheus lê ([ADR-0055](../architecture/decisions/0055-medidas-e-avisos-por-email.md)).
- Rode com `--read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges`.
- A porta 3333 só aceita conexões do nginx ([certificados](./site-certificate.md)).
- Os 10 segundos que o Docker dá para encerrar bastam: o servidor termina os pedidos e os workers, o job em andamento.

## Voltar atrás

Suba a imagem anterior. Não reverta as migrations: a versão antiga precisa funcionar com o banco novo. Por isso, remover
ou renomear uma coluna exige dois deploys.
