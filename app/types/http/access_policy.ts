/**
 * Como uma rota decide quem pode usá-la (ADR-0049):
 *
 * - `public`: conteúdo publicado; ignora qualquer token.
 * - `jwtLocal`: só o token e a prova do navegador, para o feed do apoiador.
 * - `strictRead`: leitura privada, confirmada no PostgreSQL.
 * - `strictWrite`: gravação privada; confirmada de novo na própria transação.
 * - `lifecycle`: entrada, renovação, saída e recuperação, com regras próprias.
 */
export type AccessPolicy = 'public' | 'jwtLocal' | 'strictRead' | 'strictWrite' | 'lifecycle'
