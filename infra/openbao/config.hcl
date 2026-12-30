# Configuração de produção (single VPS ou nó Raft em cluster VKS) do OpenBao
# usado exclusivamente como Transit KMS (ADR-0046).
ui = false
# O OpenBao não trava mais a memória (mlock), e nem inicia com essa opção. Desligue o swap do servidor,
# ou use um cifrado, para as chaves nunca irem para o disco.

storage "raft" {
  path    = "/openbao/file"
  node_id = "openbao-node-1"
}

listener "tcp" {
  address     = "0.0.0.0:8200"
  # Em VPS única isolada na rede privada Docker (`app-network`), HTTP interno é aceito
  # com VAULT_ALLOW_INSECURE_HTTP=true. Ao escalar para múltiplos hosts / VKS, monte
  # certificados TLS (cert-manager / Let's Encrypt interno) e defina tls_disable = 0.
  tls_disable = 1
  # tls_cert_file = "/openbao/tls/tls.crt"
  # tls_key_file  = "/openbao/tls/tls.key"
}

api_addr     = "http://openbao:8200"
cluster_addr = "https://openbao:8201"
