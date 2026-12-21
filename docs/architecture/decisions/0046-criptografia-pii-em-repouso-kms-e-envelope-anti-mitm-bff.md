# [ADR-0046]: Criptografia de PII Confidencial com KMS, Blind Indexes e Envelope Ponta-a-Ponta Anti-MITM/BFF

## Dados

- **Status:** 🟢 Aceito
- **Data:** 2026-12-20
- **Proponentes:** Equipe MissionApp

---

## Contexto e Problema

Além dos dados bancários de doação (ADR-0043, cuja prioridade de segurança é **integridade**), o MissionApp armazena dados pessoais realmente confidenciais — especialmente sensíveis para missionários atuando em países com perseguição religiosa:

- `users.email`, `users.pending_email`, `users.phone_number` e `users.birth_date` (contato privado e dados civis da conta);
- `missionaries.identity_document` (CPF ou passaporte, nunca público);
- `missionary_work_addresses.zip` e `district` (localização exata de atuação, nunca pública);
- `missionary_donation_settings` (chave PIX e dados bancários do titular, nunca trafegados em claro pelo BFF).

Dois riscos precisavam ser mitigados:

1. **Exposição em repouso (dump/backup do PostgreSQL):** essas colunas estavam em texto plano, algumas com constraints `UNIQUE` e buscas exatas (`email`, `identity_document`).
2. **Leitura no BFF ou ataque MITM em trânsito:** assumindo que o servidor Next.js BFF (ou sua infraestrutura de hosting/proxies/logs) não deve ter acesso em texto plano a PII confidencial, enviar e receber esses campos em JSON aberto pelo BFF criava superfície de vazamento.

## Decisão

1. **KMS Envelope Encryption em repouso + Rotação de Chaves (`app/services/shared/crypto/kms/`):**
   - Seam `KeyManagementProvider` com dois adapters reais: `LocalEnvKmsAdapter` (`KMS_DRIVER=local`) e `AwsKmsAdapter` (`KMS_DRIVER=aws_kms`, protocolo AWS KMS SigV4 com `EncryptionContext` e cache TTL limitado de DEKs).
   - `KmsEnvelopeCipher` cifra cada coluna com DEK de 256 bits + AES-256-GCM + AAD `<entidade>:<id>:<campo>` (`kms:v1:<kid>:...`), aplicado de forma transparente pelo mixin Lucid `withEncryptedPii` em `User`, `Missionary` e `MissionaryWorkAddress`.
   - `CryptoProvider` executa validação fail-closed no boot (entropia ≥ 32 chars, isolamento estrito entre `APP_KEY`, `FINANCIAL_DATA_ENCRYPTION_KEY`, `PII_ENCRYPTION_KEY` e `PII_BLIND_INDEX_KEY`, auto-teste e `kms.healthCheck()`).
   - Rotação sem downtime automatizada via `node ace security:reencrypt [--domain=all|financial|pii] [--dry-run]`.

2. **Índices Cegos (Blind Indexes HMAC-SHA256 — `BlindIndex`):**
   - `users.email_hash` (`UNIQUE`) e `missionaries.identity_document_hash` (`UNIQUE` parcial com `identity_type`) usam `PII_BLIND_INDEX_KEY` dedicada e separada de `PII_ENCRYPTION_KEY` (rotacionar a chave de criptografia não invalida buscas de login ou unicidade).

3. **Envelope Ponta-a-Ponta Anti-MITM e Zero-Trust BFF Total (`SecurityEnvelopeService` + `ConfidentialResponseSealer` — JWE `RSA-OAEP-256` + `A256GCM`):**
   - **Escrita (Browser → BFF opaco → Backend, fail-closed para `x-client-type: web`):** `GET /api/v1/security/envelope-key` publica `{ kid, alg, enc, jwk, spkiSha256 }`. O browser valida o fingerprint `spkiSha256` contra pins configurados (`NEXT_PUBLIC_SECURITY_ENVELOPE_KEY_PINS`, bloqueando substituição de chave por MITM/BFF) e sela todos os campos confidenciais em JWE compacto com `purpose`, `iat` e `exp` (anti-replay). O BFF repassa apenas `encryptedEnvelope` opaco (rejeitando campos sensíveis em claro via `z.strictObject`). `UnsealPiiEnvelopeMiddleware` faz deep-merge seguro contra prototype pollution antes do VineJS e rejeita com `422 E_INVALID_ENCRYPTED_ENVELOPE` qualquer campo confidencial fora do envelope vindo de `x-client-type: web` em todas as 12 rotas sensíveis (`POST /accounts`, `POST /accounts/missionaries`, `POST /auth/login`, `POST /auth/forgot-password`, `PATCH /auth/reset-password`, `PATCH /account/email`, `PATCH /account/password`, `DELETE /account`, `PATCH /missionaries/about`, `PATCH /missionaries/identity`, `PATCH /missionaries/work-address`, `PATCH /missionaries/donation-settings`). Clientes diretos (mobile/CLI via TLS sem `x-client-type: web`) continuam compatíveis.
   - **Leitura e Respostas (Backend → BFF opaco → Browser):** `ConfidentialResponseSealer` redige campos confidenciais (`user.{email,phoneNumber,birthDate}`, `missionary.identityDocument`, `workAddress.{zip,district}`, `donationSettings.{pix.key,bankTransfer.{agency,accountNumber,holderName,holderDocument}}`) em **todas** as respostas para `x-client-type: web` (incluindo SSR, signup, login e mutações). Para exibir PII/segredos financeiros ao próprio dono, o browser gera um par RSA-OAEP-256 efêmero em memória (`extractable: false`) e envia a chave pública em `x-client-encryption-key` (`Cache-Control: no-store, private`); o backend sela apenas para essa chave efêmera (`encryptedPii`).
   - **Armazenamento e Logs:** o frontend remove `email`, `phone`, `document`, `birthDate`, `password` e `confirmPassword` de `sessionStorage` (`partialize` nos stores de cadastro), e o Pino redige paths sensíveis em múltiplos níveis de aninhamento (`config/logger.ts`).
   - **Integridade da leitura pública de doações (`GET /api/v1/public/missionaries/:username/donation`):** compartilha o orçamento de rate limit de 1500/min do perfil público ([ADR-0045](./0045-rate-limit-por-usuario-autenticado-e-leitura-publica-com-cache.md)), mas mantém explicitamente `Cache-Control: no-store, private` (respeitado por `handlePublicRead`) para que alterações ou revogações de chave Pix/dados bancários tenham efeito imediato sem janela de cache em CDN/navegador.

## Consequências (Trade-offs)

- **Positivas:** dumps do PostgreSQL não expõem e-mails, telefones privados, documentos ou localização exata; o BFF nunca precisa ver texto plano de PII confidencial nos fluxos selados; rotação de chaves e migração para AWS KMS ocorrem sem downtime.
- **Limites honestos:** o pinning de chave e o JWE protegem contra MITM de rede, proxies e BFF honest-but-curious/vazamento de logs ou memória. Um BFF _ativamente malicioso_ capaz de alterar o bundle JS servido ao browser continuaria fora do modelo de confiança de qualquer SPA web sem app nativo/domínio isolado.

## Referências

- [ADR-0043](./0043-criptografia-dos-dados-bancarios-com-chave-dedicada.md): criptografia dos dados bancários e integridade da área de doações
- [ADR-0036](./0036-perfil-publico-anonimo-e-orcamento-de-rate-limit-do-servidor-do-bff.md): separação entre campos públicos e privados do perfil missionário
