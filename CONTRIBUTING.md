# Contribuindo com o MissionApp Backend

Obrigado pelo interesse em contribuir. Este guia cobre tudo que você precisa saber para configurar o ambiente, entender os padrões do projeto e submeter contribuições de qualidade.

---

## Sumário

1. [Pré-requisitos](#pre-requisitos)
2. [Configurando o Ambiente](#configurando-o-ambiente)
3. [Fluxo de Trabalho](#fluxo-de-trabalho)
4. [Padrões de Código](#padroes-de-codigo)
5. [Testes](#testes)
6. [Testando a API com Bruno](#testando-a-api-com-bruno)
7. [Decisões Arquiteturais (ADRs)](#decisoes-arquiteturais-adrs)
8. [Abrindo um Pull Request](#abrindo-um-pull-request)
9. [Reportando Problemas](#reportando-problemas)

---

<a name="pre-requisitos"></a>

## Pré-requisitos

Antes de começar, recomenda-se ter instalado:

| Ferramenta                                                                                         | Versão mínima           | Obrigatório | Finalidade                                                                                                                             |
| -------------------------------------------------------------------------------------------------- | ----------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| [Node.js](https://nodejs.org/)                                                                     | 24.x                    | Sim         | Runtime da aplicação                                                                                                                   |
| [pnpm](https://pnpm.io/)                                                                           | 11.x                    | Sim         | Gerenciador de pacotes ([ADR-0011](./docs/architecture/decisions/0011-adocao-do-pnpm-como-gerenciador-de-pacotes.md))                  |
| [Docker](https://docs.docker.com/get-docker/) + [Docker Compose](https://docs.docker.com/compose/) | Qualquer versão estável | Sim         | Serviços de infraestrutura ([ADR-0010](./docs/architecture/decisions/0010-uso-do-docker-para-ambiente-de-desenvolvimento-e-deploy.md)) |
| [Git](https://git-scm.com/)                                                                        | 2.x                     | Sim         | Controle de versão                                                                                                                     |
| [Bruno](https://www.usebruno.com/)                                                                 | Última estável          | Sim         | Cliente HTTP oficial para testar a API ([ADR-0019](./docs/architecture/decisions/0019-adocao-do-bruno-como-cliente-http-oficial.md))   |
| [just](https://just.systems/)                                                                      | 1.17+                   | Não         | Runner de comandos — atalhos para os comandos mais usados                                                                              |

### Gerenciando a versão do Node.js

O repositório contém um arquivo `.node-version` com a versão exata do Node.js utilizada no projeto (`24.20.0`). Use um gerenciador de versões que leia esse arquivo para garantir que seu ambiente use a versão correta automaticamente ao entrar no diretório do projeto.

> **Node 24.20 e o `node ace`:** o Node 24.20 passou a rejeitar uma URL que a biblioteca `jsonschema` 1.5.0 (usada internamente pelo Ace) monta ao validar comandos, o que quebrava qualquer `node ace` com `Invalid URL`. O repositório corrige isso com um patch de uma linha em `patches/jsonschema@1.5.0.patch`, aplicado automaticamente pelo `pnpm install` (`patchedDependencies` em `pnpm-workspace.yaml`). Remova o patch quando o `jsonschema` publicar uma versão corrigida.

**Recomendado para todos os sistemas (Linux, macOS e Windows): [mise](https://mise.jdx.dev/)**

```bash
# Linux / macOS
curl https://mise.run | sh

# Ativar no shell (adicione ao ~/.bashrc, ~/.zshrc ou equivalente)
eval "$(mise activate bash)"   # bash
eval "$(mise activate zsh)"    # zsh

# Na raiz do repositório, o mise lerá o .node-version automaticamente
mise install
```

```powershell
# Windows (PowerShell)
winget install jdx.mise

# Ativar no PowerShell (adicione ao $PROFILE)
mise activate pwsh | Out-String | Invoke-Expression

# Na raiz do repositório
mise install
```

O mise detecta o `.node-version` ao entrar no diretório do projeto e ativa a versão correta automaticamente nas sessões seguintes.

### Instalando o pnpm

O `package.json` declara o campo `"packageManager": "pnpm@11.5.0"`, que ativa a verificação de versão do gerenciador via **Corepack** (incluído no Node.js 16+). O uso de `npm install` ou `yarn` neste repositório está proibido — qualquer PR que contenha `package-lock.json` ou `yarn.lock` será rejeitado.

```bash
# Habilitar o Corepack para que o Node.js gerencie o pnpm automaticamente
corepack enable

# Ou instalar o pnpm manualmente
npm install -g pnpm@11
```

---

<a name="configurando-o-ambiente"></a>

## Configurando o Ambiente

### 1. Clone o repositório

```bash
git clone https://github.com/MissionAppFaithTech/MissionAppBackend
cd MissionAppBackend
```

### 2. Habilite o Corepack

```bash
corepack enable
```

O campo `"packageManager": "pnpm@11.5.0"` no `package.json` ativa a verificação de versão via Corepack. Este passo garante que o Node.js gerencie o pnpm automaticamente na versão correta.

### 3. Instale as dependências

```bash
pnpm install
```

### 4. Configure as variáveis de ambiente

```bash
cp .env.example .env
```

Abra o `.env` e preencha os valores obrigatórios em branco. Os valores padrão do `.env.example` são suficientes para rodar o ambiente de desenvolvimento local sem alterações — as credenciais dos serviços Docker já estão pré-configuradas.

### 5. Suba os serviços de infraestrutura

```bash
docker compose up -d
```

Este comando provisiona todos os serviços do stack de desenvolvimento: **PostgreSQL**, e quaisquer outros serviços adicionados futuramente ao `docker-compose.yaml`. Para confirmar que os containers subiram corretamente:

```bash
docker compose ps
```

Todos os serviços devem estar com status `healthy` antes de continuar.

### 6. Execute as migrations e crie os buckets de storage

```bash
node ace migration:run
node ace storage:setup
```

O `storage:setup` cria no MinIO os buckets definidos em `S3_PUBLIC_BUCKET` e `S3_PRIVATE_BUCKET` (convenção do ADR-0013) e libera leitura pública apenas no bucket público. É idempotente — pode ser executado quantas vezes quiser.

> **Já tem um `.env` antigo?** Quando novas variáveis entram no `.env.example` (ex.: `DRIVE_DISK`, `S3_PUBLIC_BUCKET` e `S3_PRIVATE_BUCKET`, que substituíram `S3_BUCKET`), a aplicação recusa subir até que o `.env` seja atualizado. Rode `just check-env` para listar o que falta e copie as linhas correspondentes do `.env.example`.

### 7. Inicie o servidor de desenvolvimento

```bash
pnpm dev
# ou
node ace serve --hmr
```

O servidor estará disponível em `http://localhost:3333` por padrão (conforme `PORT` no `.env`). O modo `--hmr` recarrega o servidor automaticamente a cada mudança em arquivos TypeScript.

### Atalhos com just (opcional)

O repositório inclui um `justfile` com atalhos para os comandos mais usados. Se tiver o [just](https://just.systems/) instalado (≥ 1.17), execute `just` para ver todos os comandos disponíveis agrupados por categoria:

```
infra
  just up              # Sobe a infraestrutura de desenvolvimento
  just down            # Derruba a infraestrutura de desenvolvimento
  just migrate         # Aplica migrações pendentes e regenera database/schema.ts
  ...

dev
  just start           # check-env + up + aguarda a infra + storage-setup + migrate + dev
  just check-env       # Lista variáveis do .env.example ausentes no .env
  just storage-setup   # Cria os buckets do MinIO (idempotente)
  just dev             # Inicia servidor de desenvolvimento com HMR
  just ci              # Lint + typecheck (equivalente ao CI)
  ...
```

O `justfile` é uma conveniência local — não é executado em CI e pode ser ignorado sem consequências.

---

<a name="fluxo-de-trabalho"></a>

## Fluxo de Trabalho

### Branches

Crie sempre uma branch a partir de `main`:

```bash
git checkout main
git pull origin main
git checkout -b <tipo>/<descricao-curta>
```

Convenções de prefixo:

| Prefixo     | Quando usar                              |
| ----------- | ---------------------------------------- |
| `feat/`     | Nova funcionalidade                      |
| `fix/`      | Correção de bug                          |
| `docs/`     | Documentação                             |
| `refactor/` | Refatoração sem mudança de comportamento |
| `test/`     | Adição ou correção de testes             |
| `chore/`    | Configuração, CI, dependências           |

### Commits

Siga o padrão [Conventional Commits](https://www.conventionalcommits.org/), em **inglês**, no imperativo e em minúsculas. O título do Pull Request segue a mesma regra, porque vira o título do commit na `main`:

```
<type>(<optional scope>): <imperative description in lowercase>
```

Exemplos:

```
feat(auth): check whether the e-mail verification token has expired
fix(donations): fix the currency rounding in the pix payload
docs(adr): add ADR-0015 for the authentication strategy
test(missionary): add an integration test for the profile update
```

---

<a name="padroes-de-codigo"></a>

## Padrões de Código

### Linting e formatação

O projeto usa **ESLint** e **Prettier**. Antes de cada commit, execute:

```bash
pnpm lint        # Verificar problemas de lint
pnpm format      # Formatar o código automaticamente
pnpm typecheck   # Verificar tipos TypeScript sem compilar

# ou, com just:
just ci          # lint + typecheck em sequência
```

O CI rejeitará PRs com erros de lint ou falhas de typecheck.

### Convenções do AdonisJS

- **Controllers** são finos: validam a requisição com VineJS, delegam para um Service, retornam a resposta transformada. Nenhuma regra de negócio vive no controller.
- **Services** são o local da lógica de negócio e da transação relacional. Ao concluir uma operação, emitem um evento via `emitter` — nunca chamam diretamente Elasticsearch, serviço de email ou outros efeitos colaterais. Veja o [ADR-0010](./docs/architecture/decisions/0010-adocao-de-arquitetura-orientada-a-eventos-com-bullmq.md).
- **Listeners** são roteadores: recebem um evento e enfileiram um Job no BullMQ em menos de 1ms. Nenhuma lógica pesada dentro de Listeners.
- **Jobs** executam o trabalho assíncrono real (indexação, email, compressão) como workers isolados.
- **Workers** são criados exclusivamente via `node ace make:command` e vivem em `commands/`. Nunca crie `Dockerfiles` separados para workers — a aplicação usa imagem única com múltiplos entrypoints. Veja o [ADR-0015](./docs/architecture/decisions/0015-padrao-imagem-unica-multiplos-entrypoints-para-workers.md).
- **Contadores de seguidores e curtidas** são gravados como deltas atômicos no Dragonfly e aplicados no banco pelo worker `node ace queue:counters-sync` (flush a cada 10 s e reconciliação diária às 4h30). Ele precisa rodar em todo ambiente com tráfego, como mais um entrypoint da mesma imagem; sem ele a API continua mostrando o número certo (soma os deltas pendentes), mas os deltas se acumulam no cache. Veja o [ADR-0044](./docs/architecture/decisions/0044-contadores-de-engajamento-bufferizados-no-dragonfly.md).
- **Comandos Ace que precisam da aplicação** (workers, `storage:setup`) declaram `static options: CommandOptions = { startApp: true }`, conforme a [documentação oficial](https://docs.adonisjs.com/guides/ace/creating-commands). A opção `loadApp`, de versões antigas do AdonisJS, é ignorada no AdonisJS 7. Workers de longa duração registram um `this.app.terminating(...)` que fecha os `Worker`/`Queue` do BullMQ com `closeGracefully`. Veja [início e encerramento dos processos](./docs/operations/process-lifecycle.md).
- **Operações em paralelo** usam `settleAll` (`#utils/settle_all`), que espera todas terminarem antes de falhar. `Promise.all` abandona as demais na primeira falha e é recusado pelo ESLint. Consultas na mesma transação são feitas uma por vez.
- **Storage de arquivos** é acessado só pelo `@adonisjs/drive` (`drive.use(disco)`), nunca pelo SDK da AWS diretamente. Os discos e as variáveis estão em `config/drive.ts`; a explicação completa está na seção [Armazenamento de Arquivos](./README.md#armazenamento-de-arquivos) do README e no [ADR-0008](./docs/architecture/decisions/0008-uso-do-minio-como-emulador-de-storage-em-desenvolvimento.md). Como qualquer efeito colateral, operações de storage disparadas por uma requisição passam pelo pipeline evento → listener → job.
- **Validators** usam VineJS e vivem em `app/validators/`. Nunca valide entrada de usuário no controller ou no service diretamente.
- **Nunca use `npm install` ou `yarn`** — use exclusivamente `pnpm`. O arquivo `pnpm-lock.yaml` é o lockfile autoritativo.

### Idioma

- **Identificadores** (variáveis, funções, classes, arquivos, pastas) sempre em **inglês**.
- **Comentários e JSDoc** sempre em **português (pt-BR)**.
- **Commits e títulos de Pull Request** sempre em **inglês**. A descrição do Pull Request continua em português.

### Comentários no código

Não adicione comentários que expliquem _o que_ o código faz — nomes bem escolhidos já fazem isso. Adicione um comentário apenas quando o _porquê_ for não-óbvio: uma restrição oculta, uma invariante sutil ou um contorno para um bug específico.

Todo comentário que sobreviver a essa regra deve vir marcado com uma tag, pra deixar a intenção escaneável:

| Tag                      | Quando usar                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------- |
| `NOTE:`                  | Informação relevante e não-óbvia — invariante, comportamento esperado, motivo de segurança/design |
| `TODO:`                  | Trabalho ainda não feito, proposto por quem está lendo/escrevendo o código agora                  |
| `FIXME:` / `BUG:`        | Comportamento incorreto conhecido que precisa ser corrigido                                       |
| `HACK:`                  | Contorno deliberado e temporário — não é a solução ideal                                          |
| `OPTIMIZE:`              | Funciona corretamente, mas poderia ser mais rápido/barato                                         |
| `REVIEW:` / `CHECK:`     | Precisa de uma segunda revisão ou validação técnica                                               |
| `DEPRECATED:`            | Código antigo mantido só por compatibilidade — aponta pro substituto                              |
| `WARNING:`               | Código sensível ou arriscado — mudar sem cuidado quebra algo                                      |
| `LEGACY:`                | Código herdado mantido só por retrocompatibilidade                                                |
| `UNDONE:`                | Uma funcionalidade foi revertida e pode precisar ser reimplementada                               |
| `#region` / `#endregion` | Agrupa um bloco de código em editores que suportam folding                                        |

Essas tags valem para uma linha ou bloco não-óbvio dentro do corpo de uma função — nunca substituem JSDoc na declaração da função/classe/método. Documentação de função/classe/método é sempre um bloco `/** */` (ver [ADR-0024](./docs/architecture/decisions/0024-convencao-de-documentacao-de-codigo-com-jsdoc.md) para as regras de rigor por camada).

---

<a name="testes"></a>

## Testes

```bash
just test-prepare
just test
```

Para verificar apenas paginação, listas de seguidores e seguidos, perfil público do apoiador e contrato OpenAPI, use `just test-listings` após preparar o ambiente.

O projeto usa **Japa** (framework de testes nativo do AdonisJS). Organize os testes em:

- `tests/unit/` — testes de unidade para Services, Validators e utilitários isolados
- `tests/functional/` — testes de integração que exercitam a API HTTP end-to-end

`just test-prepare` sobe PostgreSQL, DragonflyDB, MinIO e Elasticsearch, aguarda os serviços ficarem saudáveis, aplica as migrações no banco configurado e prepara os buckets. Use um banco local de desenvolvimento ou teste. O `.env.test` sobrescreve o `.env`: traz valores fictícios para as variáveis `R2_*` (o R2 nunca é acessado nos testes) e usa `REDIS_DB=1`, um banco lógico do Dragonfly separado do de desenvolvimento (`REDIS_DB=0`). Assim um `node ace queue:workers` aberto durante o desenvolvimento não consome os jobs que os testes inspecionam. Os testes que sobem subprocessos (`node ace ...`) sempre os encerram com `SIGKILL` ao final, mesmo quando falham. O `tests/bootstrap.ts` cria o índice e aquece o Elasticsearch antes da suíte, para que um container recém-iniciado não estoure o timeout de 2s dos testes unitários.

Antes de abrir um PR, confirme que todos os testes passam localmente. O CI executará a suite completa e bloqueará o merge em caso de falha.

---

<a name="testando-a-api-com-bruno"></a>

## Testando a API com Bruno

O [Bruno](https://www.usebruno.com/) é o cliente HTTP oficial do repositório ([ADR-0017](./docs/architecture/decisions/0017-adocao-do-bruno-como-cliente-http-oficial.md)). A coleção de requisições fica em `bruno/` na raiz do projeto e é versionada junto com o código — após clonar o repositório, a coleção já está pronta para uso.

### Configurando o Bruno

1. Baixe e instale o Bruno em [usebruno.com](https://www.usebruno.com/).
2. Abra o Bruno e clique em **Open Collection**, selecionando a pasta `bruno/` na raiz do repositório.
3. Crie um arquivo `.env` na raiz do projeto (já coberto pelo `.gitignore`) e preencha as variáveis sensíveis referenciadas na coleção:

```bash
# .env — valores locais, nunca commitar
BRUNO_AUTH_TOKEN=seu_token_aqui
```

4. No Bruno, selecione o ambiente **local** no seletor de ambientes — ele aponta para `http://localhost:3333` e lê as variáveis do `.env`.

### Convenção obrigatória

Toda alteração que mude o contrato de uma rota (path, método HTTP, campos do payload, headers obrigatórios, formato de resposta) deve incluir, **no mesmo commit**, a atualização do arquivo `.bru` correspondente em `bruno/`. PRs que alteram contratos de API sem atualizar a coleção serão solicitados a corrigir antes do merge.

Nunca insira valores de tokens ou credenciais reais diretamente em arquivos `.bru` — use sempre variáveis (`{{variavel}}`), cujos valores ficam exclusivamente no `.env` local.

---

<a name="decisoes-arquiteturais-adrs"></a>

## Decisões Arquiteturais (ADRs)

Este projeto documenta suas decisões de arquitetura em [Architecture Decision Records](./docs/architecture/decisions/README.md). Antes de implementar uma mudança significativa, leia os ADRs relevantes para entender o raciocínio por trás das escolhas do stack.

**Quando criar um novo ADR:**

Qualquer mudança que introduza ou substitua um banco de dados, ORM, serviço externo, padrão arquitetural, convenção global ou dependência de alto acoplamento precisa de um ADR antes da implementação. Em caso de dúvida: se a mudança geraria debate em uma code review, ela merece um ADR.

O processo completo está documentado no [README dos ADRs](./docs/architecture/decisions/README.md).

---

<a name="abrindo-um-pull-request"></a>

## Abrindo um Pull Request

1. Certifique-se de que `pnpm lint`, `pnpm typecheck` e `pnpm test` passam localmente.
2. PRs que contenham `package-lock.json` ou `yarn.lock` serão fechados imediatamente.
3. PRs com novas dependências devem incluir uma justificativa no corpo — se a dependência for de alto acoplamento, um ADR é necessário antes do merge.
4. Mantenha o escopo do PR focado: uma mudança por PR. PRs que misturam features, refatorações e correções de bug são difíceis de revisar e atraem comentários que atrasam o merge.
5. Se o PR implementa uma decisão arquitetural, referencie o ADR correspondente no corpo.
6. Se o PR adiciona ou altera uma rota (path, método, payload, headers), inclua a atualização do arquivo `.bru` correspondente em `bruno/`. PRs que alteram contratos de API sem atualizar a coleção serão solicitados a corrigir antes do merge.
7. Descreva o que foi mudado e como testar — o revisor não deve precisar adivinhar o contexto.

---

<a name="reportando-problemas"></a>

## Reportando Problemas

Abra uma [issue no GitHub](https://github.com/MissionAppFaithTech/MissionAppBackend/issues) com:

- Descrição clara do problema
- Passos para reproduzir
- Comportamento esperado vs. comportamento observado
- Versão do Node.js, sistema operacional e saída de `docker compose ps` se relevante

Para **vulnerabilidades de segurança**, não abra uma issue pública. Consulte o [SECURITY.md](./SECURITY.md) para o processo de divulgação responsável.
