# [ADR-0053]: Imagem Única da API

## Dados

- **Status:** 🟢 Aceito
- **Data:** 2026-12-30
- **Proponentes:** [@Amaro-peter](https://github.com/Amaro-peter)

---

## Contexto e Problema

A API roda como servidor HTTP, cinco workers, migrations e comandos de manutenção. A hospedagem ainda não foi escolhida, e o workflow de deploy não tinha o que construir.

A questão central é: **o que publicar para que a API rode igual em qualquer hospedagem, e quando aplicar as migrations?**

## Decisão

- **Uma imagem para tudo.** Servidor, workers e migrations mudam só o comando. Todos sempre estão na mesma versão.
- **As migrations são um passo separado**, que roda uma vez antes de a versão nova entrar. Se falhar, a versão antiga continua atendendo.
- **A imagem não leva configuração nem segredos.** Tudo vem do ambiente, e sem ele a API não sobe.
- **Só o necessário para rodar:** sem npm, testes nem ferramentas de build. O processo não é root e funciona com o disco só de leitura e sem privilégios.
- **Nenhum script de instalação de pacote roda** durante o build.
- **O CI constrói e testa a imagem em todo PR**, mas não publica. Publicar é um botão no GitHub.

## Justificativa

- **Migrations no início da API** fariam várias réplicas competir, e uma migration com defeito derrubaria todas.
- **Uma imagem por worker** repetiria tudo cinco vezes e permitiria versões diferentes trabalhando na mesma fila.

## Alternativas Consideradas

**1. Imagem Alpine**

Menor, mas usa outra biblioteca C do sistema (musl) que a do desenvolvimento e do CI.

**2. Publicar a cada merge**

O repositório é público, e a imagem também seria. Não há onde rodá-la ainda.

## Consequências (Trade-offs)

### Positivas

- O que o CI testa é o que roda no servidor.
- Trocar de hospedagem não muda a aplicação.

### Negativas / Riscos

- Durante a troca, a versão antiga roda com o banco já migrado. Uma migration não pode quebrar a versão anterior: remover uma coluna exige dois deploys.
- A imagem base precisa ser atualizada. O Renovate abre os PRs.

## Referências

- [Guia de deploy](../../operations/deploy.md)
- [AdonisJS: Deployment](https://docs.adonisjs.com/guides/getting-started/deployment)
- [Docker: Building best practices](https://docs.docker.com/build/building/best-practices/)
