import { Exception } from '@adonisjs/core/exceptions'

/**
 * Conta que ainda espera a aprovação (RF 1.3, ADR-0048). Só é lançada depois da
 * senha correta, para não revelar o estado da conta a quem não é o titular.
 */
export default class ApprovalPendingException extends Exception {
  static status = 403
  static code = 'E_APPROVAL_PENDING'
  static message =
    'Seu cadastro ainda está em análise. Avisaremos por e-mail quando o acesso for liberado.'
}
