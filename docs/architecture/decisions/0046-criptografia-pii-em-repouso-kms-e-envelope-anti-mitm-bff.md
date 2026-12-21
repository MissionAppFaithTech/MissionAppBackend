# [ADR-0046]: Criptografia de PII Confidencial com KMS, Blind Indexes e Envelope Ponta-a-Ponta Anti-MITM/BFF

## Dados

- **Status:** 🟢 Aceito (Endurecido para Produção VPS/VKS)
- **Data:** 2026-12-20 (Atualizado em 2026-12-21)
- **Proponentes:** Equipe MissionApp

---

## Contexto e Problema

Além dos dados bancários de doação (ADR-0043, cuja prioridade de segurança é **integridade**), o MissionApp armazena dados pessoais realmente confidenciais — especialmente sensíveis para missionários atuando em países com perseguição religiosa:

- `users.email`, `users.pending_email`, `users.phone_number` e `users.birth_date` (contato privado e dados civis da conta);
- `missionaries.identity_document` (CPF ou passaporte, nunca público);
- `missionary_work_addresses.zip` e `district` (localização exata de atuação, nunca pública);
- `missionary_donation_settings` (chave PIX e dados bancários do titular, nunca trafegados em claro pelo BFF);
- payloads de filas assíncronas (`emailQueue` contendo e-mails e links de redefinição de senha com token) e índices secundários de busca (Elasticsearch).

Três riscos precisavam ser mitigados em nível de produção (iniciando em VPS única e escalando sem retrabalho para clusters multi-réplica / VKS):

1. **Exposição em repouso (PostgreSQL, DragonflyDB e Elasticsearch):** colunas PII, filas de e-mail e documentos de busca não podem expor texto plano em dumps ou comprometimento de serviços auxiliares.
2. **Isolamento de KEKs (KMS real):** manter KEKs apenas em variáveis de ambiente do container da API acopla a confidencialidade das chaves ao comprometimento da aplicação.
3. **Leitura/downgrade no BFF ou ataque MITM/replay em trânsito:** assumindo que o servidor Next.js BFF (ou proxies/logs intermediários) não é confiável para texto plano de PII, escrita e leitura exigem cifragem ponta-a-ponta com pinning anti-MITM, proteção contra replay distribuído e defesa contra downgrade de cabeçalhos.

## Decisão

1. **KMS Envelope Encryption em repouso com OpenBao/Vault Transit + AWS KMS + DEK Caching (`app/services/shared/crypto/kms/`):**
   - Seam `KeyManagementProvider` com três adapters reais:
     - `VaultTransitKmsAdapter` (`KMS_DRIVER=vault_transit` — **recomendado para VPS e VKS**): integra-se ao OpenBao / HashiCorp Vault Transit (`/datakey/plaintext`, `/decrypt`, `/keys`), com suporte a Token, AppRole (renovação automática e re-auth em 403) e Kubernetes ServiceAccount JWT, isolamento de chaves não-exportáveis por domínio (`missionapp-financial` vs `missionapp-pii`), detecção automática de `derived` + `latest_version`, HTTPS obrigatório em produção e retry exponencial em 429/5xx.
     - `AwsKmsAdapter` (`KMS_DRIVER=aws_kms`): SigV4 com suporte a STS `x-amz-security-token` (IRSA/IAM Roles), resolução de `alias/...` para ARN canônico via `DescribeKey`, validação estrita de `KeyId` no `Decrypt` (bloqueia cross-key swap) e retry exponencial.
     - `LocalEnvKmsAdapter` (`KMS_DRIVER=local`): KEKs derivadas por HKDF-SHA256 de variáveis de ambiente para dev/test e migração inicial.
   - `CachingKeyManagementProvider` implementa Data Key Caching limitado (padrão AWS Encryption SDK: TTL 60 s e teto de 100 cifragens por DEK, com IV CSPRNG único de 96 bits e AAD por campo, invalidação imediata em rotação e zeragem `Buffer.fill(0)` na evicção/shutdown).
   - `KmsEnvelopeCipher` impõe IV estrito de 12 bytes, tag GCM estrita de 16 bytes (`authTagLength: 16`), DEK de 32 bytes e conferência entre `kid` do token e `keyId` autenticado pelo KMS (bloqueia spoofing de `kid`).
   - Mixin Lucid `withEncryptedPii` nunca pula cifragem com base em prefixo da string (bloqueia ataque de prefix-spoofing DoS) e sobrescreve `save()` com `try/finally` para restaurar texto plano em memória caso o banco rejeite a gravação.
   - `CryptoProvider` valida fail-closed no boot entropia/diversidade das chaves, isolamento entre domínios, configuração do driver KMS ativo, parsing imediato das chaves RSA `>= 2048` bits, `kms.healthCheck()` e auto-teste completo do `KmsEnvelopeCipher` (incluindo rejeição de AAD adulterada).
   - Rotação sem downtime segura contra concorrência via `node ace security:reencrypt [--domain=all|financial|pii] [--rehash-blind-indexes] [--dry-run]`, usando `SELECT ... FOR UPDATE` por linha para impedir lost updates durante edições simultâneas.

