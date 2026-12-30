import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

type Certificate = {
  /** Nome no campo antigo (CN), que não vale como identidade. */
  subject: string
  /** Nomes de serviço (SAN), os que valem. */
  names: string[]
  days?: number
}

const openssl = (...args: string[]) => execFileSync('openssl', args, { stdio: 'pipe' })

/**
 * Autoridade privada descartável, com chaves novas a cada uso.
 *
 * @returns A pasta dos arquivos e `issue`, que emite um certificado PEM de cliente.
 */
export function testAuthority() {
  const folder = mkdtempSync(join(tmpdir(), 'missionapp-ca-'))
  const file = (name: string) => join(folder, name)
  const newKey = (name: string) =>
    openssl('ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', file(name))
  newKey('ca.key')
  openssl(
    ...['req', '-x509', '-new', '-key', file('ca.key'), '-days', '2'],
    ...['-subj', '/CN=Autoridade de teste', '-out', file('ca.pem')]
  )

  let issued = 0
  const issue = ({ subject, names, days = 1 }: Certificate): string => {
    const name = `service-${++issued}`
    newKey(`${name}.key`)
    writeFileSync(
      file(`${name}.ext`),
      `subjectAltName=${names.map((dns) => `DNS:${dns}`).join(',')}\nextendedKeyUsage=clientAuth\n`
    )
    openssl(
      ...['req', '-new', '-key', file(`${name}.key`)],
      ...['-subj', `/CN=${subject}`, '-out', file(`${name}.csr`)]
    )
    openssl(
      ...['x509', '-req', '-in', file(`${name}.csr`), '-days', String(days)],
      ...['-CA', file('ca.pem'), '-CAkey', file('ca.key'), '-CAcreateserial'],
      ...['-extfile', file(`${name}.ext`), '-out', file(`${name}.pem`)]
    )
    return readFileSync(file(`${name}.pem`), 'utf8')
  }
  return { folder, issue }
}
