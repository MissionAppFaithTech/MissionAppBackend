#!/bin/sh
# Inicia, abre e configura o OpenBao do ensaio. Só aqui a chave que o abre fica guardada ao lado
# dele: num servidor de verdade, siga docs/operations/kms-and-vps-vks-runbook.md.
set -eu
umask 077
export BAO_ADDR=http://openbao:8200
KEYS=/keys/init.txt

# 0 = aberto, 1 = sem resposta, 2 = fechado
until bao status > /dev/null 2>&1 || [ $? -eq 2 ]; do sleep 1; done

if ! bao operator init -status > /dev/null 2>&1; then
  bao operator init -key-shares=1 -key-threshold=1 > "$KEYS"
fi
bao operator unseal "$(sed -n 's/^Unseal Key 1: //p' "$KEYS")" > /dev/null
BAO_TOKEN=$(sed -n 's/^Initial Root Token: //p' "$KEYS")
export BAO_TOKEN
until bao token lookup > /dev/null 2>&1; do sleep 1; done

sh /setup/bootstrap-transit.sh > /dev/null
# A identidade da API já está na configuração dela.
role=auth/approle/role/missionapp-api
bao write "$role/role-id" "role_id=$VAULT_ROLE_ID" > /dev/null
bao write "$role/custom-secret-id" "secret_id=$VAULT_SECRET_ID" > /dev/null 2>&1 \
  || bao write "$role/secret-id/lookup" "secret_id=$VAULT_SECRET_ID" > /dev/null
echo 'OpenBao pronto'
