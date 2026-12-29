/**
 * Como uma rota decide quem pode usá-la (ADR-0049 e ADR-0050):
 *
 * - `public`: conteúdo publicado; ignora qualquer token.
 * - `jwtLocal`: só o token e a prova do navegador, para o feed do apoiador.
 * - `strictRead`: leitura privada, confirmada no PostgreSQL.
 * - `strictWrite`: gravação privada; confirmada de novo na própria transação.
 * - `signedWrite`: como `strictWrite`, e só com o pedido assinado pelo navegador da sessão.
 * - `lifecycle`: cadastro de missionário e recuperação de senha, ainda sem sessão.
 * - `signedLifecycle`: entrada, renovação e saída, assinadas pelo navegador.
 */
export type AccessPolicy =
  | 'public'
  | 'jwtLocal'
  | 'strictRead'
  | 'strictWrite'
  | 'signedWrite'
  | 'lifecycle'
  | 'signedLifecycle'
