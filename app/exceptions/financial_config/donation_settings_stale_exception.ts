import { Exception } from '@adonisjs/core/exceptions'

/** Outra gravação veio depois da versão que a tela carregou (ADR-0048). Nada foi salvo. */
export default class DonationSettingsStaleException extends Exception {
  static status = 409
  static code = 'E_DONATION_SETTINGS_STALE'
  static message =
    'Os dados de doação mudaram desde que você abriu esta tela. Revise os dados atuais e salve de novo.'
}
