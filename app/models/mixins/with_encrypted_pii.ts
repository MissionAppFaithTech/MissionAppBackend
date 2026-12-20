import { getKmsEnvelopeCipher } from '#services/shared/crypto/kms/kms_factory'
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

const ENCRYPTED_VALUE_PATTERN = /^(kms:v1:|k:[0-9a-f]{8}:)/

type PiiModelInstance = InstanceType<typeof BaseModel> & {
  id: string
  [key: string]: unknown
}

type BlindIndexSetter<T> = (instance: T) => void

const stashedPlaintexts = new WeakMap<object, Map<string, string | null>>()

function isEncryptedValue(value: unknown): value is string {
  return typeof value === 'string' && ENCRYPTED_VALUE_PATTERN.test(value)
}

/**
 * Mixin Lucid profundo para criptografia transparente de campos PII em repouso
 * com KMS Envelope Encryption + AAD por linha/coluna (ADR-0045).
 *
 * - `@beforeSave`: garante `id` UUID v7, calcula blind indexes configurados,
 *   cifra campos sujos/em claro e guarda o texto plano em WeakMap temporário.
 * - `@afterSave`: restaura o texto plano na instância em memória e sincroniza
 *   `$original` para evitar recifragens indevidas em saves subsequentes.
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
          if (isEncryptedValue(current)) continue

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
        await Promise.all(instances.map((item) => EncryptedPiiModel.decryptInstance(item)))
      }

      @afterPaginate()
      static async decryptPiiAfterPaginate(instances: PiiModelInstance[]) {
        await Promise.all(instances.map((item) => EncryptedPiiModel.decryptInstance(item)))
      }

      private static async decryptInstance(instance: PiiModelInstance) {
        if (!instance.id) return
        const cipher = getKmsEnvelopeCipher()

        for (const field of options.fields) {
          const raw = instance[field]
          if (!isEncryptedValue(raw)) continue

          const plain = await cipher.open('pii', options.entity, instance.id, field, raw)
          instance[field] = plain
          instance.$original[field] = plain
        }
      }
    }

    return EncryptedPiiModel
  }
}
