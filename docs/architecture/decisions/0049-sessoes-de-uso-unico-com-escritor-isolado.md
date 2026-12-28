# [ADR-0049]: Sessões com Renovação de Uso Único e Escritor Isolado

## Dados

- **Status:** 🟢 Aceito
- **Data:** 2026-12-28
- **Proponentes:** [@Amaro-peter](https://github.com/Amaro-peter)

---

## Contexto e Problema

Uma sessão precisa responder a três perguntas em momentos diferentes: quem faz o pedido, se a sessão ainda vale e se este segredo ainda pode renová-la. Hoje cada resposta passa por mais de um lugar: três consultas ao Dragonfly por pedido, o usuário carregado do PostgreSQL e uma janela de tolerância guardada em cache para a renovação.

Isso faz uma leitura comum depender do Dragonfly, cobra consultas que se repetem em toda página e deixa a renovação com duas fontes de verdade.

A questão central é: **onde fica cada decisão sobre a sessão, para que uma leitura comum seja barata, uma revogação valha na hora e um segredo de renovação só funcione uma vez?**

## Decisão

### 1. Uma fonte para cada pergunta

| Pergunta                            | Quem responde                                                   |
| ----------------------------------- | --------------------------------------------------------------- |
| Quem faz o pedido?                  | O access token (JWT) junto com a prova do navegador, em memória |
| A sessão, a conta e o papel valem?  | `auth_sessions` e `users`, no PostgreSQL                        |
| Este segredo ainda renova a sessão? | O **escritor**: um Dragonfly separado, num script atômico       |

O guard nunca pergunta ao Dragonfly se uma sessão foi revogada. A renovação normal nunca consulta o PostgreSQL.

### 2. Prazos, iguais para todos os papéis

| Prazo          | Valor      |
| -------------- | ---------- |
| Access token   | 90 minutos |
| Sessão sem uso | 7 dias     |
| Teto da sessão | 90 dias    |

O segundo do login é lido uma vez, no banco, e nunca muda. O vencimento do access token nunca passa do fim da sessão. Nenhum prazo tem tolerância.

### 3. Renovação de uso único

- O segredo tem 256 bits aleatórios, sem data nem identificador. O escritor guarda só o SHA-256 do atual e do anterior.
- Cada renovação troca o segredo e invalida o anterior no mesmo passo, **sem janela de tolerância**. Dois pedidos com o mesmo segredo dão um par novo a um só.
- Um segredo já usado, um pacote antigo ou um estado incoerente bloqueiam a conta no escritor e encerram **todas** as sessões dela, numa transação concluída antes da resposta 401. Uma conciliação periódica, que não depende de filas, conclui o que uma queda interromper.
- Sem o vínculo correto com o navegador o pedido é recusado, mas nada é bloqueado: conhecer um identificador não permite derrubar a conta de ninguém.
- Se o pedido saiu e a resposta não voltou, o resultado é incerto (503 `E_REFRESH_UNCERTAIN`) e o segredo nunca é reenviado.
- O incidente fica na auditoria. Não há aviso por e-mail, e só o navegador que o causou explica o motivo.

### 4. Vínculo com o navegador

Cada login cria uma prova aleatória num cookie próprio do site. O site envia à API o SHA-256 da prova; a API guarda e compara o SHA-256 desse resumo. Assim, nem o banco, nem o escritor, nem o JWT contêm algo que sirva de credencial.

### 5. Access token

HS256, com `kid`, `typ: at+jwt`, emissor, destinatário, sessão, contexto, vínculo, canal, papel e época do escritor. Nenhum dado pessoal. As chaves ficam em `JWT_KEYS_JSON`, com ao menos 32 bytes aleatórios cada. Todas verificam e só a ativa assina, o que permite trocá-las sem encerrar sessões.

### 6. Política de cada rota

Toda rota declara a sua, e um teste falha se alguma ficar sem:

| Política      | Uso                                    | Como decide                                                   |
| ------------- | -------------------------------------- | ------------------------------------------------------------- |
| `public`      | Conteúdo publicado                     | Ignora qualquer token                                         |
| `jwtLocal`    | `GET /feed` do apoiador                | Só o token e a prova                                          |
| `strictRead`  | Demais leituras privadas               | Uma consulta ao PostgreSQL                                    |
| `strictWrite` | Toda gravação privada                  | A mesma consulta, repetida sob trava na transação da gravação |
| `lifecycle`   | Entrada, renovação, saída, recuperação | Fluxo próprio                                                 |

Uma rota nova é estrita até que outra política seja justificada.

### 7. O escritor

Uma segunda instância do Dragonfly, sem disco, sem despejo de chaves, com senha própria e sem scripts com chaves não declaradas. Perder os dados dela só pede um novo login. Um snapshot antigo poderia reviver um segredo já usado, por isso não há nenhum.

`REFRESH_WRITER_EPOCH` identifica o estado atual do escritor e só muda quando esse estado se perde: os tokens e as sessões da época anterior deixam de valer.

### 8. Quando algo está fora do ar

| Fora do ar | O que para                                         | O que continua                               |
| ---------- | -------------------------------------------------- | -------------------------------------------- |
| Escritor   | Entrada, renovação, saída e mudança de senha       | Leituras e gravações com access token válido |
| PostgreSQL | Tudo que é privado (503 `E_AUTHORITY_UNAVAILABLE`) | Nada é decidido por cache ou só pelo token   |

## Justificativa

- **Leitura barata.** A leitura mais frequente não faz nenhuma consulta de autenticação. As demais fazem uma, no lugar de três ao Dragonfly mais o carregamento do usuário.
- **Revogação imediata onde importa.** Toda rota privada, menos o feed do apoiador, consulta a única fonte de revogação.
- **O feed do apoiador pode ler por até 90 minutos depois de uma revogação.** O [ADR-0023](./0023-estrategia-de-autenticacao-jwt-hibrido-com-revogacao-via-dragonflydb.md) exigia revogação imediata em tudo. Aqui a exceção é limitada a uma rota de leitura, com conteúdo já público, para quem tem o token **e** a prova do navegador. Outra rota com essa política exige uma nova revisão.
- **Uso único sem tolerância.** A tolerância existia porque duas abas podiam renovar juntas. O site passa a coordenar as abas, e a exceção deixa de ser necessária.
- **Isolamento.** O BullMQ exige `allow-undeclared-keys` e o cache pode despejar chaves. Nenhum dos dois serve para o estado que decide quem entra.

## Alternativas Consideradas

**1. Manter a janela de tolerância do ADR-0035**

Mais confortável em redes ruins, mas uma cópia do segredo usada dentro da janela não seria percebida.

**2. Guardar a geração da renovação no PostgreSQL**

Uma fonte a menos, mas cada renovação viraria uma escrita no banco principal, com disputa de linhas no pico de domingo.

**3. Usar o mesmo Dragonfly das filas, em outro banco lógico**

Menos infraestrutura, mas memória, configuração de scripts e despejo são da instância inteira, não de cada banco.

**4. Sessão com estado, sem JWT**

Revogação imediata em tudo, ao custo de uma consulta também nas leituras de maior volume.

## Consequências (Trade-offs)

### Positivas / Benefícios

- A API continua atendendo quem já entrou mesmo com o escritor ou o cache fora do ar.
- Uma cópia do segredo de renovação é percebida no segundo uso, por qualquer um dos lados.
- Uma troca de chave de assinatura não derruba sessões.

### Negativas / Riscos

- Uma resposta de renovação perdida numa rede ruim pede um novo login.
- Um cliente que reenvie o segredo encerra todas as sessões da conta. Por isso só um ponto do site renova, e ele nunca repete.
- Mais um serviço para operar, com cerca de 0,5 KB por sessão e limite de 256 MB no ambiente local.
- API e site precisam ser publicados juntos na troca.

Este ADR substitui o [ADR-0035](./0035-rotacao-idempotente-de-refresh-token-com-janela-de-tolerancia.md), o [ADR-0038](./0038-uma-sessao-por-aparelho.md) e as seções de tokens, revogação e prazos do ADR-0023, e complementa o [ADR-0007](./0007-adocao-do-dragonfly-como-cache-e-armazenamento-temporario.md). A substituição vale a partir da entrega que liga o novo motor às rotas; até lá, as sessões atuais seguem os ADRs anteriores.

## Referências

- [RFC 9700](https://www.rfc-editor.org/rfc/rfc9700): boas práticas de segurança do OAuth 2.0, incluindo a detecção de reuso na rotação de refresh tokens
- [RFC 9068](https://www.rfc-editor.org/rfc/rfc9068): formato `at+jwt` dos access tokens
- [Dragonfly: flags do servidor](https://www.dragonflydb.io/docs/managing-dragonfly/flags): snapshots, memória e scripts
- [PostgreSQL: travas de linha](https://www.postgresql.org/docs/current/explicit-locking.html): `FOR KEY SHARE` e `FOR UPDATE`
