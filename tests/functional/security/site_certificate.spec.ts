import { newBrowserBinding, siteHeaders } from '#tests/helpers/browser_helper'
import { testAuthority } from '#tests/helpers/certificate_helper'
import { BFF_SECRET_HEADER, resolveClientIp } from '#utils/client_ip'
import { PROXY_SECRET_HEADER, SITE_CERTIFICATE_HEADER } from '#utils/site_certificate'
import type { RequestContext } from '#types/http/context'
import env from '#start/env'
import testUtils from '@adonisjs/core/services/test_utils'
import { test } from '@japa/runner'
import { randomBytes, randomUUID } from 'node:crypto'

const SITE = 'site.internal'
const PROXY_SECRET = randomBytes(32).toString('hex')
/** Pede a assinatura do site antes de qualquer outra conferência. */
const SIGNED_ROUTE = '/api/v1/auth/refresh/check'

test.group('Certificado do site (ADR-0052)', (group) => {
  const authority = testAuthority()
  const site = authority.issue({ subject: SITE, names: [SITE] })

  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(() => {
    env.set('SITE_CERTIFICATE_NAME', SITE)
    env.set('PROXY_SHARED_SECRET', PROXY_SECRET)
    return () => {
      env.set('SITE_CERTIFICATE_NAME', '')
      env.set('PROXY_SHARED_SECRET', '')
    }
  })

  /** Os headers do site, com o segredo dele certo, mais o que o proxy acrescentou. */
  const headers = (added: Record<string, string>) => ({
    ...siteHeaders({ session: { contextId: randomUUID() } }, newBrowserBinding()),
    ...added,
  })
  const throughProxy = (certificate: string, secret = PROXY_SECRET) => ({
    [SITE_CERTIFICATE_HEADER]: encodeURIComponent(certificate),
    [PROXY_SECRET_HEADER]: secret,
  })
  const issued = (subject: string, name: string, days?: number) =>
    throughProxy(authority.issue({ subject, names: [name], days }))
  const REFUSED = {
    'só o segredo do site': () => ({}),
    'o certificado sem o segredo do proxy': () => throughProxy(site, ''),
    'o segredo do proxy errado': () => throughProxy(site, randomBytes(32).toString('hex')),
    'o segredo do proxy sem certificado': () => ({ [PROXY_SECRET_HEADER]: PROXY_SECRET }),
    'o certificado de outro serviço': () => issued('worker', 'worker.internal'),
    'o nome do site só no campo antigo do certificado': () => issued(SITE, 'worker.internal'),
    'um nome curinga': () => issued(SITE, '*.internal'),
    'um certificado vencido': () => issued(SITE, SITE, 0),
    'um certificado ilegível': () => throughProxy('isto não é um certificado'),
    'um texto que nem se decodifica': () => ({
      ...throughProxy(site),
      [SITE_CERTIFICATE_HEADER]: '%',
    }),
  }

  test('aceita o site com o segredo dele, o do proxy e o seu nome no certificado', async ({
    client,
  }) => {
    const response = await client
      .post(SIGNED_ROUTE)
      .headers(headers(throughProxy(site)))
      .json({})
    // Passou pela conferência do canal: o que falta agora é o conteúdo do pedido
    response.assertStatus(422)
  })

  test('aceita também um certificado novo do site, durante a troca', async ({ client }) => {
    const next = authority.issue({
      subject: 'outro nome qualquer',
      names: ['antigo.internal', SITE],
    })
    const response = await client
      .post(SIGNED_ROUTE)
      .headers(headers(throughProxy(next)))
      .json({})
    response.assertStatus(422)
  })

  test('recusa {$self}')
    .with(Object.keys(REFUSED) as (keyof typeof REFUSED)[])
    .run(async ({ client, assert }, what) => {
      const response = await client.post(SIGNED_ROUTE).headers(headers(REFUSED[what]())).json({})
      response.assertStatus(403)
      assert.equal((response.body() as unknown as { code: string }).code, 'E_UNSIGNED_REQUEST')
    })

  test('sem o certificado, o IP que o pedido informa também não vale', ({ assert }) => {
    const request = (added: Record<string, string>) => {
      const sent: Record<string, string> = {
        [BFF_SECRET_HEADER]: String(env.get('BFF_SHARED_SECRET')),
        'x-missionapp-client-ip': '203.0.113.9',
        ...added,
      }
      return {
        ip: () => '10.0.0.5',
        header: (name: string) => sent[name],
      } as unknown as RequestContext
    }
    assert.equal(resolveClientIp(request({})), '10.0.0.5')
    assert.equal(resolveClientIp(request(throughProxy(site))), '203.0.113.9')
  })

  test('sem a configuração, em desenvolvimento, vale só o segredo', async ({ client }) => {
    env.set('SITE_CERTIFICATE_NAME', '')
    const response = await client.post(SIGNED_ROUTE).headers(headers({})).json({})
    response.assertStatus(422)
  })
})
