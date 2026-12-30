# Quedas, sessões e troca de chaves

O que muda para as pessoas em cada queda está no
[ADR-0051](../architecture/decisions/0051-funcionamento-durante-quedas-e-retomada.md). Este guia diz o que
fazer.

## Avisos por e-mail

O Alertmanager envia um e-mail quando algo precisa de alguém, um lembrete a cada 4 horas e um quando acaba
([ADR-0055](../architecture/decisions/0055-medidas-e-avisos-por-email.md)). O e-mail diz o que fazer e qual guia seguir.
As regras estão em `infra/monitoring/alerts.yml`. Para calar um aviso durante uma manutenção:

```bash
docker compose exec alertmanager amtool silence add alertname=PostgresForaDoAr --duration=1h --comment="manutenção" \
  --alertmanager.url=http://localhost:9093
```

## Avisos no log

Os que têm `alert: true` pedem uma ação. O campo `service` é `main` (Dragonfly principal) ou `sessionWriter`.

| `event`                    | `alert` | Significado                                               | O que fazer                                                                   |
| -------------------------- | ------- | --------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `service_down`             |         | Três falhas em 5 s                                        | Espere: a maioria volta sozinha                                               |
| `service_still_down`       | sim     | Fora do ar há 10 s                                        | Veja o container e a rede                                                     |
| `service_back`             |         | Voltou; `downForMs` diz quanto durou                      | Nada                                                                          |
| `service_restarted`        | sim     | O processo reiniciou                                      | Descubra por quê. No escritor, siga "O escritor perdeu os dados"              |
| `service_lost_keys`        | sim     | Chaves descartadas por falta de memória                   | [Memória do Dragonfly](./dragonfly-memory.md); o despejo deve estar desligado |
| `service_refused_writes`   | sim     | Escritas recusadas por falta de memória                   | [Memória do Dragonfly](./dragonfly-memory.md)                                 |
| `service_slow`             | sim     | Mais de 100 ms por conferência há 1 min                   | Veja CPU e rede                                                               |
| `account_lock_unconfirmed` | sim     | Conta bloqueada sem confirmação do banco há mais de 1 min | Veja o PostgreSQL; o servidor tenta de novo a cada 15 s                       |
| `service_measures`         |         | Medidas do último minuto                                  | Serve para gráficos                                                           |

`service_measures` traz memória, conexões e tempo de resposta de cada instância, chaves do escritor
(`sessions`), contas bloqueadas, atraso do e-mail de segurança mais antigo e, em `counts`:

- `renewal.<resultado>`: `rotated`, `recovered` (a resposta tinha se perdido), `uncertain` (o escritor não
  confirmou), `incident`, `ended`, `early`, `held`, `unrecoverable`;
- `http.<política>.<status>`: respostas 401, 409, 429 e 503 pela política da rota.

## O Dragonfly principal reiniciou

Nada a fazer. `/health/ready` mostra `signedOperations: down` e `reopensInSeconds` até completar 65 s no ar.

## O escritor perdeu os dados

Acontece sempre que ele reinicia. Quem está dentro continua até o acesso vencer (no máximo 90 minutos) e então
entra de novo. Para encerrar todas as sessões agora, de uma vez:

1. Troque `REFRESH_WRITER_EPOCH` por um valor nunca usado (ex.: `prod-1` → `prod-2`) e publique em todas as
   réplicas. As sessões antigas são recusadas a partir daí.
2. Registre o fim delas, com o valor **antigo**:

   ```bash
   node ace sessions:end-epoch --epoch=prod-1
   ```

   O comando recusa a época em uso e pode ser repetido.

Só apontou para outra instância? Faça o mesmo: nunca volte para dados antigos do escritor. Um segredo de
renovação já usado voltaria a valer.

## Trocar uma chave

Sempre em três publicações, para nenhuma réplica encontrar algo que ainda não sabe abrir:

1. Inclua a chave nova no JSON, com um `kid` nunca usado. A ativa continua sendo a antiga.
2. Troque o `kid` ativo.
3. Depois da espera, retire a antiga.

| Chaves                                                      | Onde | Espera entre 2 e 3                                 |
| ----------------------------------------------------------- | ---- | -------------------------------------------------- |
| `JWT_KEYS_JSON`, `JWT_ACTIVE_KID`                           | API  | 90 minutos                                         |
| `REFRESH_RECOVERY_KEYS_JSON`, `REFRESH_RECOVERY_ACTIVE_KID` | API  | 1 minuto                                           |
| `SESSION_COOKIE_KEYS_JSON`, `SESSION_COOKIE_ACTIVE_KID`     | Site | 7 dias; antes disso, quem não voltou entra de novo |
| `SESSION_ACTION_KEYS_JSON`, `SESSION_ACTION_ACTIVE_KID`     | Site | 2 minutos                                          |

Se a chave vazou, não espere: retire a antiga e troque também `REFRESH_WRITER_EPOCH`. Todos entram de novo.
