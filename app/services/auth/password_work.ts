import { PasswordWorkService } from '#services/auth/password_work_service'

/**
 * Fila de cálculo de senhas deste processo. Única de propósito: um limitador
 * por requisição ou por service não limitaria nada.
 */
export const passwordWork = new PasswordWorkService()
