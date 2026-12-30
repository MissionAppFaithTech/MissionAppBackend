# syntax=docker/dockerfile:1

# Uma imagem para tudo da API (ADR-0053). O servidor, os workers e as migrations mudam só o comando:
#   node bin/server.js            servidor HTTP
#   node ace.js migration:run --force    uma vez, antes de a versão nova entrar
#   node ace.js queue:workers     um processo por comando `queue:*`

FROM node:26.15.0-trixie-slim AS base
WORKDIR /app
# Nenhum script de instalação roda: o argon2 e o sharp já vêm compilados.
ENV CI=1 HUSKY=0 npm_config_store_dir=/pnpm/store
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN npm install --global "$(node -p "require('./package.json').packageManager.split('+')[0]")"
COPY patches ./patches

FROM base AS build
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --ignore-scripts
COPY . .
# O TypeScript confere os testes junto com o resto, mas eles não vão para o servidor.
RUN node ace build && rm -rf build/tests build/bin/test.*

FROM base AS dependencies
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --prod --frozen-lockfile --ignore-scripts

FROM node:26.15.0-trixie-slim
# Em produção só o node roda: sem npm, há menos o que atualizar e explorar.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /opt/yarn-*
ENV NODE_ENV=production TZ=UTC HOST=0.0.0.0 PORT=3333
WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY --from=build /app/build ./
USER node
EXPOSE 3333
CMD ["node", "bin/server.js"]
