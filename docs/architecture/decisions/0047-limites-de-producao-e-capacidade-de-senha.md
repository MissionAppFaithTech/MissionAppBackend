# [ADR-0047]: Limites de Produção por Ritmo e por Identidade, e Capacidade de Conferência de Senhas

## Dados

- **Status:** 🟢 Aceito
- **Data:** 2026-12-27
- **Proponentes:** [@Amaro-peter](https://github.com/Amaro-peter)

---

## Contexto e Problema

O [ADR-0045](./0045-rate-limit-por-usuario-autenticado-e-leitura-publica-com-cache.md) resolveu as leituras públicas em redes compartilhadas e o limite por usuário. Falta dimensionar o que acontece quando uma igreja inteira entra no app no mesmo minuto: milhares de pessoas saem pelo mesmo IP e fazem login ou cadastro quase juntas, e cada login confere uma senha com Argon2id, um cálculo caro de propósito (64 MiB e três iterações).

Isso separa três perguntas que um contador só não responde: quantos pedidos uma rede pode fazer, quantas tentativas uma pessoa pode fazer e quanto trabalho um processo aguenta ao mesmo tempo. Também é preciso definir o que cada rota faz quando o Dragonfly, que guarda os contadores, está fora do ar.

A questão central é: **como admitir uma multidão atrás de um IP, conter uma pessoa ou um robô e manter o servidor de pé num pico de senhas?**

## Decisão

Todos os valores são de produção. Os iniciais foram escolhidos pelo produto e serão ajustados com as medições de staging, por variável de ambiente.

### 1. Ritmo contínuo por IP e por usuário

Os limites de volume usam o `CL.THROTTLE` nativo do Dragonfly ([ADR-0007](./0007-adocao-do-dragonfly-como-cache-e-armazenamento-temporario.md)): as permissões são repostas continuamente, com uma reserva inicial para rajadas. Cada operação tem o próprio orçamento, compartilhado por todas as réplicas.

| Operação (por IP)                        |  Por minuto | Reserva |
| ---------------------------------------- | ----------: | ------: |
| Login                                    |       8.000 |     100 |
| Cadastro, apoiador e missionário somados |       8.000 |     100 |
| Disponibilidade de username              |      20.000 |     250 |
| Chave pública de envelope                |      20.000 |     250 |
| Preparação do navegador                  |      20.000 |     250 |
| Perfis públicos                          |      60.000 |     500 |
| Postagens e projetos públicos            |      60.000 |     500 |
| Dados de doação do perfil                |      24.000 |     200 |
| Catálogo de igrejas; de agências         | 30.000 cada |     250 |

As leituras que o servidor do site faz para o próprio cache usam os mesmos valores, num orçamento separado por operação. Elas se identificam com `BFF_SHARED_SECRET` **e** com o header `x-missionapp-shared-read: 1`. A falta do IP do visitante deixa de significar "leitura cacheada": ela conta no IP da conexão e gera um aviso no log.

| Operação (por usuário logado)   | Por minuto | Reserva |
| ------------------------------- | ---------: | ------: |
| Leituras                        |      1.200 |      20 |
| Seguir, curtir e os contrários  |        180 |      10 |
| Demais escritas                 |        120 |       8 |
| Iniciar upload; concluir upload |     30; 60 |    4; 8 |

### 2. Janela fixa por identidade

| Operação                  | Por IP        | Limites adicionais                              |
| ------------------------- | ------------- | ----------------------------------------------- |
| Login                     | tabela acima  | 10 por e-mail e 15 por navegador em 5 min       |
| Cadastro de apoiador      | tabela acima  | 3 por e-mail e 10 por navegador em 15 min       |
| Cadastro de missionário   | tabela acima  | 3 por e-mail e 5 por navegador em 30 min        |
| Username                  | tabela acima  | 30 por navegador por minuto                     |
| Pedir nova senha          | 300 em 15 min | 3 por e-mail e 5 por navegador em 15 min        |
| Redefinir senha           | 600 em 15 min | 5 por código e 5 por navegador em 15 min        |
| Confirmar a senha atual   | 600 em 15 min | 20 por sessão em 15 min                         |
| Sair; encerrar as sessões | nenhum        | 5 por sessão por minuto; 5 por conta por minuto |

- O e-mail é normalizado pelo mesmo validador do login, e e-mails sem conta contam igual: um 429 nunca revela se a conta existe.
- O navegador vem de um identificador anônimo que só o site autenticado pode informar (`x-missionapp-browser-id`). Ele serve apenas para esses limites, nunca para autorizar.
- O bloqueio progressivo da conta por senha errada continua no PostgreSQL e se soma a estes limites. Um pedido recusado por limite não conta como senha errada.
- IPs, e-mails, códigos e navegadores entram nas chaves como HMAC, com `AUTH_RATE_LIMIT_KEY`.

### 3. Resposta e ordem

Ao exceder: 429 no envelope do [ADR-0034](./0034-envelope-de-erro-unico-com-codigo.md), com a espera **real** em `Retry-After` e em `meta.retryAfterSeconds`. Os limites por IP e navegador rodam antes de abrir o envelope cifrado; os por e-mail e código, logo depois e antes de qualquer consulta à senha.

### 4. Limitador fora do ar

O limitador tem conexão própria, sem fila offline e com prazo curto, e um débito de resultado incerto nunca é repetido.

| Rotas                                                      | Comportamento                                                  |
| ---------------------------------------------------------- | -------------------------------------------------------------- |
| Login, cadastro, senha, e-mail, dados bancários e escritas | 503 `E_AUTH_UNAVAILABLE` com `Retry-After`; a sessão é mantida |
| Páginas públicas, dados de doação e leituras               | Seguem com 10% do limite, na memória de cada processo          |
| Sair                                                       | Segue sem limite                                               |

As leituras que usam o Dragonfly só como atalho (respostas públicas em cache e contadores ainda não gravados) também usam uma conexão que falha rápido, e a página responde na hora com o valor do banco. A revogação de sessões e as escritas dos contadores continuam na conexão que insiste, para não se perderem numa queda curta.

### 5. Capacidade de conferência de senhas

Todo cálculo Argon2id passa por uma fila única por processo: 4 em execução e até 40 em espera, por no máximo 2 s. Dos 44 lugares, até 18 são do login, 18 do cadastro e 8 das ações sensíveis. Sem lugar ou vencido o prazo, a resposta é 503 `E_AUTH_BUSY` com `Retry-After`, sem calcular nada. Nenhum pedido em espera segura conexão com o PostgreSQL.

### 6. Configuração

- Em produção a API não sobe sem `BFF_SHARED_SECRET` e `AUTH_RATE_LIMIT_KEY`.
- `RATE_LIMIT_OVERRIDES` troca qualquer valor da tabela sem deploy de código. Uma entrada inválida impede o boot.

## Justificativa

- **Rede, pessoa e servidor são medidas diferentes.** O teto por IP é alto para não punir uma igreja; os limites por e-mail e navegador contêm uma pessoa; a fila protege a CPU, porque muitos IPs juntos somam mais trabalho do que um servidor calcula.
- **`CL.THROTTLE` é um comando nativo, atômico e barato**, sem script próprio nem estruturas que crescem com o número de pedidos.
- **Recusar cedo custa pouco.** Uma recusa clara com o tempo de espera é melhor do que todos os logins ficarem lentos juntos.
- **Quem perde a proteção é a operação que depende dela.** Um login sem limite é um risco; uma página pública sem Dragonfly, não.

## Alternativas Consideradas

**1. Janela exata de 60 s sobre o ritmo contínuo**

Garantiria no máximo 8.000 por minuto por IP, em vez de cerca de 8.100 no primeiro minuto. Exigiria um script próprio e um conjunto com até 20.000 entradas por IP. O ganho não justifica o custo.

**2. Pacote `@adonisjs/limiter`**

Resolve janelas fixas e bloqueios, mas não expõe o `CL.THROTTLE` nem o limite de contingência por tipo de rota. Traria uma dependência nova para parte do problema.

**3. Seguir sem limite quando o Dragonfly cai**

Mantém o login no ar, mas abre a conferência de senhas justamente quando não há contadores. Descartada para as operações sensíveis.

**4. Reduzir o custo do Argon2id**

Aumentaria a vazão à custa da proteção das senhas armazenadas. Descartada.

## Consequências (Trade-offs)

### Positivas / Benefícios

- Um evento com milhares de pessoas no mesmo Wi-Fi consegue entrar e se cadastrar.
- Esgotar uma operação não derruba as outras: cadastros não bloqueiam logins, e publicações não bloqueiam doações.
- O cliente recebe sempre o tempo certo para tentar de novo.

### Negativas / Riscos

- Os tetos por IP dependem de o proxy na frente do site sobrescrever `x-real-ip` e `x-forwarded-for`. É preciso confirmar isso em staging.
- Reiniciar o Dragonfly zera os contadores. O bloqueio da conta não é afetado, porque fica no PostgreSQL.
- Com o limitador fora do ar, ninguém entra nem altera dados até ele voltar.
- Um pico de senhas acima da capacidade recebe 503. A saída é adicionar réplicas, não aumentar a fila.

## Referências

- [ADR-0045](./0045-rate-limit-por-usuario-autenticado-e-leitura-publica-com-cache.md): limites substituídos por este ADR; o cache das leituras públicas continua
- [ADR-0032](./0032-ip-do-usuario-repassado-pelo-bff-com-segredo-compartilhado.md): IP do usuário repassado pelo site
- [ADR-0044](./0044-contadores-de-engajamento-bufferizados-no-dragonfly.md): seguir e curtir, cujo limite muda aqui
- [Rate limiting no Dragonfly (`CL.THROTTLE`)](https://www.dragonflydb.io/docs/command-reference/strings/cl.throttle): semântica do comando e dos cinco valores da resposta
- [OWASP Password Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html): parâmetros do Argon2id
