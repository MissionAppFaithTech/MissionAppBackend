import type PasswordChanged from '#events/auth/password_changed'

/**
 * Formato do payload carregado pelo evento `PasswordChanged` — derivado da
 * classe para evitar drift entre evento e job de envio.
 */
export type PasswordChangedPayload = InstanceType<typeof PasswordChanged>
