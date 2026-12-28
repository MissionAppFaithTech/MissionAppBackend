import { Exception } from '@adonisjs/core/exceptions'

/** A aprovação não reativa uma conta desativada (ADR-0048). */
export default class MissionaryNotApprovableException extends Exception {
  static status = 409
  static code = 'E_MISSIONARY_NOT_APPROVABLE'
  static message = 'Esta conta está desativada e não pode ser aprovada.'
}
