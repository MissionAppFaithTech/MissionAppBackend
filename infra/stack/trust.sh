#!/bin/sh
# Instala ou remove, no Windows, a autoridade que assina os certificados do ensaio (ADR-0054).
# Vale para o Chrome e o Edge, só na conta de quem roda. O Windows pede uma confirmação.
#
#   trust.sh install
#   trust.sh remove
set -eu

HOST=missionapp.localhost
LOCAL=${STACK_LOCAL_DIR:-$(cd "$(dirname "$0")" && pwd)/.local}
FILE=$LOCAL/trusted/ca.crt
STORE='Cert:\CurrentUser\Root'

fail() {
  echo "$1" >&2
  exit 1
}

[ -f "$FILE" ] || fail 'O ensaio ainda não foi preparado: rode `just stack-up` antes.'

# Quem confia numa autoridade confia em tudo o que ela assina: esta precisa valer só para o ensaio.
limits=$(openssl x509 -in "$FILE" -noout -ext nameConstraints 2> /dev/null | tr -d ' \n')
case "$limits" in
  *"critical"*"Permitted:DNS:${HOST}Excluded:IP:0.0.0.0/0.0.0.0IP:0:0:0:0:0:0:0:0/0:0:0:0:0:0:0:0") ;;
  *) fail "Esta autoridade não vale só para $HOST. Não a instale: apague infra/stack/.local e prepare de novo." ;;
esac

thumbprint=$(openssl x509 -in "$FILE" -noout -fingerprint -sha1 | sed 's/.*=//; s/://g')

if command -v powershell.exe > /dev/null 2>&1; then
  POWERSHELL=powershell.exe
else
  POWERSHELL=/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe
  [ -x "$POWERSHELL" ] || fail "Só funciona no WSL. Em outros sistemas, instale $FILE pelo navegador."
fi

windows() { "$POWERSHELL" -NoProfile -Command "$1" | tr -d '\r'; }
installed() { [ "$(windows "Test-Path '$STORE\\$thumbprint'")" = True ]; }

case "${1:-}" in
  install)
    if installed; then
      echo 'A autoridade do ensaio já está instalada.'
      exit 0
    fi
    echo "O Windows vai perguntar se você confia nela. Impressão digital: $thumbprint"
    windows "Import-Certificate -FilePath '$(wslpath -w "$FILE")' -CertStoreLocation $STORE | Out-Null" || true
    installed || fail 'A autoridade não foi instalada. Rode de novo e aceite a pergunta do Windows.'
    echo "Instalada. Feche e abra o navegador: https://$HOST:8443"
    ;;
  remove)
    if ! installed; then
      echo 'A autoridade do ensaio não está instalada.'
      exit 0
    fi
    windows "Remove-Item '$STORE\\$thumbprint'" || true
    ! installed || fail 'A autoridade não foi removida. Rode de novo e aceite a pergunta do Windows.'
    echo 'Removida.'
    ;;
  *) fail 'Uso: trust.sh install | remove' ;;
esac
