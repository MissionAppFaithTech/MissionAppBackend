import { serviceStatusOf } from '#services/shared/service_status'
import type { ServiceChecks } from '#types/services/shared/service_status'
import { test } from '@japa/runner'

const HEALTHY: ServiceChecks = {
  database: true,
  mainDragonflyUptime: 86_400,
  kms: true,
  sessionWriter: true,
  recoveryKeys: true,
}
const ALL = { publicPages: true, reading: true, signedOperations: true, signIn: true }
const NONE = { publicPages: false, reading: false, signedOperations: false, signIn: false }

test.group('Estado por função (ADR-0051)', () => {
  test('{what}')
    .with([
      { what: 'tudo no ar', change: {}, serves: true, functions: ALL },
      {
        what: 'sem o Dragonfly principal, só o que é assinado para',
        change: { mainDragonflyUptime: null },
        serves: true,
        functions: { ...ALL, signedOperations: false, signIn: false },
      },
      {
        what: 'sem o escritor das sessões, só a entrada para',
        change: { sessionWriter: false },
        serves: true,
        functions: { ...ALL, signIn: false },
      },
      { what: 'sem o banco', change: { database: false }, serves: false, functions: NONE },
      { what: 'sem o KMS', change: { kms: false }, serves: false, functions: NONE },
      {
        what: 'com outra chave de recuperação',
        change: { recoveryKeys: false },
        serves: false,
        functions: NONE,
      },
    ])
    .run(({ assert }, { change, serves, functions }) => {
      assert.deepEqual(serviceStatusOf({ ...HEALTHY, ...change }), { serves, functions })
    })

  test('o Dragonfly que acabou de iniciar segura o que é assinado até 65 s', ({ assert }) => {
    const paused = { ...ALL, signedOperations: false, signIn: false }
    const at = (mainDragonflyUptime: number) => serviceStatusOf({ ...HEALTHY, mainDragonflyUptime })

    assert.deepEqual(at(0), { serves: true, functions: paused, reopensInSeconds: 65 })
    assert.deepEqual(at(64), { serves: true, functions: paused, reopensInSeconds: 1 })
    assert.deepEqual(at(65), { serves: true, functions: ALL })
  })
})
