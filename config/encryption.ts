import env from '#start/env'
import { defineConfig, drivers } from '@adonisjs/core/encryption'

function parsePreviousKeys(secret: { release(): string } | undefined): string[] {
  return (secret?.release() ?? '')
    .split(',')
    .map((key) => key.trim())
    .filter(Boolean)
}

const encryptionConfig = defineConfig({
  /**
   * Driver de encryption padrão usado pela aplicação.
   */
  default: 'gcm',

  list: {
    gcm: drivers.aes256gcm({
      /**
       * Chaves usadas para encryption/decryption.
       * A primeira chave criptografa, todas as chaves são testadas
       * para descriptografar.
       */
      keys: [env.get('APP_KEY')],

      /**
       * Identificador estável para este driver.
       */
      id: 'gcm',
    }),

    /**
     * Dados bancários do missionário (pix, agência, conta, titular). Chave
     * própria para que rotacionar o APP_KEY não torne esses dados ilegíveis.
     */
    financial: drivers.aes256gcm({
      keys: [
        env.get('FINANCIAL_DATA_ENCRYPTION_KEY'),
        ...parsePreviousKeys(env.get('FINANCIAL_DATA_ENCRYPTION_PREVIOUS_KEYS')),
      ],
      id: 'financial',
    }),

    /**
     * Dados pessoais confidenciais (email, telefone privado, documento de
     * identidade, CEP e bairro de atuação — ADR-0046). Isolado do APP_KEY e
     * da chave financeira.
     */
    pii: drivers.aes256gcm({
      keys: [
        env.get('PII_ENCRYPTION_KEY'),
        ...parsePreviousKeys(env.get('PII_ENCRYPTION_PREVIOUS_KEYS')),
      ],
      id: 'pii',
    }),
  },
})

export default encryptionConfig

/**
 * Inferência de tipos para a lista de encryptors configurados
 * na aplicação.
 */
declare module '@adonisjs/core/types' {
  export interface EncryptorsList extends InferEncryptors<typeof encryptionConfig> {}
}
