import { Exception } from '@adonisjs/core/exceptions'

/**
 * Armazenamento anti-replay (`jti` no DragonflyDB) indisponível em produção.
 * Falha fechado com 503 em vez de aceitar envelopes sem proteção contra replay (ADR-0046).
 */
export default class EnvelopeReplayStoreUnavailableException extends Exception {
  static status = 503
  static code = 'E_ENVELOPE_REPLAY_STORE_UNAVAILABLE'

  constructor(
    message = 'Serviço temporariamente indisponível para validar envelopes criptografados.'
  ) {
    super(message, {
      status: EnvelopeReplayStoreUnavailableException.status,
      code: EnvelopeReplayStoreUnavailableException.code,
    })
  }
}
