import { purgeEnvelopeUses } from '#jobs/auth/purge_envelope_uses_job'
import SecurityEnvelopeUse from '#models/security_envelope_use'
import { EnvelopeUseStore } from '#services/shared/crypto/envelope_use_store'
import { settleAll } from '#utils/settle_all'
import db from '@adonisjs/lucid/services/db'
import { test } from '@japa/runner'
import { randomBytes } from 'node:crypto'

// NOTE: sem transação global, para os pedidos simultâneos usarem conexões diferentes
test.group('Uso único dos formulários cifrados (ADR-0048)', (group) => {
  const hashes: string[] = []

  group.each.teardown(async () => {
    await SecurityEnvelopeUse.query().whereIn('jtiHash', hashes.splice(0)).delete()
  })

  function newHash(): string {
    const hash = randomBytes(32).toString('hex')
    hashes.push(hash)
    return hash
  }

  test('de 20 envios simultâneos do mesmo formulário, só um é aceito', async ({ assert }) => {
    const hash = newHash()

    const accepted = await settleAll(
      Array.from({ length: 20 }, async () => new EnvelopeUseStore().consume(hash, 60))
    )

    assert.lengthOf(accepted.filter(Boolean), 1)
  })

  test('o formulário continua usado mesmo que a operação seja desfeita', async ({ assert }) => {
    const hash = newHash()

    await assert.rejects(async () =>
      db.transaction(async () => {
        await new EnvelopeUseStore().consume(hash, 60)
        throw new Error('operação desfeita')
      })
    )

    assert.isFalse(await new EnvelopeUseStore().consume(hash, 60))
  })

  test('a limpeza remove só os vencidos', async ({ assert }) => {
    const [expired, valid] = [newHash(), newHash()]
    await new EnvelopeUseStore().consume(expired, -1)
    await new EnvelopeUseStore().consume(valid, 60)

    assert.isAtLeast(await purgeEnvelopeUses(), 1)

    const rows = await SecurityEnvelopeUse.query().whereIn('jtiHash', [expired, valid])
    assert.deepEqual(
      rows.map(({ jtiHash }) => jtiHash),
      [valid]
    )
  })
})
