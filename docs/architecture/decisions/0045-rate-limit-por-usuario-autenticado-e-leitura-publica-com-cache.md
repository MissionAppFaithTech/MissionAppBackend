# ADR-0045: Rate Limit por Usuário Autenticado e Leitura Pública com Teto Alto por IP e Cache

- **Status:** 🟢 Aceito (os limites das seções 1, 2 e 4 foram substituídos pelo [ADR-0047](./0047-limites-de-producao-e-capacidade-de-senha.md); o cache da seção 3 continua, agora só nas rotas públicas, que ignoram tokens: a leitura logada tem rotas próprias, [ADR-0049](./0049-sessoes-de-uso-unico-com-escritor-isolado.md))
- **Data:** 2026-12-20
- **Proponentes:** Equipe MissionApp Backend

---

## Contexto e Problema

Os rate limits das leituras públicas eram por IP e baixos: 60/min no perfil público, na área de doação e no projeto de impacto ([ADR-0036](./0036-perfil-publico-anonimo-e-orcamento-de-rate-limit-do-servidor-do-bff.md)), e 20/min por catálogo ([ADR-0041](./0041-busca-e-deduplicacao-de-catalogos-com-coluna-normalizada-unaccent-e-pg-trgm.md)). As rotas autenticadas, fora seguir/curtir, não tinham limite nenhum.

Isso não combina com o público do app. Em cultos, congressos e eventos, centenas ou milhares de pessoas abrem o perfil do missionário na mesma rede (Wi-Fi da igreja, NAT da operadora) e saem pelo mesmo IP. Com 60/min por IP, a página pública passa a responder 429 justamente quando o missionário é apresentado. Pelo mesmo motivo, limitar usuários logados por IP faria um visitante esgotar o orçamento dos outros.

Ao mesmo tempo, abrir as leituras sem limite e sem cache deixa o banco exposto a scraping e a picos.

A questão central é: **como limitar o tráfego sem punir multidões atrás de um IP e sem deixar a infraestrutura desprotegida nas leituras públicas?**

## Decisão

Decisão do produto (2026-12-20), em quatro partes.

### 1. Usuário autenticado: limite por userId

Toda requisição com token válido em `/api/v1` passa pelo middleware `userRateLimit` (aplicado ao grupo inteiro) e conta na chave `rate_limit:user:<userId>`, com teto de **700 por minuto**. Nunca por IP: dois usuários na mesma rede não dividem orçamento, e o mesmo usuário em dois aparelhos divide. O teto cobre navegação, interações e o polling de 3 s do frontend enquanto as imagens processam.

O usuário vem do `silent_auth` global. Token inválido ou ausente cai nos limites anônimos de cada rota. O limite de seguir/curtir (120/min por usuário, [ADR-0044](./0044-contadores-de-engajamento-bufferizados-no-dragonfly.md)) continua, somado a este.

### 2. Anônimo em leituras públicas: teto alto por IP

| Rotas                                                                         | Origem                                          | Chave                                             | Limite       |
| ----------------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------- | ------------ |
| Perfil público, área de doação, `GET /impact-projects`, `GET /posts` e `/:id` | Anônimo (IP de `resolveClientIp`, ADR-0032)     | `rate_limit:public_profile:ip:<ip>`               | **1500/min** |
| Idem                                                                          | Servidor do BFF com segredo e sem IP de usuário | `rate_limit:public_profile:bff_server`            | **1500/min** |
| `GET /missionary-agencies`, `/faith-communities` e `/:id`                     | Anônimo                                         | `rate_limit:public_catalog:<catálogo>:ip:<ip>`    | **1500/min** |
| Idem                                                                          | Servidor do BFF com segredo e sem IP de usuário | `rate_limit:public_catalog:<catálogo>:bff_server` | **1500/min** |
| Todas as anteriores                                                           | Com token válido                                | `rate_limit:user:<userId>` (item 1)               | 700/min      |

O teto por IP serve só contra abuso e scraping pesado. O orçamento do servidor do BFF sobe de 600 para 1500/min. Ao exceder: 429, `Retry-After: 60` e o envelope do [ADR-0034](./0034-envelope-de-erro-unico-com-codigo.md).

### 3. Cache das leituras públicas

**(a) HTTP.** Os middlewares das leituras públicas (`publicProfileRateLimit`, `publicCatalogRateLimit`, via `handlePublicRead`) definem:

- resposta anônima de sucesso: `Cache-Control: public, max-age=30, stale-while-revalidate=60`;
- resposta com token: `Cache-Control: private, no-store`, porque pode trazer estado do leitor (`isLiked`, o dono vendo o próprio conteúdo ainda em aprovação);
- erro (404, 422, 429): `no-store`;
- sempre `Vary: Authorization`, para um cache compartilhado não trocar a resposta anônima pela logada.

