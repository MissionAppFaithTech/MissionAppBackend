# Início e encerramento dos processos

Vale para o servidor HTTP e para todos os workers (`node ace queue:*`).

## Sondas

| Rota                | Responde                                                       |
| ------------------- | -------------------------------------------------------------- |
| `GET /health/live`  | 200 enquanto o processo atende                                 |
| `GET /health/ready` | 200 com banco e KMS no ar; 503 em até 2 s, dizendo o que falta |

Sem um dos Dragonfly a resposta continua 200, com o que parou em `functions`: retirar as réplicas do ar pararia
também as leituras ([quedas e sessões](./outages-and-sessions.md)).

Elasticsearch e storage não entram na prontidão: sem eles, o restante da API continua funcionando.

## Quando um serviço cai

O processo continua no ar e volta a ficar pronto sozinho quando o serviço retorna. Não é preciso reiniciar.

| Situação ao subir                              | O que acontece                               |
| ---------------------------------------------- | -------------------------------------------- |
| Banco fora do ar                               | O servidor sobe e fica em 503 até ele voltar |
| Worker sem o Dragonfly                         | Espera e começa a trabalhar quando ele volta |
| KMS fora do ar, porta ocupada, `.env` inválido | O processo sai com erro, para ser reiniciado |

## Encerramento (`SIGTERM`)

1. O servidor para de aceitar conexões e termina os pedidos em andamento. Um worker tem 5 s para terminar o job
   atual; depois disso, o BullMQ o entrega a outro worker.
2. As conexões têm 1,5 s para se despedir e então são cortadas.
3. Em 9 s o processo sai de qualquer jeito, com código 1. Acontece, por exemplo, com o banco travado.

O total cabe nos 10 s que o Docker espera antes do `SIGKILL`. Não configure um prazo menor que esse.
