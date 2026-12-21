# Política de menor privilégio para a API MissionApp no OpenBao Transit KMS (ADR-0046).
# Permite APENAS:
# - ler metadados das chaves (healthCheck e detecção de rotação de versão);
# - gerar DEKs (datakey/plaintext) e decifrar DEKs (decrypt) dos domínios financial e pii.
# Bloqueia explicitamente: exportação de chave, rotação não autorizada, exclusão e leitura de segredos fora do transit.

path "transit/keys/missionapp-financial" {
  capabilities = ["read"]
}

path "transit/datakey/plaintext/missionapp-financial" {
  capabilities = ["update"]
}

path "transit/decrypt/missionapp-financial" {
  capabilities = ["update"]
}

path "transit/keys/missionapp-pii" {
  capabilities = ["read"]
}

path "transit/datakey/plaintext/missionapp-pii" {
  capabilities = ["update"]
}

path "transit/decrypt/missionapp-pii" {
  capabilities = ["update"]
}
