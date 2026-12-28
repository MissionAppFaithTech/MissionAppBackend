import { SecurityNotificationStatus } from '#enums/security_notification/security_notification_status'
import type { SecurityNotificationType } from '#enums/security_notification/security_notification_type'
import SecurityNotification from '#models/security_notification'
import { getKmsEnvelopeCipher } from '#services/shared/crypto/kms/kms_factory'
import type { SecurityNotificationData } from '#types/services/security_notification/security_notification'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { DateTime } from 'luxon'
import { v7 as uuidv7 } from 'uuid'

const CIPHER_ENTITY = 'security_notification'

type NewSecurityNotification<Type extends SecurityNotificationType> = {
  userId: string
  data: SecurityNotificationData[Type]
  /** Depois deste horário o aviso perde o sentido e não é enviado (link temporário). */
  expiresAt?: DateTime
}

/**
 * Avisos de segurança por e-mail (ADR-0048). O aviso é gravado na transação da
 * mudança que o originou: ou os dois existem, ou nenhum. O envio acontece depois,
 * por `queue:security-notifications`, e sobrevive à queda de qualquer processo.
 */
export class SecurityNotificationsService {
  /**
   * @param eventType Tipo do aviso, que define o modelo de e-mail.
   * @param notification Conta, dados do e-mail e validade.
   * @param trx Transação da mudança avisada; obrigatória de propósito.
   * @returns Id do aviso.
   * @example
   * await notifications.record(SecurityNotificationType.PASSWORD_CHANGED, { userId, data }, trx)
   */
  async record<Type extends SecurityNotificationType>(
    eventType: Type,
    notification: NewSecurityNotification<Type>,
    trx: TransactionClientContract
  ): Promise<string> {
    const id = uuidv7()
    const payload = await getKmsEnvelopeCipher().seal(
      'pii',
      CIPHER_ENTITY,
      id,
      'payload',
      JSON.stringify(notification.data)
    )

    await SecurityNotification.create(
      {
        id,
        eventType,
        payload,
        userId: notification.userId,
        status: SecurityNotificationStatus.PENDING,
        attempts: 0,
        nextAttemptAt: DateTime.now(),
        expiresAt: notification.expiresAt ?? null,
      },
      { client: trx }
    )

    return id
  }

  /**
   * Cancela o que ainda não foi enviado e apaga o conteúdo, quando o aviso foi
   * substituído ou perdeu o sentido (ex.: link de redefinição trocado ou usado).
   *
   * @param userId Conta dos avisos.
   * @param eventType Tipo a cancelar.
   * @param trx Transação da mudança que torna o aviso inútil.
   * @returns Nada.
   * @example
   * await notifications.cancelPending(user.id, SecurityNotificationType.PASSWORD_RESET_REQUESTED, trx)
   */
  async cancelPending(
    userId: string,
    eventType: SecurityNotificationType,
    trx: TransactionClientContract
  ): Promise<void> {
    const now = DateTime.now().toSQL()
    await SecurityNotification.query({ client: trx })
      .where('userId', userId)
      .where('eventType', eventType)
      .whereIn('status', [SecurityNotificationStatus.PENDING, SecurityNotificationStatus.FAILED])
      .update({
        status: SecurityNotificationStatus.CANCELLED,
        payload: null,
        reservedUntil: null,
        finishedAt: now,
        updatedAt: now,
      })
  }
}

/**
 * Abre o conteúdo de um aviso ainda não enviado.
 *
 * @throws {Error} Conteúdo já apagado, adulterado ou trocado de registro.
 */
export async function openSecurityNotification<Type extends SecurityNotificationType>(
  notification: SecurityNotification
): Promise<SecurityNotificationData[Type]> {
  if (!notification.payload) throw new Error(`Aviso ${notification.id} já não tem conteúdo`)

  const json = await getKmsEnvelopeCipher().open(
    'pii',
    CIPHER_ENTITY,
    notification.id,
    'payload',
    notification.payload
  )
  return JSON.parse(json) as SecurityNotificationData[Type]
}
