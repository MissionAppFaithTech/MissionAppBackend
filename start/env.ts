/*
|--------------------------------------------------------------------------
| Serviço de variáveis de ambiente
|--------------------------------------------------------------------------
|
| O método `Env.create` cria uma instância do serviço Env. O serviço
| valida as variáveis de ambiente e também converte os valores
| para tipos de dados do JavaScript.
|
*/

import { parseRateLimitOverrides } from '#utils/rate_limit_overrides'
import { Env } from '@adonisjs/core/env'

export default await Env.create(new URL('../', import.meta.url), {
  // Node
  NODE_ENV: Env.schema.enum(['development', 'production', 'test'] as const),
  PORT: Env.schema.number(),
  HOST: Env.schema.string({ format: 'host' }),
  LOG_LEVEL: Env.schema.string(),

  // App
  APP_KEY: Env.schema.secret(),

  // NOTE: chave própria dos dados bancários, separada do APP_KEY para que trocar
  // ou vazar um não comprometa o outro. Obrigatória com KMS_DRIVER=local; opcional
  // com KMS externo (vault_transit / aws_kms) após migração de ciphertexts legados.
  FINANCIAL_DATA_ENCRYPTION_KEY: Env.schema.secret.optional(),
  FINANCIAL_DATA_ENCRYPTION_PREVIOUS_KEYS: Env.schema.secret.optional(),

  // NOTE: chaves dedicadas para PII confidencial (email, telefone privado,
  // documento de identidade, CEP/bairro) e blind index HMAC-SHA256 (ADR-0046).
  // PII_ENCRYPTION_KEY é obrigatória com KMS_DRIVER=local; opcional com KMS externo.
  PII_ENCRYPTION_KEY: Env.schema.secret.optional(),
  PII_ENCRYPTION_PREVIOUS_KEYS: Env.schema.secret.optional(),
  PII_BLIND_INDEX_KEY: Env.schema.secret(),
  PII_BLIND_INDEX_PREVIOUS_KEYS: Env.schema.secret.optional(),

  // NOTE: chave privada RSA-2048+ PKCS#8 em base64 para envelope ponta-a-ponta
  // (Browser → Backend, anti-MITM e BFF não confiável — ADR-0046). Obrigatória
  // em produção; em dev/test gera par efêmero quando ausente.
  SECURITY_ENVELOPE_PRIVATE_KEY: Env.schema.secret.optional(),
  SECURITY_ENVELOPE_PREVIOUS_PRIVATE_KEYS: Env.schema.secret.optional(),

  // NOTE: KMS para envelope encryption (ADR-0043 / ADR-0046).
  // `local`: KEKs derivadas de env vars; `vault_transit`: OpenBao / HashiCorp Vault
  // Transit (self-hosted VPS/VKS); `aws_kms`: AWS KMS via SigV4.
  KMS_DRIVER: Env.schema.enum.optional(['local', 'aws_kms', 'vault_transit'] as const),
  KMS_DEK_CACHE_TTL_MS: Env.schema.number.optional(),
  KMS_DEK_CACHE_MAX_USES: Env.schema.number.optional(),

  // AWS KMS (KMS_DRIVER=aws_kms)
  AWS_KMS_REGION: Env.schema.string.optional(),
  AWS_KMS_ENDPOINT: Env.schema.string.optional({ format: 'url', tld: false }),
  AWS_KMS_FINANCIAL_KEY_ID: Env.schema.string.optional(),
  AWS_KMS_PII_KEY_ID: Env.schema.string.optional(),
  AWS_KMS_FINANCIAL_PREVIOUS_KEY_IDS: Env.schema.string.optional(),
  AWS_KMS_PII_PREVIOUS_KEY_IDS: Env.schema.string.optional(),
  AWS_KMS_ACCESS_KEY_ID: Env.schema.string.optional(),
  AWS_KMS_SECRET_ACCESS_KEY: Env.schema.secret.optional(),
  AWS_KMS_SESSION_TOKEN: Env.schema.secret.optional(),

  // OpenBao / HashiCorp Vault Transit (KMS_DRIVER=vault_transit)
  VAULT_ADDR: Env.schema.string.optional({ format: 'url', tld: false }),
  VAULT_TOKEN: Env.schema.secret.optional(),
  VAULT_ROLE_ID: Env.schema.string.optional(),
  VAULT_SECRET_ID: Env.schema.secret.optional(),
  VAULT_K8S_ROLE: Env.schema.string.optional(),
  VAULT_K8S_JWT_PATH: Env.schema.string.optional(),
  VAULT_AUTH_MOUNT: Env.schema.string.optional(),
  VAULT_TRANSIT_MOUNT: Env.schema.string.optional(),
  VAULT_TRANSIT_FINANCIAL_KEY: Env.schema.string.optional(),
  VAULT_TRANSIT_PII_KEY: Env.schema.string.optional(),
  VAULT_NAMESPACE: Env.schema.string.optional(),
  VAULT_ALLOW_INSECURE_HTTP: Env.schema.boolean.optional(),
  APP_URL: Env.schema.string({ format: 'url', tld: false }),

  // Session
  SESSION_DRIVER: Env.schema.enum(['cookie', 'memory', 'database'] as const),

  /*
  |----------------------------------------------------------
  | Variáveis de configuração da conexão com o banco de dados
  |----------------------------------------------------------
  */
  DB_HOST: Env.schema.string({ format: 'host' }),
  DB_PORT: Env.schema.number(),
  DB_USER: Env.schema.string(),
  DB_PASSWORD: Env.schema.string.optional(),
  DB_DATABASE: Env.schema.string(),
  // NOTE: conexões por processo com o PostgreSQL (ADR-0047). Opcionais: 0, 10 e 5000.
  DB_POOL_MIN: Env.schema.number.optional(),
  DB_POOL_MAX: Env.schema.number.optional(),
  DB_POOL_ACQUIRE_TIMEOUT_MS: Env.schema.number.optional(),
  // NOTE: prazo de cada consulta (ADR-0051): pedidos HTTP, workers, migrations e comandos.
  // Opcionais: 10000, 60000 e 900000.
  DB_QUERY_TIMEOUT_MS: Env.schema.number.optional(),
  DB_WORKER_QUERY_TIMEOUT_MS: Env.schema.number.optional(),
  DB_COMMAND_QUERY_TIMEOUT_MS: Env.schema.number.optional(),

  REDIS_HOST: Env.schema.string({ format: 'host' }),
  REDIS_PORT: Env.schema.number(),
  REDIS_PASSWORD: Env.schema.string(),
  // NOTE: banco lógico do Dragonfly (0-15). O .env.test usa outro banco para
  // que workers/cache de desenvolvimento não disputem filas e chaves dos testes.
  REDIS_DB: Env.schema.number.optional(),

  // NOTE: escritor das sessões (ADR-0049), um Dragonfly separado do de filas e cache.
  // REFRESH_WRITER_EPOCH identifica o estado atual dele e só muda quando esse estado se perde.
  // Opcionais aqui porque comandos e workers não abrem sessão; o servidor HTTP não sobe sem eles.
  REFRESH_WRITER_HOST: Env.schema.string.optional({ format: 'host' }),
  REFRESH_WRITER_PORT: Env.schema.number.optional(),
  REFRESH_WRITER_PASSWORD: Env.schema.secret.optional(),
  REFRESH_WRITER_EPOCH: Env.schema.string.optional(),
  // NOTE: chave HMAC que esconde o titular no nome das chaves do escritor
  REFRESH_ROUTING_KEY: Env.schema.secret.optional(),
  // NOTE: chaves da cópia cifrada de uma renovação (ADR-0050): só da API, iguais em toda réplica
  REFRESH_RECOVERY_KEYS_JSON: Env.schema.secret.optional(),
  REFRESH_RECOVERY_ACTIVE_KID: Env.schema.string.optional(),

  /*
  |----------------------------------------------------------
  | Storage de objetos (@adonisjs/drive) — ADR-0008 e ADR-0013
  |----------------------------------------------------------
  */
  DRIVE_DISK: Env.schema.enum(['s3_public', 's3_private', 'r2_public', 'r2_private'] as const),

  S3_ENDPOINT: Env.schema.string({ format: 'url', tld: false }),
  S3_REGION: Env.schema.string(),
  S3_PUBLIC_BUCKET: Env.schema.string(),
  S3_PRIVATE_BUCKET: Env.schema.string(),
  S3_ACCESS_KEY: Env.schema.string(),
  S3_SECRET_KEY: Env.schema.string(),

  // NOTE: opcionais — só são exigidas no boot quando DRIVE_DISK aponta para
  // um disco R2 (ver config/drive.ts).
  R2_ENDPOINT: Env.schema.string.optional({ format: 'url', tld: false }),
  R2_ACCESS_KEY: Env.schema.string.optional(),
  R2_SECRET_KEY: Env.schema.string.optional(),
  R2_PUBLIC_BUCKET: Env.schema.string.optional(),
  R2_PRIVATE_BUCKET: Env.schema.string.optional(),
  R2_PUBLIC_URL: Env.schema.string.optional({ format: 'url', tld: false }),

  ELASTIC_NODE: Env.schema.string(),
  // NOTE: prefixo dos índices de catálogo (ADR-0042), para isolar testes e E2E
  // num mesmo cluster (ex.: `test_`, `e2e_`); vazio em desenvolvimento e produção
  ELASTIC_INDEX_PREFIX: Env.schema.string.optional(),

  // NOTE: chaves de assinatura do access token (ADR-0049): `{"<kid>":"<32 bytes em base64url>"}`.
  // Todas verificam; só a de JWT_ACTIVE_KID assina, para trocar de chave sem derrubar sessões.
  JWT_KEYS_JSON: Env.schema.secret.optional(),
  JWT_ACTIVE_KID: Env.schema.string.optional(),
  JWT_ISSUER: Env.schema.string.optional(),
  JWT_AUDIENCE: Env.schema.string.optional(),

  // NOTE: segredo compartilhado com o BFF (Next.js) para confiar no IP do usuário
  // que ele repassa nos rate limits (ADR-0032). Obrigatório em produção (ADR-0047).
  BFF_SHARED_SECRET: Env.schema.string.optional(),

  // NOTE: nome do serviço no certificado que o site apresenta ao nginx, e o segredo com que o
  // nginx prova que o conferiu (ADR-0052). Obrigatórios em produção; em dev, só o segredo acima.
  SITE_CERTIFICATE_NAME: Env.schema.string.optional(),
  PROXY_SHARED_SECRET: Env.schema.string.optional(),

  // NOTE: chave HMAC própria dos contadores de limite: IPs, e-mails e navegadores
  // nunca aparecem em claro no Dragonfly (ADR-0047). Obrigatória em produção; em
  // dev/test, ausente, vale o APP_KEY.
  AUTH_RATE_LIMIT_KEY: Env.schema.secret.optional(),

  // NOTE: segredo com que o Prometheus lê `GET /metrics` (ADR-0055). Sem ele, a rota não existe.
  METRICS_TOKEN: Env.schema.secret.optional(),

  // NOTE: ajusta limites da tabela em app/constants/rate_limit.ts sem deploy de
  // código (ADR-0047). Ritmo: `nome=porMinuto:reserva`; janela: `nome=limite:segundos`.
  // Separados por vírgula. Opcional.
  RATE_LIMIT_OVERRIDES: (_key: string, value?: string) => parseRateLimitOverrides(value),

  // Inclui nome e mensagem do erro interno no corpo dos 500 (`debug`). Opt-in:
  // ausente ou `false`, nenhum detalhe sai; em produção é sempre ignorado.
  ERROR_DEBUG: Env.schema.boolean.optional(),

  // Senha dos usuários de seed (só development/testing). Ausente, vale `password123`.
  SEED_USER_PASSWORD: Env.schema.string.optional(),

  /*
  |----------------------------------------------------------
  | Variables for configuring the mail package
  |----------------------------------------------------------
  */
  MAIL_MAILER: Env.schema.enum(['resend'] as const),
  MAIL_FROM_NAME: Env.schema.string(),
  MAIL_FROM_ADDRESS: Env.schema.string(),
  RESEND_API_KEY: Env.schema.string(),
  RESEND_BASE_URL: Env.schema.string.optional({ format: 'url', tld: false }),

  // NOTE: base do BFF (Next.js), usada para montar links de email
  // transacional (ex: recuperação de senha) — ver ADR-0023.
  FRONTEND_URL: Env.schema.string({ format: 'url', tld: false }),
})
