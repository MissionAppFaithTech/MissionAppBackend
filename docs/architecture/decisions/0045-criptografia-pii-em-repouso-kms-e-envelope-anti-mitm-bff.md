# [ADR-0045]: Criptografia de PII Confidencial com KMS, Blind Indexes e Envelope Ponta-a-Ponta Anti-MITM/BFF

## Dados

- **Status:** 🟢 Aceito
- **Data:** 2026-12-20
- **Proponentes:** Equipe MissionApp

---

## Contexto e Problema

Além dos dados bancários de doação (ADR-0043, cuja prioridade de segurança é **integridade**), o MissionApp armazena dados pessoais realmente confidenciais — especialmente sensíveis para missionários atuando em países com perseguição religiosa:

- `users.email`, `users.pending_email` e `users.phone_number` (contato privado da conta);
- `missionaries.identity_document` (CPF ou passaporte, nunca público);
- `missionary_work_addresses.zip` e `district` (localização exata de atuação, nunca pública).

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

3. **Envelope Ponta-a-Ponta Anti-MITM e Anti-Leitura no BFF (`SecurityEnvelopeService` — JWE `RSA-OAEP-256` + `A256GCM`):**
   - **Escrita (Browser → BFF opaco → Backend):** `GET /api/v1/security/envelope-key` publica `{ kid, alg, enc, jwk, spkiSha256 }`. O browser valida o fingerprint `spkiSha256` contra pins configurados (`NEXT_PUBLIC_SECURITY_ENVELOPE_KEY_PINS`, bloqueando substituição de chave por MITM/BFF) e sela os campos confidenciais em JWE compacto com `purpose`, `iat` e `exp` (anti-replay). O BFF repassa apenas `encryptedEnvelope` opaco; `UnsealPiiEnvelopeMiddleware` abre o envelope antes da validação do VineJS.
   - **Leitura (Backend → BFF opaco → Browser):** o browser gera um par RSA-OAEP-256 efêmero em memória (`extractable: false`) e envia a chave pública no header `x-client-encryption-key` (`Cache-Control: no-store, private`). `GET /api/v1/account/profile` redige os campos confidenciais do JSON e devolve `encryptedPii` selado exclusivamente para a chave efêmera do browser.

## Consequências (Trade-offs)

- **Positivas:** dumps do PostgreSQL não expõem e-mails, telefones privados, documentos ou localização exata; o BFF nunca precisa ver texto plano de PII confidencial nos fluxos selados; rotação de chaves e migração para AWS KMS ocorrem sem downtime.
- **Limites honestos:** o pinning de chave e o JWE protegem contra MITM de rede, proxies e BFF honest-but-curious/vazamento de logs ou memória. Um BFF _ativamente malicioso_ capaz de alterar o bundle JS servido ao browser continuaria fora do modelo de confiança de qualquer SPA web sem app nativo/domínio isolado.

## Referências

- [ADR-0043](./0043-criptografia-dos-dados-bancarios-com-chave-dedicada.md): criptografia dos dados bancários e integridade da área de doações
- [ADR-0036](./0036-perfil-publico-anonimo-e-orcamento-de-rate-limit-do-servidor-do-bff.md): separação entre campos públicos e privados do perfil missionário
