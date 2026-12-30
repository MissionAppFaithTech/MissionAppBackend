# Testes de carga

Scripts do [k6](https://k6.io) em `tests/performance`
([ADR-0029](../architecture/decisions/0029-adocao-do-k6-como-quality-gate-de-performance.md)). Agem como o
servidor do site: cifram os formulários e criam as próprias contas, com e-mails `@load.test`.

> Só contra um ambiente de testes nosso, com um provedor de e-mail de teste. Nunca em produção.

## Rodar

```bash
export BFF_SHARED_SECRET=... BASE_URL=http://127.0.0.1:3333
k6 run tests/performance/smoke/healthcheck.js
k6 run -e RATE=60 tests/performance/load/entries.js
```

| Script            | O que mede                                            | Variáveis                                                      | Em homologação                |
| ----------------- | ----------------------------------------------------- | -------------------------------------------------------------- | ----------------------------- |
| `load/entries.js` | Logins e cadastros chegando juntos                    | `RATE` por minuto em cada fluxo, `DURATION`, `ACCOUNTS`        | `RATE=8000`, depois `10400`   |
| `load/reading.js` | Feed de quem entrou e a oferta aberta pelo QR         | `READERS`, `DURATION`, `MISSIONARY` (nome de usuário aprovado) | `READERS=1000`                |
| `load/renewal.js` | A primeira onda de renovações, com respostas perdidas | `SESSIONS`, `LOSS` (0 a 1). Demora pouco mais de 90 minutos    | `SESSIONS=10000`, `LOSS=0.05` |

Com `ONE_IP=1`, todos chegam pelo mesmo endereço, como na rede de uma igreja: serve para conferir os limites por
IP.

## Ler o resultado

O k6 termina com erro quando um limite não é cumprido:

- 99,5% de respostas certas em cada fluxo;
- login e cadastro com p95 até 2 s e p99 até 5 s; feed até 800 ms; oferta até 1 s;
- nenhum pedido que o gerador deixou de enviar (`dropped_iterations`). Se houver, a medição não vale: use uma
  máquina geradora maior.

Rode `entries.js` e `reading.js` ao mesmo tempo para ver se o pico de entradas atrapalha quem já está lendo. Guarde o
resultado com a máquina, o número de réplicas e a versão da API: sem isso, os números não se comparam.

Os números locais só provam que os scripts funcionam. A capacidade sai da homologação.
