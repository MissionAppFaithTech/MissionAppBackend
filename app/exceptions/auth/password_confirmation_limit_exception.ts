import { Exception } from '@adonisjs/core/exceptions'

/** Confirmações demais da senha atual na conta (ADR-0048). Não afeta login nem saída. */
export default class PasswordConfirmationLimitException extends Exception {
  static status = 429
  static code = 'E_TOO_MANY_REQUESTS'

  constructor(
    message: string,
    readonly retryAfterSeconds: number
  ) {
    super(message)
  }
}
