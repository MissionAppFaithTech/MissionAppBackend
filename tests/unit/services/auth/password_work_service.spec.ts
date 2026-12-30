import { PASSWORD_WORK_LIMITS } from '#constants/password_work'
import AuthBusyException from '#exceptions/auth/auth_busy_exception'
import { PasswordWorkService } from '#services/auth/password_work_service'
import type { PasswordFlow } from '#types/services/auth/password_work'
import { settleAll } from '#utils/settle_all'
import { test } from '@japa/runner'
import { setTimeout as sleep } from 'node:timers/promises'

/** Trabalho que só termina quando o teste manda, para observar a fila parada. */
function controlledWork() {
  const releases: Array<() => void> = []
  const work = () => new Promise<string>((resolve) => releases.push(() => resolve('feito')))
  return {
    work,
    started: () => releases.length,
    releaseAll: async () => {
      while (releases.length > 0) {
        for (const release of releases.splice(0)) release()
        await sleep(0)
      }
    },
  }
}

const start = (service: PasswordWorkService, flow: PasswordFlow, work: () => Promise<string>) =>
  service.run(flow, work).catch((error: unknown) => error)

test.group('PasswordWorkService', () => {
  test('tem os limites de produção do ADR-0047', ({ assert }) => {
    assert.deepEqual(PASSWORD_WORK_LIMITS, {
      concurrency: 4,
      maxWaitMs: 2000,
      flows: { login: 18, signup: 18, sensitive: 8 },
    })
  })

  test('executa 4 por vez, deixa 40 esperando e recusa o resto na hora', async ({ assert }) => {
    const service = new PasswordWorkService()
    const { work, started, releaseAll } = controlledWork()
    const admitted = [
      ...Array.from({ length: 18 }, () => start(service, 'login', work)),
      ...Array.from({ length: 18 }, () => start(service, 'signup', work)),
      ...Array.from({ length: 8 }, () => start(service, 'sensitive', work)),
    ]

    assert.deepEqual(service.snapshot(), { running: 4, waiting: 40 })
    assert.equal(started(), 4)
    for (const flow of ['login', 'signup', 'sensitive'] as const) {
      assert.instanceOf(await start(service, flow, work), AuthBusyException)
    }

    await releaseAll()
    assert.deepEqual(new Set(await settleAll(admitted)), new Set(['feito']))
    assert.deepEqual(service.snapshot(), { running: 0, waiting: 0 })
  })

  test('um pico de login não ocupa os lugares do cadastro nem das ações sensíveis', async ({
    assert,
  }) => {
    const service = new PasswordWorkService()
    const { work, releaseAll } = controlledWork()
    const logins = Array.from({ length: 60 }, () => start(service, 'login', work))
    const others = [start(service, 'signup', work), start(service, 'sensitive', work)]

    await releaseAll()
    const results = await settleAll(logins)
    assert.lengthOf(
      results.filter((result) => result === 'feito'),
      18
    )
    assert.deepEqual(await settleAll(others), ['feito', 'feito'])
  })

  test('quem espera além do prazo recebe 503 e nunca começa', async ({ assert }) => {
    const service = new PasswordWorkService({ ...PASSWORD_WORK_LIMITS, maxWaitMs: 30 })
    const { work, started, releaseAll } = controlledWork()
    const running = Array.from({ length: 4 }, () => start(service, 'login', work))

    const expired = await start(service, 'login', work)
    assert.instanceOf(expired, AuthBusyException)
    assert.isAbove((expired as AuthBusyException).retryAfterSeconds, 0)
    // NOTE: o prazo vale só para a espera: quem já começou mantém o lugar
    assert.deepEqual(service.snapshot(), { running: 4, waiting: 0 })

    await releaseAll()
    await settleAll(running)
    assert.equal(started(), 0)
    assert.equal(await service.run('login', async () => 'livre'), 'livre')
  })

  test('pedido cancelado na espera libera o lugar e nunca começa', async ({ assert }) => {
    const service = new PasswordWorkService()
    const { work, releaseAll } = controlledWork()
    const running = Array.from({ length: 4 }, () => start(service, 'login', work))
    const abort = new AbortController()
    let ran = false

    const cancelled = service.run('signup', async () => (ran = true), abort.signal)
    const outcome = cancelled.catch((error: unknown) => error)
    assert.equal(service.snapshot().waiting, 1)
    abort.abort()

    assert.instanceOf(await outcome, AuthBusyException)
    assert.deepEqual(service.snapshot(), { running: 4, waiting: 0 })
    await releaseAll()
    await settleAll(running)
    assert.isFalse(ran)
  })

  test('pedido já cancelado não entra na fila', async ({ assert }) => {
    const service = new PasswordWorkService()
    let ran = false

    await assert.rejects(() => service.run('login', async () => (ran = true), AbortSignal.abort()))
    assert.isFalse(ran)
    assert.deepEqual(service.snapshot(), { running: 0, waiting: 0 })
  })

  test('cancelar depois de começar não libera o lugar antes do fim', async ({ assert }) => {
    const service = new PasswordWorkService()
    const { work, releaseAll } = controlledWork()
    const abort = new AbortController()
    const running = service.run('login', work, abort.signal)

    abort.abort()
    assert.deepEqual(service.snapshot(), { running: 1, waiting: 0 })
    await releaseAll()
    assert.equal(await running, 'feito')
  })

  test('uma falha no cálculo chega a quem pediu e libera o lugar', async ({ assert }) => {
    const service = new PasswordWorkService()

    await assert.rejects(
      () => service.run('login', () => Promise.reject(new Error('falhou'))),
      'falhou'
    )
    await assert.rejects(
      () =>
        service.run('login', () => {
          throw new Error('falhou antes')
        }),
      'falhou antes'
    )
    assert.deepEqual(service.snapshot(), { running: 0, waiting: 0 })
  })

  test('com a memória no limite, recusa entradas e cadastros sem calcular nada', async ({
    assert,
  }) => {
    const service = new PasswordWorkService(PASSWORD_WORK_LIMITS, () => 'paused')
    const { work, started, releaseAll } = controlledWork()

    for (const flow of ['login', 'signup'] as const) {
      const refusal = await start(service, flow, work)
      assert.instanceOf(refusal, AuthBusyException)
      assert.equal((refusal as AuthBusyException).retryAfterSeconds, 60)
    }
    assert.equal(started(), 0)

    const change = start(service, 'sensitive', work)
    await releaseAll()
    assert.equal(await change, 'feito', 'trocar a senha encerra sessões: continua')
  })

  test('com a memória perto do limite, entradas e cadastros têm menos lugares', async ({
    assert,
  }) => {
    const service = new PasswordWorkService(PASSWORD_WORK_LIMITS, () => 'slow')
    const { work, releaseAll } = controlledWork()
    const seats = { login: 4, signup: 4, sensitive: 8 }
    const admitted = []

    for (const [flow, count] of Object.entries(seats) as [PasswordFlow, number][]) {
      for (let seat = 0; seat < count; seat++) admitted.push(start(service, flow, work))
      assert.instanceOf(await start(service, flow, work), AuthBusyException, flow)
    }
    await releaseAll()
    assert.deepEqual(new Set(await settleAll(admitted)), new Set(['feito']))
  })

  test('antes disso, a memória não muda nada na fila', async ({ assert }) => {
    for (const level of ['normal', 'warning', 'postpone'] as const) {
      const service = new PasswordWorkService(PASSWORD_WORK_LIMITS, () => level)
      const { work, releaseAll } = controlledWork()
      const admitted = Array.from({ length: 18 }, () => start(service, 'login', work))
      await releaseAll()
      assert.deepEqual(new Set(await settleAll(admitted)), new Set(['feito']), level)
    }
  })
})
