# ADR-0044: Contadores de Engajamento Bufferizados no Dragonfly com Flush em Lote e Reconciliação

- **Status:** 🟢 Aceito (o limite de seguir e curtir foi substituído pelo [ADR-0047](./0047-limites-de-producao-e-capacidade-de-senha.md))
- **Data:** 2026-12-19
- **Proponentes:** Equipe MissionApp Backend

---

## Contexto e Problema

As operações de engajamento social (`POST/DELETE /api/v1/users/:id/follow` e `POST/DELETE /api/v1/posts/:id/like`) exigem exibir contadores (`users.followers_count`, `users.following_count`, `posts.likes_count`) em perfis, postagens e feed sem executar `COUNT(*)` em leitura (ADR-0033) e sem serializar escritas concorrentes numa mesma linha quente do PostgreSQL em picos de acesso (NF 2.5).

Além disso:

- Um follow altera dois contadores simultaneamente (`followers_count` no alvo e `following_count` no ator); gravar esses dois deltas em chamadas separadas pode deixar estado parcial em caso de queda entre elas.
- Uma falha no `COMMIT` do PostgreSQL após a gravação de deltas no Dragonfly deixaria o contador inflado até a reconciliação diária se não houver compensação.
- O encerramento de conta de apoiador (`CloseAccountService.delete`) remove em cascata `followers` e `likes` — atualizar o PostgreSQL diretamente via `UPDATE` correria contra deltas ainda não aplicados no Dragonfly.
- As listas de seguidores e seguidos (`GET /users/:id/followers` e `GET /users/:id/following`) são restritas ao próprio titular ou a administradores (RF 10.6 e RF 11.6).

## Decisão

Adotar o modelo **relações transacionais no PostgreSQL + contadores eventualmente consistentes via buffer no DragonflyDB**, coordenados pelo `CounterBufferService` e pelo worker `node ace queue:counters-sync`:

1. **Escrita idempotente + batch Lua atômico + compensação de rollback.**
   - `FollowsService` e `PostLikesService` gravam a relação no PostgreSQL de forma idempotente (`INSERT … ON CONFLICT DO NOTHING RETURNING id` e `DELETE … RETURNING id`).
   - Somente quando `RETURNING` devolve linha (ou quando `CloseAccountService.delete` remove explicitamente `followers` e `likes` com `DELETE … RETURNING`), o service acumula os deltas no Dragonfly **dentro da transação e antes do commit** (`t_delta < t_commit`), em uma única chamada Lua atômica (`CacheClient.hincrbyBatch`, compatível com o modelo sharded do Dragonfly).
   - O helper `CounterBufferService.withCompensatedDeltas()` envolve a transação: se o Dragonfly falhar, a transação é desfeita (fail-closed); se a transação ou o `COMMIT` falhar depois de gravar os deltas, os deltas são compensados atomicamente (`-delta`).
   - O caminho de escrita nunca executa `UPDATE` em `users` nem em `posts`, eliminando contenção em linhas quentes (NF 2.5).

2. **Chaves no Dragonfly.**
   - Um par de hashes por alvo (`user_followers`, `user_following`, `post_likes`), com `field = entityId` e `value = delta`: `counter:pending:<alvo>` (novos incrementos) e `counter:processing:<alvo>` (lote sendo aplicado pelo flush). Apenas `CounterBufferService` conhece as chaves.

3. **Flush periódico (`queue:counters-sync`, a cada 10 s).**
   - Sob o lock distribuído `counter:sync:lock` (`SET NX EX` com token e liberação segura por Lua): para cada alvo, move atomicamente `pending` → `processing` via script Lua (somando sobre eventual resíduo de um flush interrompido), aplica no PostgreSQL em lotes de 500 linhas ordenadas por `id` com `UPDATE t SET col = GREATEST(t.col + v.delta, 0) FROM (VALUES …) v(id, delta)` e só apaga `processing` após o `COMMIT`.
   - Entrega **pelo menos uma vez** em falha rara entre `COMMIT` e `DEL` (janela de milissegundos), corrigida pela reconciliação.

4. **Reconciliação diária (`queue:counters-sync`, 04:30).**
   - Percorre cada tabela por keyset em blocos de 1.000 linhas sob o mesmo lock do flush.
   - Compara o contador persistido com `COUNT(*)` real na tabela de relação, pulando qualquer `id` que possua **qualquer entrada** (mesmo com soma líquida zero em voo) em `pending` ou `processing` (`CounterBufferService.dirtyIds`).
   - **Prova de ausência de corrida:** toda escrita grava o delta em `t_delta` antes do commit `t_commit` (`t_delta < t_commit`). A reconciliação conta em `s1` e lê `dirtyIds` em `s2 > s1`, sem flush concorrente (lock). Se `t_delta < s2`, o `id` está em `dirtyIds` e é pulado; se `t_delta > s2`, então `t_commit > s1`, logo o `COUNT(*)` não viu a escrita e o próximo flush aplicará o delta.

