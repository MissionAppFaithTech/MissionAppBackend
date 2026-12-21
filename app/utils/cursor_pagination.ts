import {
  CURSOR_MAX_LENGTH,
  CURSOR_PAGE_DEFAULT_LIMIT,
  CURSOR_PAGE_MAX_LIMIT,
} from '#constants/pagination'
import InvalidCursorException from '#exceptions/shared/invalid_cursor_exception'
import { DateTime } from 'luxon'
import { validate as isUuid, version as uuidVersion } from 'uuid'

/**
 * Posição de um item na ordenação `(coluna, id) DESC` (ADR-0033): `v` é o valor
 * da coluna de ordenação e `id` desempata itens com o mesmo valor (UUID v7).
 */
type Cursor = { v: string; id: string }

/** Uma página de itens e o cursor da próxima (ou `null` na última). */
type CursorPage<T> = { items: T[]; nextCursor: string | null; hasMore: boolean }

/** Bloco `meta` das respostas paginadas por cursor. */
type CursorPageMeta = { nextCursor: string | null; hasMore: boolean }

/**
 * Query builder mínimo usado pela paginação — qualquer `ModelQueryBuilder` do
 * Lucid serve, sem acoplar a um model.
 */
type CursorQuery<Row> = {
  whereRaw(sql: string, bindings: unknown[]): unknown
  orderBy(column: string, direction: 'desc'): unknown
  limit(limit: number): unknown
  exec(): Promise<Row[]>
}

type PageFilters = { cursor?: string | null; limit?: number }
type CreatedRow = { createdAt: DateTime; id: string }
type CursorOrder<Row> = {
  column: string
  idColumn: string
  position: (row: Row) => Cursor
}

const creationOrder: CursorOrder<CreatedRow> = {
  column: 'created_at',
  idColumn: 'id',
  position: (row) => ({ v: row.createdAt.toISO()!, id: row.id }),
}

/**
 * Codifica um cursor como base64url de JSON — opaco para o cliente.
 *
 * @param cursor Posição do último item entregue.
 * @returns Cursor opaco para `meta.nextCursor`.
 * @example
 * encodeCursor({ v: post.createdAt.toISO()!, id: post.id })
 */
export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify({ v: cursor.v, id: cursor.id })).toString('base64url')
}

function isTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const format =
    /^[1-9]\d{3}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/
  return format.test(value) && DateTime.fromISO(value).isValid
}

function isPrimaryId(value: unknown): value is string {
  return typeof value === 'string' && isUuid(value) && uuidVersion(value) === 7
}

function parsePosition(raw: string): Partial<Record<keyof Cursor, unknown>> {
  if (raw.length > CURSOR_MAX_LENGTH) throw new InvalidCursorException()
  // NOTE: Buffer ignora caracteres inválidos e aceita também o alfabeto base64 comum.
  const bytes = Buffer.from(raw, 'base64url')
  if (bytes.toString('base64url') !== raw) throw new InvalidCursorException()

  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes))
  } catch {
    throw new InvalidCursorException()
  }

  if (!parsed || typeof parsed !== 'object') throw new InvalidCursorException()
  return parsed
}

/**
 * Decodifica um cursor recebido do cliente.
 *
 * @param raw Cursor opaco recebido em `?cursor=`.
 * @returns A posição `{ v, id }`.
 * @throws {InvalidCursorException} Posição sem data ISO válida ou UUID v7.
 * @example
 * const { v, id } = decodeCursor(request.qs().cursor)
 */
export function decodeCursor(raw: string): Cursor {
  const { v, id } = parsePosition(raw)
  if (!isTimestamp(v) || !isPrimaryId(id)) throw new InvalidCursorException()
  return { v, id }
}

/**
 * Limite efetivo de uma página: padrão 20, nunca acima do teto do NF 2.3.
 */
export function resolveLimit(limit?: number): number {
  if (!limit || limit < 1) return CURSOR_PAGE_DEFAULT_LIMIT
  return Math.min(Math.floor(limit), CURSOR_PAGE_MAX_LIMIT)
}

/**
 * Pagina uma consulta por keyset `(coluna, id) DESC` (ADR-0033). Busca
 * `limit + 1` linhas para saber se há próxima página sem `COUNT(*)`.
 *
 * @param query Query já filtrada (ex.: posts de um missionário), sem `orderBy`/`limit`.
 * @param filters Cursor recebido e limite da página.
 * @param order Colunas e posição do último item quando a ordenação pertence a outra tabela.
 * @returns Itens da página, próxima posição e indicação de continuação.
 * @throws {InvalidCursorException} Cursor malformado.
 * @example
 * const page = await paginateByCursor(Post.query().where('missionaryId', id), { cursor, limit })
 */
export async function paginateByCursor<Row extends CreatedRow>(
  query: CursorQuery<Row>,
  filters: PageFilters,
  order: CursorOrder<Row> = creationOrder
): Promise<CursorPage<Row>> {
  const limit = resolveLimit(filters.limit)

  if (typeof filters.cursor === 'string') {
    const { v, id } = decodeCursor(filters.cursor)
    query.whereRaw('(??, ??) < (?, ?)', [order.column, order.idColumn, v, id])
  }
  query.orderBy(order.column, 'desc')
  query.orderBy(order.idColumn, 'desc')
  query.limit(limit + 1)

  const rows = await query.exec()
  const hasMore = rows.length > limit
  const items = hasMore ? rows.slice(0, limit) : rows
  const last = items.at(-1)
  const nextCursor = hasMore && last ? encodeCursor(order.position(last)) : null

  return { items, nextCursor, hasMore }
}

/**
 * Bloco `meta` de uma página por cursor.
 */
export function cursorPageMeta(page: CursorPage<unknown>): CursorPageMeta {
  return { nextCursor: page.nextCursor, hasMore: page.hasMore }
}

/**
 * Monta a resposta paginada por cursor no envelope da API:
 * `{ data: { <chave>: [...] }, meta: { nextCursor, hasMore } }`.
 *
 * @param serialize `ctx.serialize` (embrulha em `{ data }`).
 * @param key Nome da coleção (ex.: `posts`).
 * @param transformed Itens já transformados (ex.: `PostTransformer.transform(page.items)`).
 * @param page Página retornada por {@link paginateByCursor}.
 * @example
 * return serializeCursorPage(serialize, 'posts', PostTransformer.transform(page.items), page)
 */
export async function serializeCursorPage(
  serialize: (data: Record<string, unknown>) => unknown,
  key: string,
  transformed: unknown,
  page: CursorPage<unknown>
): Promise<Record<string, unknown>> {
  const body = (await serialize({ [key]: transformed })) as Record<string, unknown>
  return { ...body, meta: cursorPageMeta(page) }
}
