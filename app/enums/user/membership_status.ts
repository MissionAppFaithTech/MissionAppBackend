export enum MembershipStatus {
  /** Reservado para a verificação de e-mail (RF 3.2); nenhuma conta nasce assim hoje. */
  PENDING_EMAIL = 'PENDING_EMAIL',
  PENDING_APPROVAL = 'PENDING_APPROVAL',
  ACTIVE = 'ACTIVE',
  INACTIVE = 'INACTIVE',
}
