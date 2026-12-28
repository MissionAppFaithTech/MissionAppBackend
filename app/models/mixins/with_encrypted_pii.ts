import { KmsEnvelopeCipher } from '#services/shared/crypto/kms/kms_envelope_cipher'
import { getKmsEnvelopeCipher } from '#services/shared/crypto/kms/kms_factory'
import { settleAll } from '#utils/settle_all'
import type { NormalizeConstructor } from '@adonisjs/core/types/helpers'
import {
  afterFetch,
  afterFind,
  afterPaginate,
  afterSave,
  BaseModel,
  beforeSave,
} from '@adonisjs/lucid/orm'
import { v7 as uuidv7 } from 'uuid'

// Tokens legados `k:<8hex>:<payload-adonis>` (payload AdonisJS GCM contém `.` e >= 32 chars)
const LEGACY_ADONIS_TOKEN_PATTERN = /^k:[0-9a-f]{8}:[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{8,}/

type PiiModelInstance = InstanceType<typeof BaseModel> & {
  id: string
  [key: string]: unknown
}

type BlindIndexSetter<T> = (instance: T) => void

const stashedPlaintexts = new WeakMap<object, Map<string, string | null>>()

function isStrictCiphertextToken(value: unknown): value is string {
  if (typeof value !== 'string') return false
  return KmsEnvelopeCipher.isStrictKmsToken(value) || LEGACY_ADONIS_TOKEN_PATTERN.test(value)
}

/**
 * Mixin Lucid profundo para criptografia transparente de campos PII em repouso
 * com KMS Envelope Encryption + AAD por linha/coluna (ADR-0046).
 *
 * - `@beforeSave`: garante `id` UUID v7, calcula blind indexes a partir do texto
 *   plano, cifra **todos** os campos sujos/em claro sem nunca confiar em prefixo
 *   do texto de entrada (impede ataque de prefix-spoofing DoS), e guarda o texto
 *   plano em WeakMap temporário.
 * - `@afterSave`: restaura o texto plano na instância em memória e sincroniza
 *   `$original` para evitar recifragens indevidas em saves subsequentes.
 * - `save()` sobrescrito com `try/finally`: se o INSERT/UPDATE falhar (ex.:
 *   violação UNIQUE ou erro de conexão), restaura imediatamente o texto plano
 *   em memória sem corromper o modelo com ciphertext.
 * - `@afterFind` / `@afterFetch` / `@afterPaginate`: decifra automaticamente
 *   para qualquer chamador da camada de aplicação (incl. preloads e `refresh()`).
 */
export function withEncryptedPii<const Fields extends readonly string[]>(options: {
  entity: string
  fields: Fields
  computeBlindIndexes?: BlindIndexSetter<PiiModelInstance>
}) {
  return <T extends NormalizeConstructor<typeof BaseModel>>(superclass: T) => {
    class EncryptedPiiModel extends superclass {
      async save() {
        try {
          return await super.save()
        } finally {
          EncryptedPiiModel.restorePiiOnFailure(this as unknown as PiiModelInstance)
        }
      }

      @beforeSave()
      static async encryptPiiBeforeSave(instance: PiiModelInstance) {
        if (!instance.id) {
          instance.id = uuidv7()
        }

        const cipher = getKmsEnvelopeCipher()
        const stash = new Map<string, string | null>()

        options.computeBlindIndexes?.(instance)

        for (const field of options.fields) {
          const current = instance[field]
          if (current === undefined || current === null) continue
          if (typeof current !== 'string') continue

          const isDirty = instance.$isLocal || Object.hasOwn(instance.$dirty, field)
          if (!isDirty) continue

          stash.set(field, current)
          instance[field] = await cipher.seal('pii', options.entity, instance.id, field, current)
        }

        if (stash.size > 0) {
          stashedPlaintexts.set(instance, stash)
        }
      }

      @afterSave()
      static restorePiiAfterSave(instance: PiiModelInstance) {
        const stash = stashedPlaintexts.get(instance)
        if (!stash) return
        stashedPlaintexts.delete(instance)

        for (const [field, plain] of stash.entries()) {
          instance[field] = plain
          instance.$original[field] = plain
        }
      }

      @afterFind()
      static async decryptPiiAfterFind(instance: PiiModelInstance) {
        await EncryptedPiiModel.decryptInstance(instance)
      }

      @afterFetch()
      static async decryptPiiAfterFetch(instances: PiiModelInstance[]) {
        await settleAll(instances.map((item) => EncryptedPiiModel.decryptInstance(item)))
      }

      @afterPaginate()
      static async decryptPiiAfterPaginate(instances: PiiModelInstance[]) {
        await settleAll(instances.map((item) => EncryptedPiiModel.decryptInstance(item)))
      }

      private static restorePiiOnFailure(instance: PiiModelInstance) {
        const stash = stashedPlaintexts.get(instance)
        if (!stash) return
        stashedPlaintexts.delete(instance)

        for (const [field, plain] of stash.entries()) {
          instance[field] = plain
        }
      }

      private static async decryptInstance(instance: PiiModelInstance) {
        if (!instance.id) return
        const cipher = getKmsEnvelopeCipher()

        for (const field of options.fields) {
          const raw = instance[field]
          if (!isStrictCiphertextToken(raw)) continue

          const plain = await cipher.open('pii', options.entity, instance.id, field, raw)
          instance[field] = plain
          instance.$original[field] = plain
        }
      }
    }

    return EncryptedPiiModel
  }
}
