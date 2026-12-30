# Aprovação de missionários

O missionário se cadastra, mas só entra depois que um administrador aprova o cadastro
([ADR-0048](../architecture/decisions/0048-contas-aprovacao-credenciais-e-avisos-duraveis.md)). A aprovação
é feita na tela administrativa do site (`/admin`), com a senha de quem aprova.

## Criar o primeiro administrador

No servidor da API:

```bash
node ace admin:create
```

O comando pergunta os dados e a senha, que não aparece na tela. Ele só cria contas novas: nunca altera nem promove
uma conta existente. A criação fica registrada em `user_action_audits` como `ADMIN_CREATED`.

## Aprovar um cadastro

1. Entre no site com a conta de administrador e abra `/admin`: a lista mostra quem espera.
2. Escolha **Aprovar cadastro** e confirme com a sua senha atual. Cada confirmação vale para um cadastro só.

Um administrador confirma a senha até 20 vezes em 15 minutos na mesma sessão. Para aprovar mais do que isso, espere
o tempo que a tela mostra ou divida a lista com outro administrador.

Pela API, use a coleção Bruno em `bruno/admin`: `GET /api/v1/admin/missionaries?status=pending` lista os
cadastros, e `POST /api/v1/admin/missionaries/{id}/approve` aprova um deles e responde 204.

O missionário recebe o e-mail "Seu cadastro foi aprovado", já pode entrar, e o perfil aparece para o público e na
busca. Aprovar de novo não muda nada.

| Resposta                             | Motivo                                                                  |
| ------------------------------------ | ----------------------------------------------------------------------- |
| 403 `E_AUTHORIZATION_FAILURE`        | Quem chamou não é administrador, ou é o dono do cadastro                |
| 422 em `currentPassword`             | Senha incorreta; 5 erros em 15 minutos bloqueiam novas tentativas (429) |
| 422 `E_INVALID_ENCRYPTED_ENVELOPE`   | A confirmação é de outro cadastro ou de outra sessão                    |
| 404 `E_MISSIONARY_PROFILE_NOT_FOUND` | O `id` não é de um cadastro                                             |
| 409 `E_MISSIONARY_NOT_APPROVABLE`    | A conta está desativada; aprovar não a reativa                          |

Se o e-mail não chegar, veja [avisos de segurança](./security-notifications.md).
