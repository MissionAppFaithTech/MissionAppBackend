import env from '#start/env'

/**
 * Nome de um índice ou alias de busca com o prefixo do ambiente
 * (`ELASTIC_INDEX_PREFIX`). Todo acesso ao Elasticsearch passa por aqui: assim os
 * testes e o E2E usam o mesmo cluster local sem tocar nos índices de
 * desenvolvimento (ADR-0042).
 *
 * @param name Nome sem prefixo.
 * @returns Nome usado no Elasticsearch.
 * @example
 * searchIndexName('missionaries') // 'test_missionaries' nos testes
 */
export function searchIndexName(name: string): string {
  return `${env.get('ELASTIC_INDEX_PREFIX') ?? ''}${name}`
}
