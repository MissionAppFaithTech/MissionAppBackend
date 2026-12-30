/** O que esta réplica encontrou nos serviços de que depende. */
export type ServiceChecks = {
  database: boolean
  /** Segundos desde que o Dragonfly principal iniciou; `null` se ele não responde. */
  mainDragonflyUptime: number | null
  kms: boolean
  sessionWriter: boolean
  recoveryKeys: boolean
}

/** Partes do sistema que podem parar separadamente. */
export type ServiceFunctions = {
  publicPages: boolean
  reading: boolean
  /** Tudo o que o navegador assina: publicar, alterar a conta, entrar, renovar. */
  signedOperations: boolean
  signIn: boolean
}

export type ServiceStatus = {
  /** A réplica deve continuar recebendo pedidos. */
  serves: boolean
  functions: ServiceFunctions
  /** Espera até reabrir o que é assinado, quando ela é conhecida. */
  reopensInSeconds?: number
}