2. **Índices Cegos Rotacionáveis (`BlindIndex`):**
   - `users.email_hash` (`UNIQUE`) e `missionaries.identity_document_hash` usam `PII_BLIND_INDEX_KEY` dedicada + suporte a `PII_BLIND_INDEX_PREVIOUS_KEYS` (`WHERE email_hash IN (...)`) para rotação sem downtime.

3. **Envelope Ponta-a-Ponta Anti-MITM, Anti-Replay Distribuído e Anti-Downgrade (`SecurityEnvelopeService` + `ConfidentialResponseSealer`):**
   - **Escrita (Browser → BFF opaco → Backend):** `GET /api/v1/security/envelope-key` (protegido por rate limit `envelopeKeyRateLimit`) publica `{ kid, alg, enc, jwk, spkiSha256 }`. O browser valida o módulo RSA (2048–4096 bits) e o pin SPKI (em modo **fail-closed em produção** via `NEXT_PUBLIC_SECURITY_ENVELOPE_KEY_PINS`), e sela o payload em JWE compacto com `typ: missionapp-pii+jwe`, `jti` criptográfico único, `iat` e `exp`.
   - **Anti-Replay `jti` distribuído:** `SecurityEnvelopeService.unseal()` exige header `alg`/`enc`/`typ` estritos, payload objeto simples (rejeita arrays), janela temporal válida e consome `jti` atomicamente no DragonflyDB (`SET NX EX`), rejeitando replays com `422` e falhando fechado com `503 E_ENVELOPE_REPLAY_STORE_UNAVAILABLE` em produção caso o Dragonfly esteja fora do ar.
   - **Proteção Anti-Downgrade BFF:** tanto `UnsealPiiEnvelopeMiddleware` quanto `ConfidentialResponseSealer` tratam como tráfego web-BFF qualquer requisição com `x-client-type: web` **ou** autenticada por `BFF_SHARED_SECRET` (`x-missionapp-bff-secret`), impedindo que um BFF comprometido omita `x-client-type: web` para obter PII em texto claro.
   - **Leitura efêmera (Backend → BFF → Browser):** `sealForClient()` valida chave efêmera RSA (2048–4096 bits, expoente ímpar >= 65537 — bloqueia DoS de CPU e expoentes fracos). O browser valida rigorosamente header (`alg`, `enc`, `typ`), tamanhos de IV (12B), tag (16B) e CEK (32B), `iat`/`exp`, `purpose` e estrutura de `data` em `unsealPiiEnvelope()`.

4. **Proteção de Serviços Auxiliares (Elasticsearch e BullMQ/DragonflyDB):**
   - `email` privado foi **completamente removido** do índice de busca de missionários no Elasticsearch e da `searchIndexingQueue` (apenas `id` e `fullName` públicos são indexados).
   - Todos os jobs da `emailQueue` (incluindo e-mails privados e links de redefinição de senha com token) são cifrados antes de entrar no DragonflyDB via `QueuePayloadCipher` (`KmsEnvelopeCipher` com AAD `queue:email:<jobName>:payload`), decifrados apenas no worker (`commands/queue_workers.ts`, que rejeita jobs sem cifragem na fila de e-mail) e removidos imediatamente ao concluir ou falhar (`removeOnComplete: true`, `removeOnFail: true`).

5. **Observabilidade Operacional:**
   - Probes `/health/live` e `/health/ready` (verificando PostgreSQL, DragonflyDB e KMS) prontos para Docker healthchecks em VPS e liveness/readiness em Kubernetes/VKS.

## Consequências (Trade-offs)

- **Positivas:** KEKs ficam isoladas em OpenBao Transit / AWS KMS fora do container da API; dumps de PostgreSQL, DragonflyDB e Elasticsearch não expõem PII confidencial nem tokens de reset; replays e downgrades de BFF são bloqueados fail-closed; rotação de todas as chaves (KMS, Blind Index, RSA) ocorre sem downtime; arquitetura é stateless e escala de 1 VPS para múltiplas réplicas VKS sem reescrita.
- **Limites honestos:** o pinning de chave e o JWE protegem contra MITM de rede, proxies e BFF honest-but-curious/vazamento de logs ou memória. Um BFF _ativamente malicioso_ capaz de alterar o bundle JS servido ao browser continuaria fora do modelo de confiança de qualquer SPA web sem app nativo/domínio isolado. Em produção, a indisponibilidade do DragonflyDB ou do OpenBao bloqueia intencionalmente fluxos de PII (fail-closed) para não degradar segurança silenciosamente.

## Referências

- [Runbook de KMS e Operação VPS/VKS](../../operations/kms-and-vps-vks-runbook.md)
- [ADR-0043](./0043-criptografia-dos-dados-bancarios-com-chave-dedicada.md): criptografia dos dados bancários e integridade da área de doações
- [ADR-0036](./0036-perfil-publico-anonimo-e-orcamento-de-rate-limit-do-servidor-do-bff.md): separação entre campos públicos e privados do perfil missionário
- [ADR-0045](./0045-rate-limit-por-usuario-autenticado-e-leitura-publica-com-cache.md): rate limits e cache HTTP de leituras públicas
