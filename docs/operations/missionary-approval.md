# Aprovação de missionários

O missionário se cadastra, mas só entra depois que um administrador aprova o cadastro
([ADR-0048](../architecture/decisions/0048-contas-aprovacao-credenciais-e-avisos-duraveis.md)). Ainda não há tela:
a aprovação é feita pela API, com a coleção Bruno em `bruno/admin`.

> A tela administrativa do site usa dados de exemplo e não aprova nenhum cadastro.

## Criar o primeiro administrador

No servidor da API:

```bash
node ace admin:create
```

O comando pergunta os dados e a senha, que não aparece na tela. Ele só cria contas novas: nunca altera nem promove
uma conta existente. A criação fica registrada em `user_action_audits` como `ADMIN_CREATED`.

## Aprovar um cadastro

1. Entre com a conta de administrador (`POST /api/v1/auth/login`).
2. Veja quem espera: `GET /api/v1/admin/missionaries?status=pending`.
3. Aprove pelo `id` da lista: `POST /api/v1/admin/missionaries/{id}/approve`. A resposta é 204.

O missionário recebe o e-mail "Seu cadastro foi aprovado", já pode entrar, e o perfil aparece para o público e na
busca. Aprovar de novo não muda nada.

| Resposta                             | Motivo                                                   |
| ------------------------------------ | -------------------------------------------------------- |
| 403 `E_AUTHORIZATION_FAILURE`        | Quem chamou não é administrador, ou é o dono do cadastro |
| 404 `E_MISSIONARY_PROFILE_NOT_FOUND` | O `id` não é de um cadastro                              |
| 409 `E_MISSIONARY_NOT_APPROVABLE`    | A conta está desativada; aprovar não a reativa           |

Se o e-mail não chegar, veja [avisos de segurança](./security-notifications.md).
