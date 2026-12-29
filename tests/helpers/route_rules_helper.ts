import type { AccessPolicy } from '#types/http/access_policy'
import type { UnsealPiiEnvelopeOptions } from '#middleware/unseal_pii_envelope_middleware'
import router from '@adonisjs/core/services/router'

type DeclaredRoute = {
  pattern: string
  methods: string[]
  name?: string
  /** Políticas de acesso declaradas; o esperado é exatamente uma. */
  policies: AccessPolicy[]
  /** Como a rota abre o formulário cifrado, se abre. */
  envelope?: UnsealPiiEnvelopeOptions
}

type NamedMiddleware = { name?: unknown; args?: unknown }

/** Rotas registradas, com as regras que cada uma declara. */
export function declaredRoutes(): DeclaredRoute[] {
  return Object.values(router.toJSON())
    .flat()
    .map(({ pattern, methods, name, middleware }) => {
      const named = [...middleware.all()].flatMap((entry) =>
        typeof entry === 'object' && 'name' in entry ? [entry as NamedMiddleware] : []
      )
      const argsOf = (middlewareName: string) =>
        named.filter((entry) => entry.name === middlewareName).map(({ args }) => args)
      return {
        pattern,
        methods,
        name,
        policies: argsOf('access') as AccessPolicy[],
        envelope: argsOf('unsealPiiEnvelope')[0] as UnsealPiiEnvelopeOptions | undefined,
      }
    })
}

const matches = (pattern: string, path: string) => {
  const [expected, actual] = [pattern, path].map((value) => value.split('/').filter(Boolean))
  return (
    expected.length === actual.length &&
    expected.every((segment, index) => segment.startsWith(':') || segment === actual[index])
  )
}

/** A rota que atenderia este pedido; as fixas vêm antes das que têm parâmetro. */
export function routeFor(method: string, path: string): DeclaredRoute | undefined {
  const candidates = declaredRoutes().filter(
    (route) => route.methods.includes(method) && matches(route.pattern, path)
  )
  return candidates.find(({ pattern }) => !pattern.includes(':')) ?? candidates[0]
}
