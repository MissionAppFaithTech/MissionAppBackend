import type { JtiReplayStore } from '#services/shared/crypto/security_envelope_service'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'

/**
 * Uso único dos formulários cifrados no PostgreSQL (ADR-0048). A chave primária
 * decide entre réplicas, e o registro sobrevive a um reinício do cache.
 */
export class EnvelopeUseStore implements JtiReplayStore {
  async consume(jtiHash: string, ttlSeconds: number): Promise<boolean> {
    // NOTE: conexão própria, fora da transação da operação: o formulário continua
    // usado mesmo que a operação seja desfeita
    const result = await db.rawQuery<{ rowCount: number }>(
      'INSERT INTO security_envelope_uses (jti_hash, expires_at) VALUES (?, ?) ON CONFLICT (jti_hash) DO NOTHING',
      [jtiHash, DateTime.now().plus({ seconds: ttlSeconds }).toSQL()]
    )
    return result.rowCount === 1
  }
}