5. **Leitura com overlay fresco (fail-open).**
   - Leituras de perfil próprio (`/account/profile`), perfil público (`/public/missionaries/:username`), estado de follow (`/users/:id/follow`), postagens (`/posts`, `/posts/:id`) e feed (`/feed`) combinam o valor persistido com o overlay do Dragonfly: `max(banco + pending + processing, 0)`.
   - Após mutação, `FollowsService` e `PostLikesService` lêem primeiro o overlay no Dragonfly e depois recarregam o valor do banco, evitando subcontagem caso um flush termine entre as duas leituras.
   - Em erro do Dragonfly na leitura, o overlay degrada fail-open para o valor persistido no PostgreSQL.

6. **Privacidade, papéis e encerramento de conta.**
   - Apenas `MISSIONARY` e `SUPPORTER` podem seguir (`ADMIN` recebe `403 E_FOLLOW_FORBIDDEN`); apenas missionários públicos (`APPROVED`, `ACTIVE`, `deletedAt IS NULL`) podem ser seguidos (`404 E_USER_NOT_FOUND` nos demais casos); auto-follow responde `422 E_CANNOT_FOLLOW_SELF`.
   - `DELETE /users/:id/follow` aceita missionários desativados/suspensos/não aprovados para que ninguém fique preso seguindo um perfil indisponível.
   - `GET /users/:id/followers` e `GET /users/:id/following` são restritos ao titular (`actor.id === id`) ou `ADMIN` (`403 E_FOLLOW_FORBIDDEN`, RF 10.6 e RF 11.6).
   - `CloseAccountService.delete` (apoiador) remove `followers` e `likes` explicitamente com `DELETE … RETURNING` e envia deltas `-1` ao `CounterBufferService` dentro da mesma transação, garantindo consistência imediata e após o flush.

## Alternativas Consideradas

- **`UPDATE` direto no PostgreSQL ou trigger na mesma transação:** garante consistência imediata, mas trava a linha do perfil ou do post em cada clique, degradando p95 sob carga concorrente (NF 2.5). Descartado.
- **`COUNT(*)` em tempo de leitura:** custo proporcional à cardinalidade a cada renderização de perfil, post e feed. Descartado (ADR-0033).
- **Dragonfly como fonte da verdade do contador:** volátil em reinicialização de cache. No modelo adotado o PostgreSQL permanece fonte da verdade e o Dragonfly retém apenas deltas de poucos segundos. Descartado.
- **Ledger de lotes para entrega exatamente uma vez:** exige tabela adicional e escrita extra por lote para cobrir uma janela de milissegundos já sanada pela reconciliação diária. Descartado por custo/benefício.

## Consequências (Trade-offs)

### Positivas / Benefícios

- Escritas concorrentes no mesmo missionário ou postagem não contendem por lock de linha em `users`/`posts`.
- Resposta imediata da API já reflete o novo total via overlay do Dragonfly.
- Sem risco de drift por falha parcial em multi-chave (Lua atômico), por rollback do PostgreSQL (compensação automática) ou por encerramento de conta de apoiador.

### Negativas / Riscos

- Exige o worker `node ace queue:counters-sync` rodando em produção (ADR-0015/ADR-0017).
- Breve sobrecontagem (milissegundos) possível entre `COMMIT` do flush e `DEL` de `processing`, corrigida automaticamente após o `DEL` e na reconciliação diária.

## Referências

- [ADR-0007](./0007-adocao-do-dragonfly-como-cache-e-armazenamento-temporario.md): DragonflyDB para contadores e filas
- [ADR-0015](./0015-padrao-imagem-unica-multiplos-entrypoints-para-workers.md): worker `queue:counters-sync` como entrypoint adicional da imagem única
- [ADR-0033](./0033-paginacao-por-cursor-para-feeds-e-listas-incrementais.md): paginação por cursor e necessidade de contadores desnormalizados
- [ADR-0036](./0036-perfil-publico-anonimo-e-orcamento-de-rate-limit-do-servidor-do-bff.md) e [ADR-0037](./0037-api-avisa-o-site-para-descartar-o-cache-do-perfil-publico.md): perfil público cacheado com `id` opaco e atraso aceito de contadores
