import { SecurityNotificationType } from '#enums/security_notification/security_notification_type'
import User from '#models/user'
import { CurrentPasswordService } from '#services/auth/current_password_service'
import { BlindIndex } from '#services/shared/crypto/blind_index'
import { SecurityNotificationsService } from '#services/security_notification/security_notifications_service'
import { emailMask } from '#utils/email_mask'
import { fieldValidationError } from '#utils/field_validation_error'
import { uniqueViolationFieldError } from '#utils/unique_violation_field_error'
import db from '@adonisjs/lucid/services/db'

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
   * endereço anterior é gravado na mesma transação (ADR-0048).
   *
   * @param actor Usuário autenticado que solicita a troca.
   * @param payload Novo e-mail normalizado e senha atual em texto plano.
   * @param signal Cancelamento (`clientGoneSignal`).
   * @returns O usuário atualizado com a relação `profilePicture` carregada.
   * @throws {errors.E_VALIDATION_ERROR} Senha atual incorreta, novo e-mail igual ao atual ou já utilizado por outra conta.
   * @example
   * const updated = await new ChangeEmailService().execute(user, { email: 'novo@exemplo.com', currentPassword: 'Senha@123' })
   */
  async execute(actor: User, payload: ChangeEmailPayload, signal?: AbortSignal): Promise<User> {
    await new CurrentPasswordService().confirm(actor, payload.currentPassword, signal)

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

    try {
      await db.transaction(async (trx) => {
        // NOTE: o endereço anterior vem da linha bloqueada, não do snapshot da
        // autenticação: em duas trocas simultâneas (A→B e B→C) cada aviso vai
        // para o endereço que a troca de fato substituiu
        const locked = await User.query({ client: trx })
          .where('id', actor.id)
          .forUpdate()
          .firstOrFail()
        if (payload.email === locked.email) {
          throw fieldValidationError(
            'email',
            'same_email',
            'O novo e-mail deve ser diferente do e-mail atual.'
          )
        }
        const previousEmail = locked.email
        locked.email = payload.email
        await locked.save()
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
      })
    } catch (error) {
      throw uniqueViolationFieldError(error) ?? error
    }

    return User.query().where('id', actor.id).preload('profilePicture').firstOrFail()
  }
}
