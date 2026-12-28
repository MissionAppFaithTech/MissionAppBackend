import { Exception } from '@adonisjs/core/exceptions'

/** Só o próprio missionário define para onde vão as doações (ADR-0048). */
export default class DonationMethodsForbiddenException extends Exception {
  static status = 403
  static code = 'E_DONATION_METHODS_FORBIDDEN'
  static message = 'Somente o próprio missionário pode alterar os dados de Pix e transferência.'
}