**(b) Servidor.** `PublicReadCache` guarda no Dragonfly ([ADR-0007](./0007-adocao-do-dragonfly-como-cache-e-armazenamento-temporario.md)), pelo `CacheClient` que já existe, o corpo serializado das leituras **anônimas** de listagem e detalhe de projeto de impacto e de postagem, por 30 s. A chave leva uma versão do recurso (`public_read:<recurso>:version`); criar, editar ou remover pelo dono ou pelo admin incrementa a versão e invalida todas as respostas de uma vez, sem varrer chaves. As entradas antigas só expiram pelo TTL. Mudanças fora desses fluxos (aprovação ou desativação do missionário) e contadores de curtidas aparecem em até 30 s. Com o Dragonfly fora do ar, a leitura vai direto ao banco (fail-open). Nota (2026-12-20): as postagens, públicas desde o PR #199, usam o mesmo mecanismo (`PublicReadCache('posts')`, invalidado na escrita do dono ou do admin); o `likesCount` anônimo pode atrasar até 30 s, e o leitor logado (com `isLiked`) lê sempre do banco.

### 4. Rotas sensíveis continuam por IP

O cadastro de missionário (10/h por IP), a disponibilidade de username (20/min por IP) e o bloqueio de conta por tentativas de login (`LoginAttemptService`) não mudam, mesmo com usuário logado. Nenhum limite de rota sensível foi afrouxado.

## Justificativa

- **Redes compartilhadas deixam de ser um problema:** com o limite por userId, cada pessoa logada tem o próprio orçamento; o anônimo só esbarra no teto de 1500/min, que nenhuma igreja cheia atinge navegando.
- **A proteção da infraestrutura muda de lugar:** em vez de recusar visitantes, o cache HTTP e o cache no servidor absorvem a repetição; o banco recebe no máximo uma consulta por variante a cada 30 s nas leituras anônimas.
- **Sem dependência nova:** usa o `CacheClient` e o Dragonfly que já sustentam rate limits e contadores.
- **Escritas e rotas sensíveis continuam estritas**, onde o abuso custa caro (contas, catálogos, credenciais).

## Alternativas Consideradas

**1. Manter limites baixos por IP e só subir os números**

Um teto por IP que comporte uma igreja inteira deixa usuários logados sem limite útil e continua juntando pessoas diferentes no mesmo orçamento. Descartada.

**2. Limite por IP também para usuários logados**

Faria um usuário esgotar o orçamento dos outros na mesma rede, exatamente o problema a resolver. Descartada.

**3. Cache de resposta genérico por middleware (todas as rotas GET públicas)**

Teria que saber quais respostas dependem do leitor e como invalidar cada recurso. O cache explícito por recurso, com versão invalidada pelo service, é mais simples de raciocinar. Descartada por ora; o perfil público já tem o cache do Next ([ADR-0037](./0037-api-avisa-o-site-para-descartar-o-cache-do-perfil-publico.md)).

**4. Adotar Bentocache ou outro pacote de cache**

Exigiria dependência e configuração novas para algo que o `CacheClient` resolve com `get`, `set` e `incr`. Descartada.

## Consequências (Trade-offs)

### Positivas / Benefícios

- Eventos com muitos visitantes na mesma rede não recebem 429 nas páginas públicas.
- Usuários logados têm orçamento próprio e previsível, inclusive para o polling do upload.
- CDN, navegador e o cache no servidor reduzem a carga das leituras anônimas repetidas.

### Negativas / Riscos

- Um scraper anônimo pode fazer até 1500 consultas por minuto por IP. Mitigação: cache de 30 s (a maioria vira acerto de cache) e monitoramento dos 429 nas chaves `rate_limit:*:ip:*`.
- Leituras anônimas podem ficar até 30 s desatualizadas após aprovação ou desativação do missionário, e as curtidas, até 30 s atrás. O dono e o admin, logados, sempre leem do banco.
- Um token válido roubado tem 700/min. É o mesmo risco de qualquer sessão; a revogação do [ADR-0023](./0023-estrategia-de-autenticacao-jwt-hibrido-com-revogacao-via-dragonflydb.md) continua valendo.

## Referências

- [ADR-0036](./0036-perfil-publico-anonimo-e-orcamento-de-rate-limit-do-servidor-do-bff.md): perfil público e orçamento do servidor do BFF (seção de rate limit substituída por este ADR)
- [ADR-0041](./0041-busca-e-deduplicacao-de-catalogos-com-coluna-normalizada-unaccent-e-pg-trgm.md): busca de catálogos (cotas substituídas por este ADR)
- [ADR-0032](./0032-ip-do-usuario-repassado-pelo-bff-com-segredo-compartilhado.md): IP do usuário repassado pelo BFF
- [ADR-0034](./0034-envelope-de-erro-unico-com-codigo.md): envelope do 429
- [ADR-0044](./0044-contadores-de-engajamento-bufferizados-no-dragonfly.md): limite de seguir/curtir e contadores
