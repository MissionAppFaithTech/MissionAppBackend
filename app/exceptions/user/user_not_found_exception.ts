import { Exception } from '@adonisjs/core/exceptions'

export default class UserNotFoundException extends Exception {
  static status = 404
  static code = 'E_USER_NOT_FOUND'

  constructor(message = 'Usuário não encontrado') {
    super(message, { status: UserNotFoundException.status, code: UserNotFoundException.code })
  }
}
