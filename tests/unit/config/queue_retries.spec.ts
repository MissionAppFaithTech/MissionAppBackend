import { QUEUE_RETRY_OPTIONS } from '#constants/queue'
import { emailQueue } from '#queues/email_queue'
import { searchIndexingQueue } from '#queues/search_indexing_queue'
import { test } from '@japa/runner'

test.group('Filas - tentativas padrão', () => {
  test('a fila de e-mail retenta avisos com espera exponencial', ({ assert }) => {
    assert.equal(emailQueue.defaultJobOptions.attempts, 5)
    assert.deepEqual(emailQueue.defaultJobOptions.backoff, QUEUE_RETRY_OPTIONS.backoff)
  })

  test('a fila de busca retenta indexação e remoção com espera exponencial', ({ assert }) => {
    assert.equal(searchIndexingQueue.defaultJobOptions.attempts, 5)
    assert.deepEqual(searchIndexingQueue.defaultJobOptions.backoff, QUEUE_RETRY_OPTIONS.backoff)
  })
})
