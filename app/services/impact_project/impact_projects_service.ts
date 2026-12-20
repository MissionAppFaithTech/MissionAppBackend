import { MediaAssetPurpose } from '#enums/media_asset/media_asset_purpose'
import { MissionaryStatus } from '#enums/missionary/missionary_status'
import { MembershipStatus } from '#enums/user/membership_status'
import { UserRole } from '#enums/user/user_role'
import MediaAssetsDiscarded from '#events/media_asset/media_assets_discarded'
import ImpactProjectAlreadyExistsException from '#exceptions/impact_project/impact_project_already_exists_exception'
import ImpactProjectForbiddenException from '#exceptions/impact_project/impact_project_forbidden_exception'
import ImpactProjectNotFoundException from '#exceptions/impact_project/impact_project_not_found_exception'
import MediaAssetNotAttachableException from '#exceptions/media_asset/media_asset_not_attachable_exception'
import ImpactProject from '#models/impact_project'
import Missionary from '#models/missionary'
import type User from '#models/user'
import { MediaAttachmentService } from '#services/media_asset/media_attachment_service'
import { ResolveMissionaryService } from '#services/missionary/resolve_missionary_service'
import { PublicReadCache } from '#services/shared/cache/public_read_cache'
import { paginateByCursor } from '#utils/cursor_pagination'
import { escapeLike } from '#utils/escape_like'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import type { ModelQueryBuilderContract } from '@adonisjs/lucid/types/model'

type ListImpactProjectsFilters = {
  search?: string
  missionaryId?: string
  /** Username do missionário dono, como na URL do perfil público. */
  username?: string
  cursor?: string
  limit?: number
}

type CreateImpactProjectPayload = {
  missionaryId?: string
  title: string
  description: string
  coverImageAssetId: string
  /** Link de embed (o validador já converte o link colado). */
  videoUrl?: string
}

type UpdateImpactProjectPayload = {
  title?: string
  description?: string
  coverImageAssetId?: string
  videoUrl?: string | null
}

/**
 * Respostas anônimas da listagem e do detalhe (ADR-0045): a escrita do dono ou
 * do admin invalida na hora; mudanças de visibilidade do missionário
 * (aprovação, desativação) aparecem em até 30 s.
 */
export const impactProjectsPublicCache = new PublicReadCache('impact_projects')

/**
 * Centraliza o CRUD de projetos de impacto — um por missionário — com
 * controle de autorização por dono e administrador e o ciclo de vida da
 * imagem de capa. O vídeo é só um link externo (RF 9.2).
 */
export class ImpactProjectsService {
  /**
   * @param filters Busca por título, missionário e cursor.
   * @param viewer Quem consulta; `null` para o visitante anônimo (leitura pública).
   */
  async list(filters: ListImpactProjectsFilters = {}, viewer: User | null = null) {
    const query = this.withMedia(this.visible(ImpactProject.query(), viewer))

    if (filters.search) {
      query.whereILike('title', `%${escapeLike(filters.search)}%`)
    }

    if (filters.missionaryId) {
      query.where('missionaryId', filters.missionaryId)
    }

    if (filters.username) {
      const { username } = filters
      query.whereHas('missionary', (missionary) =>
        missionary.whereHas('user', (user) => user.where('username', username))
      )
    }

    return paginateByCursor(query, {
      column: 'created_at',
      valueOf: (project) => project.createdAt.toISO()!,
      idOf: (project) => project.id,
      cursor: filters.cursor,
      limit: filters.limit,
    })
  }

  /**
   * @param id Id do projeto.
   * @param viewer Quem consulta; `null` para o visitante anônimo (leitura pública).
   */
  async show(id: string, viewer: User | null = null): Promise<ImpactProject> {
    const project = await this.withMedia(this.visible(ImpactProject.query(), viewer))
      .where('id', id)
      .first()
    if (!project) {
      throw new ImpactProjectNotFoundException('Projeto de impacto não encontrado')
    }

    return project
  }

  /**
   * Esconde o projeto de missionário com a conta desativada (exclusão lógica)
   * e, para quem não é admin nem o próprio missionário, o de quem não tem
   * perfil público — a mesma regra de `PublicMissionaryProfileService`: perfil
   * `APPROVED`, papel `MISSIONARY` e conta `ACTIVE`. Assim o dono vê o próprio
   * projeto antes da aprovação.
   */
  private visible(
    query: ModelQueryBuilderContract<typeof ImpactProject>,
    viewer: User | null = null
  ) {
    return query.whereHas('missionary', (missionary) => {
      missionary.whereHas('user', (user) => user.whereNull('deletedAt'))
      if (viewer?.role === UserRole.ADMIN) return

      missionary.where((visibility) => {
        visibility
          .where('status', MissionaryStatus.APPROVED)
          .whereHas('user', (user) =>
            user
              .where('role', UserRole.MISSIONARY)
              .where('membershipStatus', MembershipStatus.ACTIVE)
          )
        if (viewer) visibility.orWhere('userId', viewer.id)
      })
    })
  }

