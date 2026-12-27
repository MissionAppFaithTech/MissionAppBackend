import cache from '#services/shared/cache/cache'
import type { CacheClient } from '#services/shared/cache/cache_client'
import optionalCache from '#services/shared/cache/optional_cache'
import logger from '@adonisjs/core/services/logger'
import { createHash } from 'node:crypto'

const PUBLIC_READ_CACHE_TTL_SECONDS = 30

/**
 * Cache curto no Dragonfly para leituras **anônimas** de um recurso público
 * (ADR-0045). Guarda o corpo já serializado por variante (filtros, id) e
 * invalida tudo de uma vez trocando a versão do recurso, sem varrer chaves:
 * as entradas da versão antiga só expiram pelo TTL.
 *
 * Fail-open: com o cache fora do ar, a leitura vai direto ao banco, sem esperar
 * por ele (ADR-0047). Só a invalidação insiste, para não deixar a versão antiga
 * no ar por causa de uma queda curta.
 */
export class PublicReadCache {
  readonly #versionKey: string

  /**
   * @param resource Nome do recurso na chave (ex.: `impact_projects`).
   * @param ttlSeconds Validade de cada entrada; a desatualização máxima tolerada.
   * @param reads Cache das leituras; o padrão falha rápido.
   */
  constructor(
    private readonly resource: string,
    private readonly ttlSeconds = PUBLIC_READ_CACHE_TTL_SECONDS,
    private readonly reads?: CacheClient
  ) {
    this.#versionKey = `public_read:${resource}:version`
  }

  /**
   * Devolve a resposta em cache da variante ou calcula, guarda e devolve.
   * Erros de `compute` (404, validação) não são guardados.
   *
   * @param variant O que distingue a resposta (filtros, id); serializável em JSON.
   * @param compute Monta o corpo da resposta a partir do banco.
   * @returns O corpo, igual ao que `compute` devolveria.
   */
  async remember<T>(variant: unknown, compute: () => Promise<T>): Promise<T> {
    const key = await this.#keyFor(variant)
    const hit = await this.#read(key)
    if (hit !== null) return hit as T

    const value = await compute()
    await this.#write(key, value)

    return value
  }

  /**
   * Descarta todas as respostas em cache do recurso (escrita do dono ou admin).
   * Se o cache falhar, as entradas antigas valem até o TTL.
   */
  async invalidate(): Promise<void> {
    try {
      await cache.incr(this.#versionKey)
    } catch (error) {
      logger.warn({ err: error, resource: this.resource }, 'public read cache invalidation failed')
    }
  }

  // NOTE: resolvido no uso; as instâncias são criadas antes do boot terminar
  get #reads(): CacheClient {
    return this.reads ?? optionalCache
  }

  /** Chave da variante na versão atual; `null` se o cache estiver fora do ar. */
  async #keyFor(variant: unknown): Promise<string | null> {
    try {
      const version = (await this.#reads.get(this.#versionKey)) ?? '0'
      return `public_read:${this.resource}:v${version}:${this.#digest(variant)}`
    } catch (error) {
      logger.warn({ err: error, resource: this.resource }, 'public read cache unavailable')
      return null
    }
  }

  async #read(key: string | null): Promise<unknown> {
    if (!key) return null
    try {
      const hit = await this.#reads.get(key)
      return hit === null ? null : JSON.parse(hit)
    } catch (error) {
      logger.warn({ err: error, resource: this.resource }, 'public read cache unavailable')
      return null
    }
  }

  async #write(key: string | null, value: unknown): Promise<void> {
    if (!key) return
    try {
      await this.#reads.set(key, JSON.stringify(value), this.ttlSeconds)
    } catch (error) {
      logger.warn({ err: error, resource: this.resource }, 'public read cache write failed')
    }
  }

  #digest(variant: unknown): string {
    return createHash('sha256').update(JSON.stringify(variant)).digest('base64url')
  }
}
