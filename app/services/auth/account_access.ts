import { ACCOUNT_DEACTIVATED_MESSAGE } from '#constants/user'
import { MembershipStatus } from '#enums/user/membership_status'
import AccountDeactivatedException from '#exceptions/auth/account_deactivated_exception'
import ApprovalPendingException from '#exceptions/auth/approval_pending_exception'
import type User from '#models/user'

/**
 * Só uma conta ativa entra ou mantém a sessão (ADR-0048). Chame depois de provar
 * a identidade: a resposta revela o estado da conta.
 *
 * @param user Titular já autenticado pela senha ou pelo refresh token.
 * @returns Nada.
 * @throws {AccountDeactivatedException} Conta desativada.
 * @throws {ApprovalPendingException} Cadastro ainda não liberado.
 * @example
 * assertAccountCanSignIn(user)
 */
export function assertAccountCanSignIn(user: User): void {
  if (user.deletedAt || user.membershipStatus === MembershipStatus.INACTIVE) {
    throw new AccountDeactivatedException(ACCOUNT_DEACTIVATED_MESSAGE)
  }
  // NOTE: qualquer estado que não seja ACTIVE fica de fora, inclusive os futuros
  if (user.membershipStatus !== MembershipStatus.ACTIVE) throw new ApprovalPendingException()
}
