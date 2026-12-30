import { PASSWORD_WORK_LIMITS } from '#constants/password_work'
import { PasswordWorkService } from '#services/auth/password_work_service'
import { dragonflyMemory } from '#services/shared/dragonfly_memory'

/**
 * Fila de cálculo de senhas deste processo. Única de propósito: um limitador
 * por requisição ou por service não limitaria nada.
 */
export const passwordWork = new PasswordWorkService(
  PASSWORD_WORK_LIMITS,
  () => dragonflyMemory.level
)
