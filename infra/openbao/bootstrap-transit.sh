#!/bin/sh
# `sh`, e não `bash`: a imagem do OpenBao não tem bash.
set -eu

# Provisiona de forma idempotente o Transit Secrets Engine, as duas chaves
# não-exportáveis (financial e pii), a política de menor privilégio e a role
# AppRole para o MissionAppBackend no OpenBao / Vault.
#
# Pré-requisitos:
#   - OpenBao inicializado e unsealed (`bao operator init` + `bao operator unseal`)
#   - BAO_ADDR (padrão: http://127.0.0.1:8200) e BAO_TOKEN (token admin/setup) exportados

export BAO_ADDR="${BAO_ADDR:-http://127.0.0.1:8200}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

if [ -z "${BAO_TOKEN:-}" ]; then
  echo "Erro: exporte BAO_TOKEN com permissão de configuração antes de executar." >&2
  exit 1
fi

echo "==> Habilitando Transit Secrets Engine..."
bao secrets enable transit 2>/dev/null || echo "    transit já habilitado"

echo "==> Criando chaves AES-256-GCM96 derivadas e não-exportáveis..."
bao write -f transit/keys/missionapp-financial \
  type=aes256-gcm96 \
  derived=true \
  exportable=false \
  allow_plaintext_backup=false

bao write -f transit/keys/missionapp-pii \
  type=aes256-gcm96 \
  derived=true \
  exportable=false \
  allow_plaintext_backup=false

echo "==> Instalando política de menor privilégio missionapp-api..."
bao policy write missionapp-api "${SCRIPT_DIR}/policy-missionapp-api.hcl"

echo "==> Habilitando AppRole e criando role missionapp-api..."
bao auth enable approle 2>/dev/null || echo "    approle já habilitado"

bao write auth/approle/role/missionapp-api \
  token_policies="missionapp-api" \
  token_ttl="1h" \
  token_max_ttl="4h" \
  secret_id_ttl="0" \
  secret_id_num_uses="0"

ROLE_ID="$(bao read -field=role_id auth/approle/role/missionapp-api/role-id)"
SECRET_ID="$(bao write -f -field=secret_id auth/approle/role/missionapp-api/secret-id)"

cat <<EOF

Provisionamento concluído! Configure no .env do MissionAppBackend:

KMS_DRIVER=vault_transit
VAULT_ADDR=${BAO_ADDR}
VAULT_ROLE_ID=${ROLE_ID}
VAULT_SECRET_ID=${SECRET_ID}
VAULT_TRANSIT_MOUNT=transit
VAULT_TRANSIT_FINANCIAL_KEY=missionapp-financial
VAULT_TRANSIT_PII_KEY=missionapp-pii
EOF
