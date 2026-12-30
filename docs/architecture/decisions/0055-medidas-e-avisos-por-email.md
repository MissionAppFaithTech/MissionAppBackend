# [ADR-0055]: Medidas e Avisos por E-mail

## Dados

- **Status:** 🟢 Aceito
- **Data:** 2026-12-30
- **Proponentes:** [@Amaro-peter](https://github.com/Amaro-peter)

---

## Contexto e Problema

O [ADR-0051](./0051-funcionamento-durante-quedas-e-retomada.md) definiu o que precisa de alguém, mas o aviso só ia para o log. Ninguém lê o log às três da manhã. E a fila de e-mails da própria API usa o Dragonfly, então não serve para avisar que ele caiu.

A questão central é: **como um problema chega a uma pessoa, mesmo com a API ou o Dragonfly fora do ar?**

## Decisão

- **Prometheus** lê as medidas a cada 15 segundos e avalia as regras. **Alertmanager** envia os e-mails direto pelo SMTP do Resend, sem passar pela API. **Grafana** mostra um painel.
- **A API publica as medidas em `GET /metrics`**, só para quem apresenta `METRICS_TOKEN`. Sem ele configurado, ou com outro, a rota responde 404. O nginx entre o site e a API não a repassa.
- **Nenhuma medida tem dados de pessoas:** só totais e nomes fixos do código.
- **Um conferente** mede o que a API não enxerga: se o site responde e até quando valem os certificados.

| Aviso                | Quando                                                                               |
| -------------------- | ------------------------------------------------------------------------------------ |
| Fora do ar           | API ou site por 30 s; PostgreSQL ou um Dragonfly por 15 s; cofre de chaves por 1 min |
| Dragonfly            | Reiniciou, ficou lento, descartou chaves ou recusou gravações                        |
| Memória do Dragonfly | 70%, 80%, 85% e 90%                                                                  |
| E-mails              | O mais antigo espera há 15 minutos                                                   |
| Erros                | Mais de 5% das respostas por 5 minutos, com pelo menos 6 erros                       |
| Certificados         | Menos de 30 dias de validade                                                         |
| Conta bloqueada      | O banco não confirmou o bloqueio                                                     |

Os e-mails são em português e dizem o que houve, desde quando e o que fazer. Chega um quando o problema começa, um lembrete a cada 4 horas e um quando acaba. Problemas que começam juntos vêm na mesma mensagem.

## Alternativas Consideradas

**1. A própria API enviar os avisos**

Nenhum serviço novo, mas ela não avisa que caiu, e cada réplica mandaria a sua cópia.

**2. Um processo nosso só para vigiar**

Menor que os três serviços. Teríamos de escrever e manter o que eles já fazem: histórico, repetição, agrupamento e gráficos.

**3. Juntar também os logs (Loki)**

Útil para investigar, mas pede mais dois serviços e regras próprias de acesso e retenção. Pode vir depois.

## Consequências (Trade-offs)

### Positivas

- Um problema chega à caixa de entrada em cerca de um minuto.
- As regras são testadas dos dois lados do limite, e o caminho inteiro até o e-mail também.

### Negativas / Riscos

- **Se a máquina inteira cair, ninguém avisa.** Isso exige um monitor de fora, quando houver hospedagem.
- O Resend só entrega ao dono da conta até um domínio ser verificado.
- São mais quatro serviços, com cerca de 400 MB de memória.

## Referências

- [Quedas, sessões e troca de chaves](../../operations/outages-and-sessions.md)
- [Prometheus: Alerting](https://prometheus.io/docs/practices/alerting/)
- [Alertmanager: Configuration](https://prometheus.io/docs/alerting/latest/configuration/)
- [Resend: SMTP](https://resend.com/docs/send-with-smtp)
