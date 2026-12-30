import { mediaProcessingQueue } from '#queues/media_processing_queue'
import { QUEUE_RETRY_OPTIONS, SENSITIVE_QUEUE_JOB_OPTIONS } from '#constants/queue'
import { emailQueue } from '#queues/email_queue'
import { searchIndexingQueue } from '#queues/search_indexing_queue'
import { test } from '@japa/runner'

test.group('Filas - tentativas padrão e limpeza de PII', () => {
  test('a fila de e-mail retenta avisos com backoff e remove jobs imediatamente ao concluir/falhar', ({
    assert,
  }) => {
    assert.equal(emailQueue.defaultJobOptions.attempts, 5)
    assert.deepEqual(emailQueue.defaultJobOptions.backoff, SENSITIVE_QUEUE_JOB_OPTIONS.backoff)
    assert.isTrue(emailQueue.defaultJobOptions.removeOnComplete)
    assert.isTrue(emailQueue.defaultJobOptions.removeOnFail)
  })

  test('a fila de busca retenta indexação e remoção com backoff e remove concluídos', ({
    assert,
  }) => {
    assert.equal(searchIndexingQueue.defaultJobOptions.attempts, 5)
    assert.deepEqual(searchIndexingQueue.defaultJobOptions.backoff, QUEUE_RETRY_OPTIONS.backoff)
    assert.isTrue(searchIndexingQueue.defaultJobOptions.removeOnComplete)
    assert.deepEqual(
      searchIndexingQueue.defaultJobOptions.removeOnFail,
      QUEUE_RETRY_OPTIONS.removeOnFail
    )
  })

  test('nenhuma fila guarda para sempre os jobs que já terminaram', ({ assert }) => {
    for (const queue of [emailQueue, searchIndexingQueue, mediaProcessingQueue]) {
      const { removeOnComplete, removeOnFail } = queue.defaultJobOptions
      assert.isTrue(removeOnComplete, queue.name)
      assert.isOk(removeOnFail, queue.name)
    }
  })
})
