/**
 * Prova a instalação da autoridade do ensaio no Windows, com um PowerShell de mentira que guarda os
 * certificados num arquivo. Precisa de openssl. Rode com `node --test infra/stack`.
 */
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { beforeEach, test } from 'node:test'

const HERE = import.meta.dirname
let folder
let thumbprint

/** Faz só o que o script pede: procurar, instalar e remover pela impressão digital. */
const FAKE_POWERSHELL = `#!/bin/sh
command="$*"
printf '%s\\n' "$command" >> "$FAKE_STORE.calls"
case "$command" in
  *Import-Certificate*) [ -z "$FAKE_REFUSES" ] || exit 1; echo "$FAKE_THUMBPRINT" > "$FAKE_STORE" ;;
  *Remove-Item*) [ -z "$FAKE_REFUSES" ] || exit 1; rm -f "$FAKE_STORE" ;;
  *) if [ -f "$FAKE_STORE" ]; then printf 'True\\r\\n'; else printf 'False\\r\\n'; fi ;;
esac
`

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'missionapp-trust-'))
  const authority = join(folder, 'authority')
  execFileSync(join(HERE, '..', 'nginx', 'certificates.sh'), ['authority', authority], {
    env: { ...process.env, ONLY_FOR: 'missionapp.localhost' },
  })
  mkdirSync(join(folder, 'trusted'))
  writeFileSync(join(folder, 'trusted', 'ca.crt'), readFileSync(join(authority, 'ca.pem')))
  thumbprint = fingerprintOf(join(folder, 'trusted', 'ca.crt'))
  mkdirSync(join(folder, 'bin'))
  const fakes = {
    'powershell.exe': FAKE_POWERSHELL,
    'wslpath': `#!/bin/sh\nprintf '%s' '\\\\wsl.localhost\\Ubuntu\\ca.crt'\n`,
  }
  for (const [name, script] of Object.entries(fakes)) {
    writeFileSync(join(folder, 'bin', name), script)
    chmodSync(join(folder, 'bin', name), 0o755)
  }
})

function fingerprintOf(file) {
  const args = ['x509', '-in', file, '-noout', '-fingerprint', '-sha1']
  return execFileSync('openssl', args).toString().split('=')[1].replaceAll(':', '').trim()
}

const store = () => join(folder, 'store')
const calls = () => (existsSync(`${store()}.calls`) ? readFileSync(`${store()}.calls`, 'utf8') : '')

function trust(action, env = {}) {
  const { status, stdout, stderr } = spawnSync('sh', [join(HERE, 'trust.sh'), action], {
    env: {
      PATH: [join(folder, 'bin'), process.env.PATH].join(delimiter),
      STACK_LOCAL_DIR: folder,
      FAKE_STORE: store(),
      FAKE_THUMBPRINT: thumbprint,
      ...env,
    },
  })
  return { status, output: `${stdout}${stderr}` }
}

test('instala a autoridade para a pessoa, e mostra o que o Windows vai perguntar', () => {
  const { status, output } = trust('install')

  assert.equal(status, 0, output)
  assert.match(output, new RegExp(thumbprint))
  assert.match(calls(), /Import-Certificate -FilePath '\\\\wsl\.localhost\\Ubuntu\\ca\.crt'/)
  assert.match(calls(), /Cert:\\CurrentUser\\Root/)
  assert.doesNotMatch(calls(), /LocalMachine/)
})

test('já instalada, não pergunta de novo', () => {
  trust('install')
  const { status, output } = trust('install')

  assert.equal(status, 0)
  assert.match(output, /já está instalada/)
  assert.equal(calls().match(/Import-Certificate/g).length, 1)
})

test('se a pessoa recusa no Windows, termina com erro e diz como continuar', () => {
  const { status, output } = trust('install', { FAKE_REFUSES: '1' })

  assert.equal(status, 1)
  assert.match(output, /não foi instalada/)
})

test('remove só a autoridade deste ensaio', () => {
  trust('install')
  const { status, output } = trust('remove')

  assert.equal(status, 0, output)
  assert.match(calls(), new RegExp(`Remove-Item.*${thumbprint}|${thumbprint}.*Remove-Item`))
  assert.ok(!existsSync(store()))
  assert.match(trust('remove').output, /não está instalada/)
})

test('uma autoridade sem limite de domínio é recusada', () => {
  const open = join(folder, 'open')
  execFileSync(join(HERE, '..', 'nginx', 'certificates.sh'), ['authority', open])
  writeFileSync(join(folder, 'trusted', 'ca.crt'), readFileSync(join(open, 'ca.pem')))

  const { status, output } = trust('install')

  assert.equal(status, 1)
  assert.match(output, /só para missionapp\.localhost/)
  assert.equal(calls(), '')
})

test('sem o ensaio preparado, diz o que rodar', () => {
  const { status, output } = trust('install', { STACK_LOCAL_DIR: join(folder, 'vazio') })
  assert.equal(status, 1)
  assert.match(output, /just stack-up/)
})
