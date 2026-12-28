# Runbook de Produção: KMS (OpenBao Transit / AWS KMS), Zero-Trust BFF e Escala VPS → VKS

Este guia documenta a operação em produção da arquitetura criptográfica definida na [ADR-0046](../architecture/decisions/0046-criptografia-pii-em-repouso-kms-e-envelope-anti-mitm-bff.md), cobrindo desde o **início enxuto em uma única VPS com Docker Compose** até o **crescimento horizontal em Kubernetes / VKS multi-réplica**.

---

## 1. Arquitetura Criptográfica Stateless (Pronta para 1 VPS ou N Réplicas)

Todos os componentes criptográficos são **100% stateless** entre réplicas da API:

- **KMS Envelope Encryption (`KmsEnvelopeCipher` + `CachingKeyManagementProvider`):**
  - `KMS_DRIVER=vault_transit` (recomendado em VPS/VKS): OpenBao / HashiCorp Vault Transit mantém as KEKs fora da RAM/env da API (`exportable=false`). Cada réplica faz cache local limitado de DEKs (máx. 100 usos / 60 s por DEK; cada campo recebe IV CSPRNG de 96 bits e AAD única `entity:entityId:field`) com zeragem explícita (`Buffer.fill(0)`).
  - `KMS_DRIVER=aws_kms`: AWS KMS via SigV4 (suporta `alias/...`, STS `AWS_KMS_SESSION_TOKEN` / IRSA, verificação estrita de `KeyId` no `Decrypt` e retry exponencial).
  - `KMS_DRIVER=local`: fallback para dev/test ou migração inicial.
- **Uso único dos formulários cifrados (`jti` no PostgreSQL, [ADR-0048](../architecture/decisions/0048-contas-aprovacao-credenciais-e-avisos-duraveis.md)):**
  - Todo envelope de escrita do browser carrega um `jti` de uso único. O backend grava o hash dele em `security_envelope_uses`, cuja chave primária bloqueia o reuso entre réplicas. Sem conseguir gravar, responde **HTTP 503** (`E_ENVELOPE_REPLAY_STORE_UNAVAILABLE`). O worker `node ace queue:refresh-tokens-cleanup` remove os vencidos.
- **Probes de Saúde:**
  - `GET /health/live` → liveness probe (`200 { status: "ok" }`).
  - `GET /health/ready` → readiness probe verificando PostgreSQL, DragonflyDB e KMS (cache de 15 s no check de KMS para não sobrecarregar OpenBao/AWS KMS).

---

## 2. Subida Inicial em Single VPS (Docker Compose + OpenBao Transit)

### 2.1 Subir OpenBao junto à stack

```bash
docker compose -f docker-compose.yaml -f docker-compose.kms.yaml up -d
```

### 2.2 Inicializar e desselar o OpenBao (uma única vez)

```bash
docker exec -it missionapp-openbao bao operator init -key-shares=3 -key-threshold=2
# Guarde as 3 Unseal Keys e o Root Token em cofres separados (ex.: gerenciador de senhas offline).
docker exec -it missionapp-openbao bao operator unseal   # repetir 2x com chaves distintas
```

### 2.3 Provisionar chaves Transit e AppRole de menor privilégio

```bash
export BAO_ADDR=http://127.0.0.1:8200
export BAO_TOKEN="<root-token-temporario>"
bash infra/openbao/bootstrap-transit.sh
# Após o setup, revogue o root token ou remova-o do shell (`unset BAO_TOKEN`).
```

> **Dica operacional na VPS:** após reiniciar a VPS, o OpenBao sobe selado (`sealed=true`) e `/health/ready` retorna `503` até que o operador execute `bao operator unseal` (ou configure Auto-Unseal via KMS/Transit externo). Nunca deixe o Root Token ou Unseal Keys no disco da VPS.

---

## 3. Geração e Pinning da Chave RSA Ponta-a-Ponta (Zero-Trust BFF)

Em produção, o Backend exige `SECURITY_ENVELOPE_PRIVATE_KEY` (RSA >= 2048 bits) e o Frontend opera **fail-closed**, exigindo `NEXT_PUBLIC_SECURITY_ENVELOPE_KEY_PINS`.

