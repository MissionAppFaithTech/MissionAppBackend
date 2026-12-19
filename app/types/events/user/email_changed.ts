import type EmailChanged from '#events/user/email_changed'

/**
 * Formato do payload carregado pelo evento `EmailChanged` — derivado da
 * classe para evitar drift entre evento e job de envio.
 */
export type EmailChangedPayload = InstanceType<typeof EmailChanged>
