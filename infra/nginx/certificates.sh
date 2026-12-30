#!/usr/bin/env bash
# Autoridade privada e certificados do canal entre o site e a API (ADR-0052).
#
#   certificates.sh authority <pasta>                      cria a autoridade
#   certificates.sh issue <pasta> <arquivo> <nome> <uso>   emite um certificado
#
# <nome> é o nome do serviço (ex.: site.internal). <uso>: client para o site, server para a API.
# DAYS muda a validade: 5 anos para a autoridade e 90 dias para os certificados.
# ONLY_FOR limita uma autoridade nova a um domínio: fora dele, nenhum certificado dela vale.
#
# ca.key emite qualquer identidade: guarde-a fora dos servidores.
set -euo pipefail
umask 077

usage() {
  sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 1
}

[ $# -ge 2 ] || usage
command=$1
folder=$2
mkdir -p "$folder"

new_key() {
  openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$1" 2> /dev/null
}

case "$command" in
  authority)
    [ ! -e "$folder/ca.key" ] || { echo "já existe uma autoridade em $folder" >&2; exit 1; }
    new_key "$folder/ca.key"
    # Um domínio permitido não limita certificados para endereços IP: é preciso recusar todos.
    no_address='excluded;IP:0.0.0.0/0.0.0.0,excluded;IP:0:0:0:0:0:0:0:0/0:0:0:0:0:0:0:0'
    openssl req -x509 -new -key "$folder/ca.key" -days "${DAYS:-1825}" -out "$folder/ca.pem" \
      -subj "/CN=MissionApp interno $(date +%Y%m%d)-$(openssl rand -hex 4)" \
      -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' \
      -addext 'keyUsage=critical,keyCertSign,cRLSign' \
      ${ONLY_FOR:+-addext "nameConstraints=critical,permitted;DNS:$ONLY_FOR,$no_address"}
    ;;
  issue)
    [ $# -eq 5 ] || usage
    file=$3
    name=$4
    case "$5" in
      client) usage_oid=clientAuth ;;
      server) usage_oid=serverAuth ;;
      *) usage ;;
    esac
    [[ "$name" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || { echo "nome inválido: $name" >&2; exit 1; }
    request=$(mktemp)
    extensions=$(mktemp)
    trap 'rm -f "$request" "$extensions"' EXIT
    new_key "$folder/$file.key"
    openssl req -new -key "$folder/$file.key" -subj "/CN=$name" -out "$request"
    printf '%s\n' 'basicConstraints=critical,CA:FALSE' 'keyUsage=critical,digitalSignature' \
      "extendedKeyUsage=$usage_oid" "subjectAltName=DNS:$name" > "$extensions"
    openssl x509 -req -in "$request" -CA "$folder/ca.pem" -CAkey "$folder/ca.key" \
      -set_serial "0x$(openssl rand -hex 16)" -days "${DAYS:-90}" \
      -extfile "$extensions" -out "$folder/$file.pem" 2> /dev/null
    ;;
  *) usage ;;
esac
