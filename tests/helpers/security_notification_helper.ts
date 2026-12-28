import type { SecurityNotificationType } from '#enums/security_notification/security_notification_type'
import SecurityNotification from '#models/security_notification'
import { openSecurityNotification } from '#services/security_notification/security_notifications_service'
import type { SecurityNotificationData } from '#types/services/security_notification/security_notification'
import db from '@adonisjs/lucid/services/db'

/**
 * Último aviso gravado de um tipo que satisfaz `predicate`, já aberto. Confere
 * de passagem que o conteúdo está cifrado no banco.
 */
export async function findSecurityNotification<Type extends SecurityNotificationType>(
  eventType: Type,
  predicate: (data: SecurityNotificationData[Type]) => boolean
): Promise<{ notification: SecurityNotification; data: SecurityNotificationData[Type] } | null> {
  const rows = await SecurityNotification.query()
    .where('eventType', eventType)
    .whereNotNull('payload')
    .orderBy('createdAt', 'desc')

  for (const notification of rows) {
    if (!notification.payload?.startsWith('kms:v1:')) {
      throw new Error(`Aviso ${notification.id} não está cifrado no banco`)
    }
    const data = await openSecurityNotification<Type>(notification)
    if (predicate(data)) return { notification, data }
  }

  return null
}

/**
 * Faz o banco recusar qualquer aviso novo até o fim da transação de teste, para
 * provar que a mudança e o aviso são gravados juntos.
 */
export async function refuseNotifications(): Promise<void> {
  await db.rawQuery(
    'ALTER TABLE security_notifications ADD CONSTRAINT chk_tests_refuse CHECK (false) NOT VALID'
  )
}
