import {
  ACCESS_TTL_SECONDS,
  REFRESH_RECOVERY_MS,
  SESSION_ABSOLUTE_SECONDS,
  SESSION_IDLE_SECONDS,
} from '#constants/auth_session'

/**
 * Scripts do escritor das sessões (ADR-0049 e ADR-0050). Cada um roda inteiro ou não
 * roda, só com chaves declaradas e no relógio do próprio escritor.
 *
 * Registro da sessão, separado por `:`:
 * `geração, hash atual, hash anterior, última troca (ms), início, teto, vínculo, contexto,
 * titular, papel, chave do navegador, id e chave do último access, fim da reentrega (ms)`.
 * Bloqueio da conta: `incidente:titular`, sem vencimento.
 */

const FORMATS = `
  local function digest(s)
    return s and #s == 64 and s:match('^[0-9a-f]+$')
  end
  local function uint(s)
    if not s or #s > 13 or not s:match('^%d+$') then return nil end
    if #s > 1 and s:sub(1, 1) == '0' then return nil end
    return tonumber(s)
  end
`

/**
 * KEYS: sessão, bloqueio.
 * ARGV: hash inicial, início, vínculo, contexto, titular, papel, chave do navegador.
 * Só a entrada cria uma chave, nunca com a conta bloqueada nem com um dado que a
 * renovação recusaria depois.
 */
export const CREATE_SESSION_SCRIPT = `
  ${FORMATS}
  local start = uint(ARGV[2])
  if not start or not ARGV[6]:match('^[UMA]$') or #ARGV[4] ~= 36 or #ARGV[5] ~= 36
     or not digest(ARGV[1]) or not digest(ARGV[3]) or not digest(ARGV[7]) then
    return {'INVALID'}
  end
  if redis.call('GET', KEYS[2]) then return {'ACCOUNT_HELD'} end
  local idle = tostring(start + ${SESSION_IDLE_SECONDS})
  local cap = tostring(start + ${SESSION_ABSOLUTE_SECONDS})
  local value = table.concat({'0', ARGV[1], '-', ARGV[2] .. '000', ARGV[2], cap, ARGV[3],
    ARGV[4], ARGV[5], ARGV[6], ARGV[7], '-', '-', '0'}, ':')
  if not redis.call('SET', KEYS[1], value, 'NX', 'EXAT', idle) then return {'EXISTS'} end
  return {'CREATED', idle, cap}
`

/**
 * KEYS: sessão, bloqueio, cópia cifrada da troca que parte da geração recebida.
 * ARGV: operação, geração, hash recebido, vínculo, chave do navegador, contexto, titular,
 * antecedência aceita; e, para trocar: hash candidato, incidente, cópia cifrada, id e
 * chave do access.
 *
 * `CHECK` só diz em que estado o segredo está e nunca escreve. `RESUME` repete uma troca
 * cuja resposta se perdeu. `ROTATE` é a renovação comum, e a única em que um segredo
 * antigo bloqueia a conta. A troca da sessão é sempre a última escrita.
 */