  async create(actor: User, payload: CreateImpactProjectPayload): Promise<ImpactProject> {
    const missionary = await new ResolveMissionaryService().execute(actor, payload.missionaryId)

    const project = await db.transaction(async (trx) => {
      // NOTE: serializa criações simultâneas do mesmo missionário — sem o lock,
      // as duas veriam "nenhum projeto" e a segunda cairia na unique constraint
      // em vez do 409 documentado
      await Missionary.query({ client: trx }).where('id', missionary.id).forUpdate().firstOrFail()

      const existing = await ImpactProject.query({ client: trx })
        .where('missionaryId', missionary.id)
        .first()

      if (existing) {
        throw new ImpactProjectAlreadyExistsException(
          'Missionário já possui um projeto de impacto cadastrado'
        )
      }

      await this.assertCoverAttachable(actor, trx, payload.coverImageAssetId)

      return ImpactProject.create(
        {
          missionaryId: missionary.id,
          title: payload.title,
          description: payload.description,
          coverImageAssetId: payload.coverImageAssetId,
          videoUrl: payload.videoUrl ?? null,
        },
        { client: trx }
      )
    })

    await impactProjectsPublicCache.invalidate()

    return this.show(project.id, actor)
  }

  async update(
    actor: User,
    id: string,
    payload: UpdateImpactProjectPayload
  ): Promise<ImpactProject> {
    const discarded = await db.transaction(async (trx) => {
      const project = await this.findForWrite(actor, id, trx)

      const coverChanged =
        payload.coverImageAssetId !== undefined &&
        payload.coverImageAssetId !== project.coverImageAssetId
      const previousCover = project.coverImageAssetId

      if (coverChanged) {
        await this.assertCoverAttachable(actor, trx, payload.coverImageAssetId!)
      }

      project.merge({
        title: payload.title,
        description: payload.description,
        coverImageAssetId: payload.coverImageAssetId,
        videoUrl: payload.videoUrl,
      })
      await project.save()

      // NOTE: a capa trocada só é descartada depois do commit
      return coverChanged ? [previousCover] : []
    })

    await impactProjectsPublicCache.invalidate()

    if (discarded.length > 0) {
      await MediaAssetsDiscarded.dispatch(discarded)
    }

    return this.show(id, actor)
  }

  async destroy(actor: User, id: string): Promise<void> {
    const discarded = await db.transaction(async (trx) => {
      const project = await this.findForWrite(actor, id, trx)

      await project.delete()

      return [project.coverImageAssetId]
    })

    await impactProjectsPublicCache.invalidate()
    await MediaAssetsDiscarded.dispatch(discarded)
  }

  /**
   * Trava o projeto para escrita e confere se `actor` pode alterá-lo.
   *
   * @throws {ImpactProjectNotFoundException} Projeto inexistente.
   */
  private async findForWrite(actor: User, id: string, trx: TransactionClientContract) {
    const project = await ImpactProject.query({ client: trx })
      .where('id', id)
      .preload('missionary')
      .forUpdate()
      .first()

    if (!project) {
      throw new ImpactProjectNotFoundException('Projeto de impacto não encontrado')
    }

    this.assertCanManage(actor, project.missionary.userId)

    return project
  }

  private withMedia(query: ModelQueryBuilderContract<typeof ImpactProject>) {
    return query.preload('coverImage')
  }

  /** A capa precisa ser imagem do próprio ator, com upload confirmado e livre. */
  private async assertCoverAttachable(
    actor: User,
    trx: TransactionClientContract,
    coverImageAssetId: string
  ): Promise<void> {
    await new MediaAttachmentService().assertAttachable(
      actor,
      [coverImageAssetId],
      MediaAssetPurpose.IMPACT_PROJECT_COVER,
      trx
    )

    const alreadyAttached = await ImpactProject.query({ client: trx })
      .where('coverImageAssetId', coverImageAssetId)
      .first()

    if (alreadyAttached) {
      throw new MediaAssetNotAttachableException('Arquivo já está vinculado a outro projeto')
    }
  }

  private assertCanManage(actor: User, ownerUserId: string): void {
    if (actor.role === UserRole.ADMIN) {
      return
    }

    if (ownerUserId !== actor.id) {
      throw new ImpactProjectForbiddenException(
        'Você não tem permissão para alterar este projeto de impacto'
      )
    }
  }
}
