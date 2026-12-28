import { SESSION_ABSOLUTE_SECONDS, SESSION_IDLE_SECONDS } from '#constants/auth_session'

/**
 * Scripts do escritor das sessões (ADR-0049). Cada um roda inteiro ou não roda, só
 * com chaves declaradas e no relógio do próprio escritor.
 *
 * Registro da sessão, separado por `:`:
 * `geração, hash atual, hash anterior, última troca, início, teto, vínculo, contexto, titular, papel`.
 * Bloqueio da conta: `incidente:titular`, sem vencimento.
 */

/**
 * KEYS: sessão, bloqueio.
 * ARGV: hash inicial, início, vínculo, contexto, titular, papel.
 * Só a entrada cria uma chave, nunca com a conta bloqueada nem com um dado que a
 * renovação recusaria depois.
 */
export const CREATE_SESSION_SCRIPT = `
  local start = ARGV[2]:match('^%d+$') and tonumber(ARGV[2])
  if not start or not ARGV[6]:match('^[UMA]$') or #ARGV[4] ~= 36 or #ARGV[5] ~= 36
     or not ARGV[1]:match('^%x+$') or #ARGV[1] ~= 64
     or not ARGV[3]:match('^%x+$') or #ARGV[3] ~= 64 then return {'INVALID'} end
  if redis.call('GET', KEYS[2]) then return {'ACCOUNT_HELD'} end
  local idle = tostring(start + ${SESSION_IDLE_SECONDS})
  local cap = tostring(start + ${SESSION_ABSOLUTE_SECONDS})
  local value = table.concat(
    {'0', ARGV[1], '-', ARGV[2], ARGV[2], cap, ARGV[3], ARGV[4], ARGV[5], ARGV[6]}, ':')
  if not redis.call('SET', KEYS[1], value, 'NX', 'EXAT', idle) then return {'EXISTS'} end
  return {'CREATED', idle, cap}
`

/**
 * KEYS: sessão, bloqueio.
 * ARGV: geração, hash recebido, hash candidato, vínculo, contexto, titular, incidente, operação.
 * Troca o segredo (`ROTATE`) ou só confere (`CHECK`). Um segredo já usado bloqueia a
 * conta no mesmo passo.
 */
export const ROTATE_SESSION_SCRIPT = `
  local function digest(s)
    return s and #s == 64 and s:match('^[0-9a-f]+$')
  end
  local function uint(s)
    if not s or #s > 13 or not s:match('^%d+$') then return nil end
    if #s > 1 and s:sub(1, 1) == '0' then return nil end
    return tonumber(s)
  end
  local g, cur, nxt, bnd, ctx = uint(ARGV[1]), ARGV[2], ARGV[3], ARGV[4], ARGV[5]
  local sub, incident, op = ARGV[6], ARGV[7], ARGV[8]
  if op ~= 'ROTATE' and op ~= 'CHECK' then return {'INVALID'} end
  if not g or g >= 2147483647 or not digest(cur) or not digest(nxt)
     or not digest(bnd) or cur == nxt or not ctx or #ctx ~= 36
     or not sub or #sub ~= 36 or not incident or #incident ~= 36
     or not KEYS[2] or KEYS[1] == KEYS[2] then return {'INVALID'} end
  if redis.call('GET', KEYS[2]) then return {'ACCOUNT_HELD'} end
  local raw = redis.call('GET', KEYS[1])
  if not raw then return {'ENDED'} end
  local a, h, p, t, s, e, b, c, u, r = raw:match(
    '^(%d+):(%x+):([%x%-]+):(%d+):(%d+):(%d+):(%x+):([%x%-]+):([%x%-]+):([UMA])$')
  local live, last, start, cap = uint(a), uint(t), uint(s), uint(e)
  if not live or live >= 2147483647 or not last or not start or not cap
     or not digest(h) or not digest(b) or #c ~= 36 or #u ~= 36
     or cap - start ~= ${SESSION_ABSOLUTE_SECONDS} or last < start or last >= cap
     or (live == 0 and (p ~= '-' or last ~= start))
     or (live > 0 and (not digest(p) or p == h)) then return {'BAD_STATE'} end
  if bnd ~= b or ctx ~= c or sub ~= u then return {'UNBOUND'} end
  local now = tonumber(redis.call('TIME')[1])
  if now >= math.min(cap, last + ${SESSION_IDLE_SECONDS}) then return {'ENDED'} end
  if now < last then return {'BAD_STATE'} end
  if g == live and cur == h then
    if op == 'CHECK' then
      return {'CURRENT', e, tostring(math.min(cap, last + ${SESSION_IDLE_SECONDS})), a}
    end
    if nxt == p then return {'INVALID'} end
    local idle = tostring(math.min(cap, now + ${SESSION_IDLE_SECONDS}))
    local value = table.concat({tostring(g + 1), nxt, cur, tostring(now), s, e, b, c, u, r}, ':')
    if not redis.call('SET', KEYS[1], value, 'XX', 'EXAT', idle) then return {'ENDED'} end
    return {'ROTATED', u, r, e, tostring(g + 1), idle, tostring(now), s}
  end
  local reason = 'CONFLICT'
  if g == live - 1 and cur == p then reason = 'REUSED'
  elseif g < live - 1 then reason = 'STALE_CONTEXT' end
  if not redis.call('SET', KEYS[2], incident .. ':' .. sub, 'NX') then return {'ACCOUNT_HELD'} end
  return {reason, incident}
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
