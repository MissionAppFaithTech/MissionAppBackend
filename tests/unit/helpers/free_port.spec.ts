import { freePort } from '#tests/helpers/free_port'
import { test } from '@japa/runner'
import { once } from 'node:events'
import { createServer } from 'node:net'

/** Daqui para cima, o sistema entrega a porta a qualquer conexão que sai da máquina. */
const FIRST_SYSTEM_PORT = 32_768

test.group('freePort', () => {
  test('nunca repete uma porta, nem usa as que o sistema distribui sozinho', async ({ assert }) => {
    const ports: number[] = []
    for (let count = 0; count < 200; count++) ports.push(await freePort())

    assert.equal(new Set(ports).size, ports.length)
    assert.isBelow(Math.max(...ports), FIRST_SYSTEM_PORT)
    assert.isAtLeast(Math.min(...ports), 1024)
  })

  test('pula uma porta ocupada', async ({ assert, cleanup }) => {
    const next = (await freePort()) + 1
    const occupied = createServer().listen(next, '127.0.0.1')
    await once(occupied, 'listening')
    cleanup(() => void occupied.close())

    assert.notEqual(await freePort(), next)
  })
})
