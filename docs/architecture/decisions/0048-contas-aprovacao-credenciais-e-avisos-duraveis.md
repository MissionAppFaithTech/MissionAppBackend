# [ADR-0048]: Ativação e Aprovação de Contas, Confirmação de Credenciais e Avisos de Segurança Duráveis

## Dados

- **Status:** 🟢 Aceito
- **Data:** 2026-12-27
- **Proponentes:** [@Amaro-peter](https://github.com/Amaro-peter)

---

## Contexto e Problema

O produto define que o apoiador usa o app assim que se cadastra e que o missionário só entra depois de aprovado (RF 1.3). Também define que os dados de recebimento pertencem ao missionário e que mudanças sensíveis geram um aviso por e-mail (RF 15.4, NF 1.1).

Essas regras atravessam várias rotas: cadastro, login, conversão de perfil, troca de senha e de e-mail, redefinição, encerramento e dados de doação. Cada uma muda a conta, encerra sessões, registra auditoria e avisa o titular, e precisa se comportar da mesma forma com pedidos simultâneos ou com uma queda no meio do caminho.

A questão central é: **como fazer uma mudança de conta, credencial ou doação valer por inteiro, com o aviso garantido, sem depender da ordem em que os pedidos chegam?**

## Decisão

### 1. Estados da conta

| Quem                              | Conta ao nascer    | Perfil missionário | Acesso                |
| --------------------------------- | ------------------ | ------------------ | --------------------- |
| Apoiador e administrador          | `ACTIVE`           | não tem            | imediato              |
| Missionário                       | `PENDING_APPROVAL` | `PENDING_APPROVAL` | depois da aprovação   |
| Apoiador que vira missionário     | `PENDING_APPROVAL` | `PENDING_APPROVAL` | volta com a aprovação |
| Conta desativada pelo missionário | sem mudança        | sem mudança        | nenhum                |

- O cadastro de missionário responde 201 com `next: "await_approval"` e não emite tokens. A conversão encerra todas as sessões na mesma transação.
- O login só informa a pendência (403 `E_APPROVAL_PENDING`) depois da senha correta. Com senha errada, a resposta é a de sempre.
- Quem espera a aprovação pode redefinir a senha, mas isso não libera o acesso.
- `email_verified_at` nunca é preenchido sem uma verificação real.

### 2. Aprovação

- `POST /api/v1/admin/missionaries/:id/approve`, só para administradores e nunca para a própria conta (Bouncer). Ativa conta e perfil na mesma transação, com auditoria e aviso por e-mail. Repetir não muda nada, e uma conta desativada não é reativada.
- `GET /api/v1/admin/missionaries?status=pending` lista quem espera, sem e-mail, telefone ou documento.
- `node ace admin:create` cria administradores no servidor, sem exibir a senha digitada. Não promove contas existentes.

### 3. Confirmação de credenciais

- **Login em três passos:** reservar a tentativa sob trava da conta, conferir a senha fora da transação e concluir sob nova trava. Tentativas paralelas são todas contadas, e uma troca de senha cancela os logins em andamento. As regras de bloqueio do [ADR-0023](./0023-estrategia-de-autenticacao-jwt-hibrido-com-revogacao-via-dragonflydb.md) não mudam.
- **Senha atual:** só o `CurrentPasswordService` a confirma. São no máximo 5 confirmações erradas ou em andamento por conta em 15 minutos, somando Pix, senha, e-mail, encerramento e aprovação de missionários. A seguinte recebe 429 antes de qualquer cálculo. Esse limite não afeta login nem saída.
- **Uma transação por mudança de identidade:** troca e redefinição de senha, troca de e-mail, encerramento e conversão alteram a conta, cancelam logins em andamento e links de redefinição, encerram as sessões e gravam auditoria e aviso juntos. Se uma parte falha, nada muda.
- A troca de e-mail encerra todas as sessões, como a de senha.

### 4. Dados de doação

- Pix e conta bancária só mudam pelo próprio missionário, com a senha atual. O administrador edita apenas a mensagem de agradecimento; qualquer campo financeiro enviado por ele responde 403 e nada é gravado.
- O serviço compara valores normalizados: enviar o que já está salvo não pede senha, não grava e não avisa.
- `missionaries.donation_settings_revision` identifica a versão exibida na tela. O PATCH a exige e responde 409 `E_DONATION_SETTINGS_STALE` se outra gravação veio antes.
- Mudar os dados de doação não encerra sessões.

### 5. Avisos de segurança duráveis

Troca de senha e de e-mail, mudança de dados de doação, link de redefinição e aprovação gravam o aviso em `security_notifications` **na mesma transação** da mudança.

- O destinatário e os dados do e-mail são cifrados por KMS como estavam naquele momento. Senha, chave Pix e dados bancários nunca entram no aviso.
- `node ace queue:security-notifications` reserva lotes com `FOR UPDATE SKIP LOCKED` a cada 5 segundos e enfileira só o identificador. O envio usa a fila de e-mail existente.
- A tabela controla as repetições: 1, 5, 30, 120 e 360 minutos depois de cada falha, seis envios ao todo. Esgotadas, o aviso fica como falho e pode ser reenviado com `node ace security-notifications:retry`.
- Um processo que morre com o aviso reservado não o perde: a reserva vence em 2 minutos. O número da tentativa impede que um job repetido envie de novo.
- Um link de redefinição vencido, usado ou substituído não é enviado.
- O destinatário e o link são apagados quando o aviso é enviado ou cancelado. O registro fica 90 dias.

### 6. Uso único dos formulários cifrados

O identificador de cada envelope do [ADR-0046](./0046-criptografia-pii-em-repouso-kms-e-envelope-anti-mitm-bff.md) passa a ser consumido no PostgreSQL (`security_envelope_uses`, com `INSERT ... ON CONFLICT DO NOTHING`), em transação própria e antes do efeito de negócio. Falha ao gravar responde 503. O site não reenvia um formulário recusado: renova a chave pública e pede um novo envio.

## Justificativa

- **O PostgreSQL já guarda a mudança.** Gravar o aviso, a reserva e a revisão ao lado dela dispensa coordenar dois sistemas e mantém uma única resposta para "isto aconteceu?".
- **Reservar antes e concluir depois** mantém o cálculo do Argon2id fora das transações ([ADR-0047](./0047-limites-de-producao-e-capacidade-de-senha.md)) sem perder a ordem entre pedidos simultâneos.
- **Revisão em vez de trava longa:** duas abas podem ficar abertas, e só a segunda gravação precisa ser revista.
- **Aprovação por endpoint** permite operar já e serve de base para a tela administrativa.

## Alternativas Consideradas

**1. Enfileirar o e-mail logo depois do commit**

É mais simples, mas o aviso depende de o processo continuar vivo entre as duas operações.

**2. Enfileirar antes do commit**

Garante a fila, mas avisa sobre mudanças que podem ser desfeitas.

**3. Contar as confirmações de senha no Dragonfly**

É mais rápido, mas a contagem se perderia num reinício e poderia divergir da transação que ela protege.

**4. Travar a tela de doação enquanto alguém edita**

Exigiria liberar travas de abas esquecidas. A revisão resolve o conflito só quando ele acontece.

## Consequências (Trade-offs)

### Positivas / Benefícios

- Uma mudança sensível nunca fica sem auditoria e sem aviso registrado.
- Pedidos simultâneos têm um resultado previsível, provado por testes com conexões separadas.
- O histórico de envio permite responder se um aviso foi aceito pelo provedor.

### Negativas / Riscos

- Mais um processo em produção: `queue:security-notifications`.
- O aviso leva alguns segundos a mais para sair.
- Se o provedor aceita a mensagem e a resposta se perde, ela pode ser enviada duas vezes. O transporte do AdonisJS para o Resend não repassa chave de idempotência.
- Aprovar pede a senha de quem aprova, num pedido assinado e preso àquele cadastro ([ADR-0050](./0050-chave-do-navegador-e-recuperacao-da-renovacao.md)). Com o limite de confirmações por sessão ([ADR-0047](./0047-limites-de-producao-e-capacidade-de-senha.md)), cada administrador aprova até 20 cadastros em 15 minutos.

## Referências

- [ADR-0012](./0012-adocao-de-arquitetura-orientada-a-eventos-com-bullmq.md): filas em segundo plano, que continuam fazendo o envio
- [ADR-0023](./0023-estrategia-de-autenticacao-jwt-hibrido-com-revogacao-via-dragonflydb.md): sessões e bloqueio por tentativas
- [ADR-0046](./0046-criptografia-pii-em-repouso-kms-e-envelope-anti-mitm-bff.md): cifra em repouso e formulários cifrados
- [Transactional outbox](https://microservices.io/patterns/data/transactional-outbox.html): padrão adotado para os avisos
- [`SELECT ... SKIP LOCKED` no PostgreSQL](https://www.postgresql.org/docs/current/sql-select.html#SQL-FOR-UPDATE-SHARE): reserva de linhas entre processos
