/**
 * Senha nova já transformada em hash, pronta para gravar em
 * `users.password_hash`. É um objeto, e não uma string, para que o modelo
 * distinga com segurança um hash calculado aqui de um texto vindo da
 * requisição: nenhum corpo JSON produz uma instância desta classe.
 */
export class PreparedPassword {
  readonly #hash: string

  /** @param hash Hash calculado pelo servidor; nunca um valor recebido do cliente. */
  constructor(hash: string) {
    this.#hash = hash
  }

  /** O hash em PHC string format. */
  get hash(): string {
    return this.#hash
  }

  /**
   * Valor para atribuir a `passwordHash`. O tipo da coluna é `string`, mas o
   * hook do `AuthFinder` espera este objeto e grava o hash dele, sem recalcular.
   *
   * @example
   * user.passwordHash = prepared.asColumn()
   */
  asColumn(): string {
    return this as unknown as string
  }
}
