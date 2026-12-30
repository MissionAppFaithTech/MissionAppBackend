# [ADR-0051]: Funcionamento Durante Quedas e Retomada

## Dados

- **Status:** 🟢 Aceito
- **Data:** 2026-12-30
- **Proponentes:** [@Amaro-peter](https://github.com/Amaro-peter)

---

## Contexto e Problema

A API usa duas instâncias do Dragonfly. A principal guarda limites, contadores, filas e os números de uso único dos pedidos assinados. A outra, o escritor, guarda qual renovação de cada sessão ainda vale ([ADR-0049](./0049-sessoes-de-uso-unico-com-escritor-isolado.md)).

Elas podem cair, e até aqui:

- sem a principal, `/health/ready` respondia 503 em **todas** as réplicas, o que tiraria do ar até as páginas públicas;
- curtir e seguir falhavam junto, porque o contador é gravado lá;
- ninguém era avisado, e nada voltava sozinho.

A questão central é: **o que continua funcionando em cada queda, e como voltar sem aceitar de novo um pedido já usado?**

## Decisão

### 1. O que para em cada queda

| Fora do ar          | Para                                                                    | Continua                                   |
| ------------------- | ----------------------------------------------------------------------- | ------------------------------------------ |
| Dragonfly principal | Tudo o que o navegador assina: entrar, renovar, publicar, mudar a conta | Páginas públicas, leituras, curtir, seguir |
| Escritor            | Entrar, renovar e encerrar sessões                                      | Todo o resto, com o acesso ainda válido    |
| PostgreSQL ou KMS   | Tudo nesta API                                                          | O que o site já tem em cache               |

`GET /health/ready` responde o estado de cada função (`publicPages`, `reading`, `signedOperations`, `signIn`). Só responde 503 quando a réplica não serviria para nada.

### 2. Curtir e seguir sem o Dragonfly

- O delta do contador vai direto para o banco, na mesma transação da curtida. Isto substitui a falha proposital do [ADR-0044](./0044-contadores-de-engajamento-bufferizados-no-dragonfly.md), que continua valendo com o Dragonfly no ar.
- As linhas são bloqueadas sempre na ordem do id: duas pessoas que se seguem ao mesmo tempo não travam uma à outra.
- Cada réplica aplica na memória o limite normal de cada pessoa. O de um endereço continua em 10%, porque ele se espalha por todas as réplicas. Isto substitui, para pessoas e sessões, os 10% do [ADR-0047](./0047-limites-de-producao-e-capacidade-de-senha.md).

### 3. PostgreSQL travado

- Um banco parado recusa na hora. Um banco travado aceita a consulta e não responde. Por isso cada consulta de um pedido HTTP desiste em **10 segundos** (`DB_QUERY_TIMEOUT_MS`), e a pessoa pode tentar de novo. No meio de uma transação, desfazê-la também espera: o pedido pode levar até o dobro.
- O PostgreSQL cancela a consulta no mesmo prazo, para ela não terminar depois de recusada.
- Uma conexão só volta a ser usada se já respondeu tudo e não tem transação aberta. Se a rede volta, a que travou pode acordar com a transação de outro pedido, e é descartada.
- Um worker desiste em 60 segundos (`DB_WORKER_QUERY_TIMEOUT_MS`) e o job é tentado de novo. Migrations e comandos têm 15 minutos (`DB_COMMAND_QUERY_TIMEOUT_MS`), porque criar um índice numa tabela grande demora.

### 4. A volta

- Depois de reiniciar, a instância principal não sabe quais pedidos assinados já foram usados. O que é assinado espera até ela completar **65 segundos** no ar: os 60 da validade desses números e 5 de diferença entre relógios.
- A espera é calculada pelo tempo de atividade que o próprio Dragonfly informa. Réplica nenhuma precisa lembrar de nada, e uma recém-iniciada chega à mesma conclusão. Se só a rede caiu, a volta é imediata.
- Um snapshot restaurado não conta: ele é mais antigo que o último pedido.
- O escritor não tem disco. Se reiniciar, as sessões não podem mais ser renovadas, e cada pessoa entra de novo quando o acesso dela vencer. Trocar `REFRESH_WRITER_EPOCH` encerra todas na hora, e `sessions:end-epoch` registra esse fim no banco.
- As duas instâncias reiniciam sozinhas.

### 5. Acompanhamento

- Cada servidor confere as duas a cada 2 segundos, gravando e lendo de verdade. Três falhas em 5 segundos são uma queda; três respostas seguidas são a volta.
- O log recebe os avisos (com `alert: true` quando alguém precisa agir) e, a cada minuto, as medidas. Nenhum dado de pessoa aparece neles.

## Justificativa

- **Uma queda comum a todas as réplicas não se resolve tirando réplicas do ar.**
- **O tempo de atividade é a prova mais simples de um reinício.** Um marcador gravado por nós poderia voltar num snapshot.
- **O monitor só observa.** Quem recusa um pedido confere o serviço na hora, então um aviso atrasado nunca autoriza nada.

## Alternativas Consideradas

**1. Réplica do Dragonfly com troca automática**

Descartada por enquanto: a cópia pode estar atrasada, e um pedido já usado seria aceito de novo.

**2. Deixar o contador para a reconciliação diária**

Descartada: quem curtisse veria o número parado até o dia seguinte.

**3. Guardar os números de uso único também no PostgreSQL**

Descartada: seria uma escrita no banco a cada pedido assinado, o ano inteiro, para cobrir minutos de queda.

## Consequências (Trade-offs)

### Positivas / Benefícios

- Uma queda do Dragonfly deixa de derrubar o site inteiro.
- Alguém fica sabendo dela em 10 segundos.

### Negativas / Riscos

- Numa queda, a linha do contador de um perfil muito popular fica disputada, e curtir pode demorar mais.
- Se o Dragonfly somou e a resposta se perdeu, a curtida conta duas vezes até a reconciliação da madrugada.
- Com várias réplicas, uma pessoa pode somar o limite de cada uma enquanto a queda durar.
- Subir um ambiente do zero faz as entradas esperarem 65 segundos.
- O envio do aviso para fora do log depende da hospedagem, que ainda não foi escolhida.

## Referências

- [Google SRE: Addressing Cascading Failures](https://sre.google/sre-book/addressing-cascading-failures/)
- [Kubernetes: Liveness, Readiness and Startup Probes](https://kubernetes.io/docs/concepts/configuration/liveness-readiness-startup-probes/)
- [Docker: Start containers automatically](https://docs.docker.com/engine/containers/start-containers-automatically/)
