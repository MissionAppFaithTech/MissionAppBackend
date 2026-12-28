import { authorizedTransaction } from '#services/auth/session/authorized_transaction'
import Missionary from '#models/missionary'
import type User from '#models/user'
import { omitUndefined } from '#utils/omit_undefined'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { ResolveMissionaryService } from './resolve_missionary_service.ts'

type UpdateMissionaryProfilePayload = {
  publicEmail?: string | null
  publicPhone?: string | null
  publicPhoneIsWhatsapp?: boolean
  donationMessage?: string | null
}

/**
 * Atualiza os dados públicos do perfil missionário.
 */
export class UpdateMissionaryProfileService {
  async execute(
    actor: User,
    payload: UpdateMissionaryProfilePayload,
    targetMissionaryId?: string
  ): Promise<Missionary> {
    const missionary = await new ResolveMissionaryService().execute(actor, targetMissionaryId)

    return authorizedTransaction(actor, async (trx) => {
      missionary.useTransaction(trx)
      await this.bumpDonationRevision(missionary, payload.donationMessage, trx)
      missionary.merge(
        omitUndefined({
          publicEmail: payload.publicEmail,
          publicPhone: payload.publicPhone,
          publicPhoneIsWhatsapp: payload.publicPhoneIsWhatsapp,
          donationMessage: payload.donationMessage,
        })
      )
      await missionary.save()
      return missionary
    })
  }

  /** A mensagem também aparece na área de doação: uma tela aberta lá fica desatualizada. */
  private async bumpDonationRevision(
    missionary: Missionary,
    donationMessage: string | null | undefined,
    trx: TransactionClientContract
  ): Promise<void> {
    if (donationMessage === undefined) return
    const locked = await Missionary.query({ client: trx })
      .where('id', missionary.id)
      .forUpdate()
      .firstOrFail()
    if (locked.donationMessage === donationMessage) return
    missionary.donationSettingsRevision = locked.donationSettingsRevision + 1
  }
}
