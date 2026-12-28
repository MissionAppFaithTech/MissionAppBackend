import { ENVELOPE_USE_PURGE_BATCH } from '#constants/security_envelope'
import SecurityEnvelopeUse from '#models/security_envelope_use'
import { DateTime } from 'luxon'

/**
 * Remove, em lotes, os formulários cifrados cujo prazo já passou: o próprio
 * vencimento os recusa, e a linha não é mais necessária.
 *
 * @returns Quantos registros saíram.
 * @example
 * const purged = await purgeEnvelopeUses()
 */
export async function purgeEnvelopeUses(): Promise<number> {
  let purged = 0
  for (;;) {
    const expired = await SecurityEnvelopeUse.query()
      .select('jtiHash')
      .where('expiresAt', '<', DateTime.now().toSQL())
      .limit(ENVELOPE_USE_PURGE_BATCH)
    const hashes = expired.map(({ jtiHash }) => jtiHash)
    await SecurityEnvelopeUse.query().whereIn('jtiHash', hashes).delete()
    purged += hashes.length
    if (hashes.length < ENVELOPE_USE_PURGE_BATCH) return purged
  }
}
