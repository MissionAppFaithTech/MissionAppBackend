import { authorizedTransaction } from '#services/auth/session/authorized_transaction'
import { SecurityNotificationType } from '#enums/security_notification/security_notification_type'
import User from '#models/user'
import { SystemAction } from '#enums/user_action_audit/system_action_type'
import { CurrentPasswordService } from '#services/auth/current_password_service'
import { IdentityChangeService } from '#services/auth/identity_change_service'
import type { IdentityChangeContext } from '#types/services/auth/identity_change'
import { BlindIndex } from '#services/shared/crypto/blind_index'
import { SecurityNotificationsService } from '#services/security_notification/security_notifications_service'
import { emailMask } from '#utils/email_mask'
import { fieldValidationError } from '#utils/field_validation_error'
import { uniqueViolationFieldError } from '#utils/unique_violation_field_error'

type ChangeEmailPayload = {
  email: string
  currentPassword: string
}

/**
 * Atualiza o e-mail de login da conta autenticada mediante confirmação da
 * senha atual e validação de unicidade.
 */
export class ChangeEmailService {
  /**
   * Confirma a senha atual do usuário e altera seu e-mail de acesso. O aviso ao
   * endereço anterior, a auditoria e o fim de todas as sessões vão na mesma
   * transação (ADR-0048).
   *
   * @param actor Usuário autenticado que solicita a troca.
   * @param payload Novo e-mail normalizado e senha atual em texto plano.
   * @param context IP de origem e cancelamento.
   * @returns O usuário atualizado com a relação `profilePicture` carregada.
   * @throws {errors.E_VALIDATION_ERROR} Senha atual incorreta, novo e-mail igual ao atual ou já utilizado por outra conta.
   * @example
   * const updated = await new ChangeEmailService().execute(user, { email: 'novo@exemplo.com', currentPassword }, context)
   */
  async execute(
    actor: User,
    payload: ChangeEmailPayload,
    context: IdentityChangeContext
  ): Promise<User> {
    const proof = await new CurrentPasswordService().confirm(
      actor,
      payload.currentPassword,
      context.signal
    )

    if (payload.email === actor.email) {
      throw fieldValidationError(
        'email',
        'same_email',
        'O novo e-mail deve ser diferente do e-mail atual.'
      )
    }

    const userWithSameEmail = await User.query()
      .where('email_hash', new BlindIndex().email(payload.email))
      .whereNot('id', actor.id)
      .first()

    if (userWithSameEmail) {
      throw fieldValidationError('email', 'database.unique', 'Este e-mail já está em uso.')
    }

    const identity = new IdentityChangeService()
    try {
      await authorizedTransaction(
        actor,
        async (trx) => {
          // NOTE: o endereço anterior vem da linha bloqueada, não do snapshot da
          // autenticação: em duas trocas simultâneas (A→B e B→C) cada aviso vai
          // para o endereço que a troca de fato substituiu
          const locked = await identity.lock(actor.id, trx)
          CurrentPasswordService.assertCurrent(proof, locked)
          if (payload.email === locked.email) {
            throw fieldValidationError(
              'email',
              'same_email',
              'O novo e-mail deve ser diferente do e-mail atual.'
            )
          }
          const previousEmail = locked.email
          locked.email = payload.email
          // Já aqui: o índice único decide antes de o Dragonfly encerrar as sessões
          await locked.save()
          await identity.audit(SystemAction.EMAIL_CHANGED, locked, context.ipAddress, trx)
          await new SecurityNotificationsService().record(
            SecurityNotificationType.EMAIL_CHANGED,
            {
              userId: locked.id,
              data: {
                fullName: locked.fullName,
                email: previousEmail,
                maskedNewEmail: emailMask(locked.email),
              },
            },
            trx
          )
          await identity.endAccess(locked, trx)
        },
        { changesAccount: true }
      )
    } catch (error) {
      throw uniqueViolationFieldError(error) ?? error
    }

    return User.query().where('id', actor.id).preload('profilePicture').firstOrFail()
  }
}