export const RENEW_SESSION_SCRIPT = `
  ${FORMATS}
  local op, g, cur, bnd, jkt = ARGV[1], uint(ARGV[2]), ARGV[3], ARGV[4], ARGV[5]
  local ctx, sub, window = ARGV[6], ARGV[7], uint(ARGV[8])
  local nxt, incident, copy, jti, kid = ARGV[9], ARGV[10], ARGV[11], ARGV[12], ARGV[13]
  if op ~= 'CHECK' and op ~= 'RESUME' and op ~= 'ROTATE' then return {'INVALID'} end
  if not g or g >= 2147483647 or not digest(cur) or not digest(bnd) or not digest(jkt)
     or #ctx ~= 36 or #sub ~= 36 or not window or #KEYS ~= 3 or KEYS[1] == KEYS[2]
     or KEYS[1] == KEYS[3] or KEYS[2] == KEYS[3] then return {'INVALID'} end
  if op ~= 'CHECK' and (not digest(nxt) or nxt == cur or not incident or #incident ~= 36
     or not copy or #copy > 4096 or not copy:match('^[%w%._%-]+$') or not jti or #jti ~= 36
     or not kid or #kid > 32 or not kid:match('^[%w%._%-]+$')) then return {'INVALID'} end
  if redis.call('GET', KEYS[2]) then return {'ACCOUNT_HELD'} end
  local raw = redis.call('GET', KEYS[1])
  if not raw then return {'ENDED'} end
  local a, h, p, t, s, e, b, c, u, r, k, id, key, open = raw:match(
    '^(%d+):(%x+):([%x%-]+):(%d+):(%d+):(%d+):(%x+):([%x%-]+):([%x%-]+):([UMA]):(%x+)'
    .. ':([%x%-]+):([%w%._%-]+):(%d+)$')
  local live, changed, start, cap, limit = uint(a), uint(t), uint(s), uint(e), uint(open)
  if not live or live >= 2147483647 or not changed or not start or not cap or not limit
     or not digest(h) or not digest(b) or not digest(k) or #c ~= 36 or #u ~= 36
     or cap - start ~= ${SESSION_ABSOLUTE_SECONDS} then return {'BAD_STATE'} end
  local last = math.floor(changed / 1000)
  if last < start or last >= cap or (live == 0 and (p ~= '-' or last ~= start or limit ~= 0))
     or (live > 0 and (not digest(p) or p == h or #id ~= 36
     or limit > changed + ${REFRESH_RECOVERY_MS})) then return {'BAD_STATE'} end
  if bnd ~= b or jkt ~= k or ctx ~= c or sub ~= u then return {'UNBOUND'} end
  local clock = redis.call('TIME')
  local now = tonumber(clock[1])
  local ms = now * 1000 + math.floor(tonumber(clock[2]) / 1000)
  local idle = math.min(cap, last + ${SESSION_IDLE_SECONDS})
  if now >= idle then return {'ENDED'} end
  if now < last then return {'BAD_STATE'} end

  if g == live and cur == h then
    if op == 'CHECK' then return {'CURRENT'} end
    if now < math.min(idle, last + ${ACCESS_TTL_SECONDS}) - window then return {'EARLY'} end
    if nxt == p then return {'INVALID'} end
    local until_ms = string.format('%d', math.min(ms + ${REFRESH_RECOVERY_MS}, idle * 1000))
    local next_idle = string.format('%d', math.min(cap, now + ${SESSION_IDLE_SECONDS}))
    local next_g = string.format('%d', g + 1)
    local value = table.concat({next_g, nxt, cur, string.format('%d', ms), s, e, b, c, u, r, k,
      jti, kid, until_ms}, ':')
    if not redis.call('SET', KEYS[3], copy, 'PXAT', until_ms) then return {'BAD_STATE'} end
    if not redis.call('SET', KEYS[1], value, 'XX', 'EXAT', next_idle) then return {'ENDED'} end
    return {'ROTATED', u, r, e, next_g, next_idle, tostring(now), s}
  end

  local previous = g == live - 1 and cur == p
  if not previous and g >= live - 1 then return {'MISMATCH'} end
  if previous and ms < limit then
    local kept = redis.call('GET', KEYS[3])
    if op == 'CHECK' then return {kept and 'RECOVERABLE' or 'OLD_CHECK'} end
    if not kept then return {'UNRECOVERABLE'} end
    return {'RECOVERED', u, r, e, a, string.format('%d', idle), string.format('%d', last), s,
      kept, h, id, key}
  end
  if op == 'CHECK' then return {'OLD_CHECK'} end
  if op == 'RESUME' then return {'UNRECOVERABLE'} end
  if not redis.call('SET', KEYS[2], incident .. ':' .. sub, 'NX') then return {'ACCOUNT_HELD'} end
  return {previous and 'REUSED' or 'STALE_CONTEXT', incident}
`

/**
 * KEYS: bloqueio. ARGV: valor exato esperado.
 * Um bloqueio mais novo, de outro incidente, nunca é apagado.
 */
export const RELEASE_HOLD_SCRIPT = `
  local held = redis.call('GET', KEYS[1])
  if not held then return 'ABSENT' end
  if held ~= ARGV[1] then return 'OTHER' end
  redis.call('DEL', KEYS[1])
  return 'RELEASED'
`
