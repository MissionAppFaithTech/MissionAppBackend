# Código comprometido no site

Use este guia quando houver suspeita de que o site publicado executa código que não é nosso: um pacote
adulterado, um build alterado ou um script injetado. Um código assim age **dentro** da página: pode assinar
pedidos pela pessoa, ler uma senha digitada e trocar a chave Pix mostrada.

Para um serviço fora do ar, use [Quedas, sessões e troca de chaves](./outages-and-sessions.md).

## Sinais

- `content_blocked` no log do site sobe de repente num `build` específico. Um aviso isolado costuma ser uma
  extensão do navegador.
- O build publicado não corresponde a um commit revisado, ou o lockfile ou um workflow mudou sem PR.
- Pessoas relatam uma chave Pix diferente da que o missionário cadastrou.

Na dúvida, isole primeiro e investigue depois.

## 1. Isolar

1. **Tire o site do ar inteiro.** Todas as páginas saem do mesmo build, então nem as públicas são confiáveis.
   Mostre uma página fixa de manutenção, servida fora do site.
2. **Pare todas as réplicas da API** antes de subir qualquer uma: a que ficar de pé continua aceitando as
   sessões antigas.
3. **Suba todas com outra época**, um valor nunca usado (ex.: `prod-1` → `prod-2`):

   ```bash
   REFRESH_WRITER_EPOCH=prod-2
   ```

   A partir daí nenhuma sessão anterior lê o feed, usa uma rota privada ou renova, em nenhuma réplica.

4. **Registre o fim das sessões**, com o valor antigo:

   ```bash
   node ace sessions:end-epoch --epoch=prod-1
   ```

**Siga quando:** uma aba que já estava aberta pedir para entrar de novo em **todas** as réplicas.

## 2. Conter

Descubra desde quando o build comprometido esteve no ar e use esse período nas consultas. Elas só leem.

Quem digitou a senha no período, e pode tê-la exposta:

```sql
SELECT user_id AS id, 'entrou' AS motivo
  FROM auth_sessions
 WHERE started_at BETWEEN '2026-01-01 10:00-03' AND '2026-01-01 14:00-03'
UNION
SELECT id, 'criou a conta'
  FROM users
 WHERE created_at BETWEEN '2026-01-01 10:00-03' AND '2026-01-01 14:00-03';
```

O que mudou no período, do mais sensível ao menos:

```sql
SELECT created_at, action_type, actor_id, target_id
  FROM user_action_audits
 WHERE created_at BETWEEN '2026-01-01 10:00-03' AND '2026-01-01 14:00-03'
   AND action_type IN ('DONATION_SETTINGS_UPDATED', 'EMAIL_CHANGED', 'PASSWORD_CHANGED',
                       'MEMBERSHIP_APPROVED', 'ACCOUNT_DELETED')
 ORDER BY array_position(ARRAY['DONATION_SETTINGS_UPDATED', 'EMAIL_CHANGED'], action_type::text), created_at;
```

- **Pix e conta bancária:** confirme cada mudança com o missionário por um contato que não seja o do site.
- **E-mail trocado:** a conta pode estar com outra pessoa. O aviso foi para o endereço anterior.
- **Aprovações:** confirme com o administrador que aparece em `actor_id`.

A sessão guarda o início, não a tentativa: quem errou a senha não aparece. As sessões encerradas são apagadas 30
dias depois, então guarde o resultado logo. Se o alcance não ficar claro, trate
todas as contas do período como atingidas.

Avisar as pessoas e pedir uma senha nova é uma decisão de quem responde pelo produto. A API não força a troca:
a pessoa usa "Esqueci a senha".

## 3. Restaurar

1. Encontre a origem: compare o commit publicado com o último confiável, o lockfile e `.github/workflows`.
2. Refaça o build a partir de um commit revisado, com `pnpm install --frozen-lockfile`. Não reaproveite o build
   nem o cache do período.
3. Troque os segredos que o servidor do site conhece. Aqui não há espera entre a chave antiga e a nova: a antiga
   sai na hora.

   | Segredo                                                            | Onde trocar       |
   | ------------------------------------------------------------------ | ----------------- |
   | `SESSION_COOKIE_KEYS_JSON`, `SESSION_ACTION_KEYS_JSON`             | Site              |
   | `BFF_SHARED_SECRET`                                                | Site e API juntos |
   | Certificado do site ([como trocar](./site-certificate.md))         | Site e nginx      |
   | Senha do usuário do site no Dragonfly, usada em `REPLAY_STORE_URL` | Dragonfly e site  |

   Se a API também foi atingida, troque `JWT_KEYS_JSON` e `REFRESH_RECOVERY_KEYS_JSON` e siga o
   [runbook do KMS](./kms-and-vps-vks-runbook.md) para as chaves dos dados.

4. Limpe os caches da CDN e do proxy.

**Siga quando:** o build publicado for o que passou nos testes, e uma página de doação mostrar a chave que está no
banco.

## 4. Reabrir

1. Com o site ainda fechado ao público, entre com uma conta de teste, abra o feed e confira uma página de doação.
2. Confirme que uma aba antiga continua pedindo para entrar.
3. Abra o tráfego e acompanhe `content_blocked` e `renewal.*` nas primeiras horas.
4. Escreva o que aconteceu, quando, quem foi atingido e o que muda para não se repetir.

Todos entram de novo, e cada navegador cria outra chave.

## Ensaio

`tests/functional/lifecycle/sessions.spec.ts` repete o passo 1 com processos reais: duas réplicas param, duas
sobem com outra época, e feed, rotas privadas e renovação recusam as sessões antigas nas duas.