```bash
# 1. Gere uma chave privada RSA-3072 PKCS#8 e codifique em base64 (para o Backend):
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out envelope_private.pem
SECURITY_ENVELOPE_PRIVATE_KEY=$(base64 -w0 envelope_private.pem)

# 2. Calcule o fingerprint SHA-256 do SPKI (para NEXT_PUBLIC_SECURITY_ENVELOPE_KEY_PINS no Frontend):
NEXT_PUBLIC_SECURITY_ENVELOPE_KEY_PINS=$(
  openssl pkey -in envelope_private.pem -pubout -outform DER \
  | openssl dgst -sha256 -hex | awk '{print $NF}'
)

# 3. Remova o arquivo temporário do disco com segurança:
shred -u envelope_private.pem
```

Configure também `BFF_SHARED_SECRET` com o **mesmo segredo aleatório de 64 hex** em Backend e Frontend — além de autenticar o IP do usuário para rate limits (ADR-0032), impede downgrade de respostas Zero-Trust mesmo que o header `x-client-type: web` seja omitido.

---

## 4. Rotação de Chaves Sem Downtime

### 4.1 Rotacionar chaves KEK no OpenBao Transit

```bash
bao write -f transit/keys/missionapp-financial/rotate
bao write -f transit/keys/missionapp-pii/rotate

# Em cada réplica/job de manutenção (ou após o próximo healthCheck detectar v2):
node ace security:reencrypt --dry-run
node ace security:reencrypt --batch-size=200

# Opcional: depois que `total=0`, eleve `min_decryption_version` no OpenBao:
bao write transit/keys/missionapp-pii/config min_decryption_version=2
```

### 4.2 Rotacionar `PII_BLIND_INDEX_KEY` (HMAC de buscas)

1. Mova o valor antigo para `PII_BLIND_INDEX_PREVIOUS_KEYS` e defina a nova chave em `PII_BLIND_INDEX_KEY`.
2. Faça deploy das réplicas (`User.findByEmail` e login passam a consultar ambos os hashes via `WHERE email_hash IN (...)`).
3. Execute `node ace security:reencrypt --rehash-blind-indexes`.
4. Remova `PII_BLIND_INDEX_PREVIOUS_KEYS` no deploy seguinte.

### 4.3 Rotacionar `SECURITY_ENVELOPE_PRIVATE_KEY` (RSA BFF)

1. Gere o novo par RSA e calcule o novo `spkiSha256`.
2. Publique o **Frontend** com `NEXT_PUBLIC_SECURITY_ENVELOPE_KEY_PINS="<pin_antigo>,<pin_novo>"`.
3. No **Backend**, mova a chave antiga para `SECURITY_ENVELOPE_PREVIOUS_PRIVATE_KEYS` e ative a nova em `SECURITY_ENVELOPE_PRIVATE_KEY`.
4. Após 10 min (TTL máximo de envelopes em voo), remova a chave antiga e o pin antigo.

---

## 5. Escalando de Single VPS para Multi-Réplica / Kubernetes (VKS)

Quando migrar para múltiplas réplicas em VKS / Kubernetes:

1. **OpenBao TLS + Kubernetes Auth:**
   - Habilite TLS no listener do OpenBao (`tls_disable = 0`, remova `VAULT_ALLOW_INSECURE_HTTP`).
   - Habilite `bao auth enable kubernetes`, associe o `ServiceAccount` dos pods da API à política `missionapp-api`, e troque `VAULT_ROLE_ID`/`VAULT_SECRET_ID` por `VAULT_K8S_ROLE=missionapp-api` (o `VaultTransitKmsAdapter` lê automaticamente `/var/run/secrets/kubernetes.io/serviceaccount/token`).
2. **Probes no Deployment K8s:**
   - `livenessProbe.httpGet.path: /health/live`
   - `readinessProbe.httpGet.path: /health/ready`
3. **Segredos compartilhados entre réplicas:**
   - Todas as réplicas da API compartilham o mesmo `SECURITY_ENVELOPE_PRIVATE_KEY`, `PII_BLIND_INDEX_KEY`, `BFF_SHARED_SECRET`, PostgreSQL (uso único dos formulários), DragonflyDB (filas BullMQ cifradas) e OpenBao Transit.
4. **Workers BullMQ (`node ace queue:workers` e `node ace queue:security-notifications`, ver [avisos de segurança](./security-notifications.md)):**
   - Podem escalar independentemente da API; cada worker decifra payloads de `emailQueue` via KMS antes de chamar o provedor SMTP e remove os jobs imediatamente após conclusão/falha.
