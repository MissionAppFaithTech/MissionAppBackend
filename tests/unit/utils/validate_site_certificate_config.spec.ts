import { validateSiteCertificateConfiguration } from '#utils/site_certificate'
import { test } from '@japa/runner'
import { randomBytes } from 'node:crypto'

const secret = () => randomBytes(32).toString('hex')
const production = () => ({
  nodeEnv: 'production' as const,
  certificateName: 'site.internal',
  proxySecret: secret(),
  bffSharedSecret: secret(),
})

test.group('validateSiteCertificateConfiguration', () => {
  test('aceita produção com o nome e um segredo próprio do proxy', ({ assert }) => {
    assert.doesNotThrow(() => validateSiteCertificateConfiguration(production()))
  })

  test('recusa produção sem o nome do site no certificado', ({ assert }) => {
    for (const certificateName of [undefined, '', '  ', '*.internal']) {
      assert.throws(
        () => validateSiteCertificateConfiguration({ ...production(), certificateName }),
        /SITE_CERTIFICATE_NAME/
      )
    }
  })

  test('recusa o segredo do proxy ausente, fraco ou igual ao do site', ({ assert }) => {
    const config = production()
    for (const proxySecret of [undefined, '', 'curto', 'a'.repeat(64), config.bffSharedSecret]) {
      assert.throws(
        () => validateSiteCertificateConfiguration({ ...config, proxySecret }),
        /PROXY_SHARED_SECRET/
      )
    }
  })

  test('em desenvolvimento os dois são opcionais, mas só juntos', ({ assert }) => {
    const development = { nodeEnv: 'development' as const }
    assert.doesNotThrow(() => validateSiteCertificateConfiguration(development))
    assert.throws(
      () =>
        validateSiteCertificateConfiguration({ ...development, certificateName: 'site.internal' }),
      /PROXY_SHARED_SECRET/
    )
  })
})
