# Memória do Dragonfly

Com a memória cheia, o Dragonfly recusa escritas, e uma renovação de sessão ou um bloqueio de conta não
pode ser recusado ([ADR-0050](../architecture/decisions/0050-chave-do-navegador-e-recuperacao-da-renovacao.md)).
Cada servidor HTTP mede as duas instâncias a cada 5 s e age antes disso. Vale a mais cheia.

## Níveis

| Ocupação | Nível      | O que muda                                                                          |
| -------- | ---------- | ----------------------------------------------------------------------------------- |
| 70%      | `warning`  | Só o log                                                                            |
| 80%      | `postpone` | Fotos novas e missionários recém-aprovados esperam para ser processados e buscados  |
| 85%      | `slow`     | Também: menos lugares para entradas e cadastros                                     |
| 90%      | `paused`   | Também: entradas e cadastros respondem 503 `E_AUTH_BUSY`, antes de conferir a senha |

A partir de 80%, o nível só diminui depois de cinco minutos seguidos abaixo de 75%.

Nunca esperam: renovação, saída, bloqueio de conta, mudança de senha, retirada de um missionário da busca
e remoção de arquivos.

O que esperou fica no PostgreSQL. O servidor o devolve à fila quando a memória baixa e cada vez que sobe.

## Avisos no log

| `event`                      | Significado                                                               |
| ---------------------------- | ------------------------------------------------------------------------- |
| `memory_level_changed`       | O nível mudou: `from`, `to` e a ocupação em `ratio`                       |
| `memory_not_measured`        | A instância não respondeu ou não tem `--maxmemory`. Sai uma vez por queda |
| `postponed_jobs_not_resumed` | A retomada falhou; a próxima medida tenta de novo                         |

## O que fazer

1. Veja qual instância encheu: `INFO memory` em cada uma, comparando `used_memory` e `maxmemory`.
2. Na principal, confira se os workers estão no ar: uma fila parada só cresce.
3. No escritor das sessões, a ocupação acompanha o número de sessões abertas. Aumente `--maxmemory` e a
   memória do servidor; nunca ative o despejo de chaves.
