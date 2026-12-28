# Avisos de segurança por e-mail

Troca de senha e de e-mail, mudança de dados de doação e link de redefinição de senha gravam um aviso
em `security_notifications` junto com a mudança. O envio é feito depois, por dois processos
([ADR-0048](../architecture/decisions/0048-contas-aprovacao-credenciais-e-avisos-duraveis.md)).

## Processos necessários

| Comando                                 | Função                                                              |
| --------------------------------------- | ------------------------------------------------------------------- |
| `node ace queue:security-notifications` | A cada 5 s leva à fila os avisos prontos; às 3h15 remove os antigos |
| `node ace queue:workers`                | Envia os e-mails da fila, inclusive os avisos                       |

Os dois podem ter várias réplicas. Sem o primeiro, os avisos ficam guardados e saem quando ele voltar;
links de redefinição vencidos são descartados.

Ao receber `SIGTERM`, o processo termina o lote em andamento e encerra. Se o Dragonfly não responder em
8 segundos, as conexões são cortadas; nenhum aviso se perde, porque eles estão no banco.

## Estados

| Estado      | Significado                                             | Destinatário      |
| ----------- | ------------------------------------------------------- | ----------------- |
| `PENDING`   | Aguarda o envio ou a próxima tentativa                  | guardado, cifrado |
| `SENT`      | Aceito pelo provedor; não garante a leitura             | apagado           |
| `FAILED`    | Seis envios falharam (até 360 min de espera entre eles) | guardado, cifrado |
| `CANCELLED` | Link vencido, usado ou substituído                      | apagado           |

O registro é removido 90 dias depois da mudança.

## Ver o que falhou e reenviar

```sql
SELECT id, event_type, attempts, created_at, finished_at
  FROM security_notifications
 WHERE status = 'FAILED'
 ORDER BY created_at;
```

```bash
node ace security-notifications:retry               # todos os que falharam
node ace security-notifications:retry --id=<uuid>   # um só
```
