/**
 * Resultado do encerramento de conta pelo próprio titular (RF 15.5):
 * missionário é desativado (exclusão lógica, reativável por administradores);
 * apoiador é excluído de fato.
 */
export enum AccountClosure {
  DEACTIVATED = 'DEACTIVATED',
  DELETED = 'DELETED',
}
