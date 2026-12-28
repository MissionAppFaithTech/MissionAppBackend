import { settleAll } from '#utils/settle_all'
import { test } from '@japa/runner'
import { setTimeout as delay } from 'node:timers/promises'

test.group('settleAll', () => {
  test('devolve os resultados na ordem da lista, não na de chegada', async ({ assert }) => {
    const [slow, fast, plain] = await settleAll([delay(20, 'lento'), delay(1, 'rápido'), 3])

    assert.deepEqual([slow, fast, plain], ['lento', 'rápido', 3])
  })

  test('só falha depois que todas as operações terminaram', async ({ assert }) => {
    let finished = false
    const slow = delay(30).then(() => {
      finished = true
    })

    await assert.rejects(() => settleAll([Promise.reject(new Error('caiu')), slow]), 'caiu')

    assert.isTrue(finished)
  })

  test('com várias falhas, lança a primeira da lista sem trocar o erro', async ({ assert }) => {
    const first = new Error('primeira da lista')
    const failing = settleAll([
      delay(10).then(() => {
        throw first
      }),
      Promise.reject(new Error('primeira a chegar')),
    ])

    const error = await failing.catch((reason: unknown) => reason)

    assert.strictEqual(error, first)
  })

  test('aceita uma lista vazia', async ({ assert }) => {
    assert.deepEqual(await settleAll([]), [])
  })
})
