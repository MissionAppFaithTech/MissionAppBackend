import { Exception } from '@adonisjs/core/exceptions'

export default class FollowForbiddenException extends Exception {
  static status = 403
  static code = 'E_FOLLOW_FORBIDDEN'

  constructor(message = 'Você não tem permissão para realizar esta operação') {
    super(message, {
      status: FollowForbiddenException.status,
      code: FollowForbiddenException.code,
    })
  }
}
