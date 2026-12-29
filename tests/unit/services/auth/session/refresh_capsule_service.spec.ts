import { RefreshCapsuleService } from '#services/auth/session/refresh_capsule_service'
import { parseKeyRing } from '#utils/key_ring'
import { randomSigningKey } from '#tests/helpers/session_engine_helper'
import type { CapsuleLinks } from '#types/services/auth/session'
import { newRefreshSecret, refreshDigest } from '#utils/session_secret'
import { test } from '@japa/runner'
import { CompactEncrypt, decodeProtectedHeader } from 'jose'
import { randomBytes, randomUUID } from 'node:crypto'

const ringOf = (keys: Record<string, string>, activeKid = Object.keys(keys)[0]) =>
  parseKeyRing('REFRESH_RECOVERY', { keysJson: JSON.stringify(keys), activeKid })

const linksOf = (overrides: Partial<CapsuleLinks> = {}): CapsuleLinks => ({
  userId: randomUUID(),
  familyId: randomUUID(),
  contextId: randomUUID(),
  writerEpoch: 'epoca-1',
  binding: randomBytes(32),
  browserKey: randomBytes(32),
  generation: 4,
  previousDigest: refreshDigest(newRefreshSecret())!,
  accessTokenId: randomUUID(),
  ...overrides,
})

test.group('RefreshCapsuleService', () => {
  test('devolve o segredo guardado, cifrado de um jeito diferente a cada vez', async ({
    assert,
  }) => {
    const capsules = new RefreshCapsuleService(ringOf({ r1: randomSigningKey() }))
    const [links, secret] = [linksOf(), newRefreshSecret()]

    const [first, second] = [await capsules.seal(secret, links), await capsules.seal(secret, links)]

    assert.equal(await capsules.open(first, links, refreshDigest(secret)!), secret)
    assert.notEqual(first, second)
    assert.deepEqual(decodeProtectedHeader(first), {
      alg: 'dir',
      enc: 'A256GCM',
      typ: 'ma-refresh-recovery+jwe',
      kid: 'r1',
    })
    assert.isBelow(first.length, 2048)
  })

  test('não abre para outra troca, sessão ou navegador: {$self}')
    .with([
      ...(['userId', 'familyId', 'contextId', 'accessTokenId'] as const),
      ...(['writerEpoch', 'binding', 'browserKey', 'generation', 'previousDigest'] as const),
    ])
    .run(async ({ assert }, field) => {
      const capsules = new RefreshCapsuleService(ringOf({ r1: randomSigningKey() }))
      const [links, secret] = [linksOf(), newRefreshSecret()]
      const capsule = await capsules.seal(secret, links)
      const other = {
        ...links,
        [field]: { ...linksOf(), writerEpoch: 'epoca-2', generation: 5 }[field],
      }

      assert.isNull(await capsules.open(capsule, other, refreshDigest(secret)!))
    })

  test('não entrega um segredo diferente do que o escritor registrou', async ({ assert }) => {
    const capsules = new RefreshCapsuleService(ringOf({ r1: randomSigningKey() }))
    const links = linksOf()
    const capsule = await capsules.seal(newRefreshSecret(), links)

    assert.isNull(await capsules.open(capsule, links, refreshDigest(newRefreshSecret())!))
  })

  test('durante a troca de chaves abre as duas, e fora dela só as conhecidas', async ({
    assert,
  }) => {
    const [old, current] = [randomSigningKey(), randomSigningKey()]
    const [links, secret] = [linksOf(), newRefreshSecret()]
    const digest = refreshDigest(secret)!
    const capsule = await new RefreshCapsuleService(ringOf({ antiga: old })).seal(secret, links)
    const openWith = (ring: Parameters<typeof ringOf>) =>
      new RefreshCapsuleService(ringOf(...ring)).open(capsule, links, digest)

    assert.equal(await openWith([{ antiga: old, atual: current }, 'atual']), secret)
    assert.isNull(await openWith([{ atual: current }]), 'kid desconhecido')
    assert.isNull(await openWith([{ antiga: current }]), 'mesmo kid, outra chave')
  })

  test('recusa texto adulterado ou cifrado para outra finalidade', async ({ assert }) => {
    const key = randomSigningKey()
    const capsules = new RefreshCapsuleService(ringOf({ r1: key }))
    const [links, secret] = [linksOf(), newRefreshSecret()]
    const digest = refreshDigest(secret)!
    const capsule = await capsules.seal(secret, links)
    const otherPurpose = await new CompactEncrypt(Buffer.from('{}'))
      .setProtectedHeader({ alg: 'dir', enc: 'A256GCM', typ: 'outra+jwe', kid: 'r1' })
      .encrypt(Buffer.from(key, 'base64url'))

    const parts = capsule.split('.')
    parts[3] = `${parts[3][0] === 'A' ? 'B' : 'A'}${parts[3].slice(1)}`
    for (const bad of [parts.join('.'), otherPurpose, 'x', '']) {
      assert.isNull(await capsules.open(bad, links, digest))
    }
  })
})
