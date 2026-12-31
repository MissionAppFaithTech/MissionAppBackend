# Ensaio local

A instalação inteira nesta máquina, com dados próprios
([ADR-0054](../architecture/decisions/0054-entrada-dos-visitantes-e-ensaio-local.md)). Precisa de Docker, `just`, Node,
openssl, cerca de 5 GB de memória livre e do repositório do site ao lado deste (ou `SITE_DIR` com o caminho).

| Comando            | O que faz                                                              |
| ------------------ | ---------------------------------------------------------------------- |
| `just stack-up`    | Gera senhas e certificados na primeira vez, constrói as imagens e sobe |
| `just stack-down`  | Para tudo e guarda os dados                                            |
| `just stack-reset` | Apaga os dados do ensaio; a próxima subida começa vazia                |
| `just stack-logs`  | Logs de todos os serviços                                              |

| Endereço                            | O que é                    |
| ----------------------------------- | -------------------------- |
| <https://missionapp.localhost:8443> | O site                     |
| <http://localhost:8025>             | E-mails enviados           |
| <http://localhost:3001>             | Gráficos (usuário `admin`) |

- **Administrador:** `admin@missionapp.test`. A senha é o `adminPassword` de `infra/stack/.local/secrets.json`.
- **Grafana:** a senha é o `grafanaPassword` do mesmo arquivo.
- **Espere 65 segundos** depois de subir: até lá, entrar é recusado de propósito (ADR-0051).
- O navegador não conhece o certificado. Aceite o aviso ou instale a autoridade, abaixo.

## Instalar a autoridade no navegador

No Windows, com o projeto no WSL:

```bash
just stack-trust     # instala; o Windows pede uma confirmação
just stack-untrust   # remove
```

Vale para o Chrome e o Edge, só na sua conta. A autoridade só assina para `missionapp.localhost`: um certificado dela para
outro site ou para um endereço IP é recusado. Se você apagar `infra/stack/.local`, uma autoridade nova é criada: rode
`stack-untrust` antes e `stack-trust` depois.

No Firefox: Configurações → Privacidade e Segurança → Certificados → Ver certificados → Autoridades → Importar.

## Receber os avisos de verdade

Sem nada configurado, os avisos ([ADR-0055](../architecture/decisions/0055-medidas-e-avisos-por-email.md)) ficam na caixa
local. Para recebê-los no seu e-mail, ponha no `.env` e rode `just stack-up`:

```bash
ALERT_EMAIL_TO=voce@exemplo.org
```

Saem pela conta do Resend que já está no `.env`. Sem um domínio verificado nela, só o dono da conta recebe.

## Ensaiar

```bash
just stack stop dragonfly      # uma queda; `just stack start dragonfly` traz de volta
just stack logs -f api         # o log de um serviço
```

Depois de mudar o código, `just stack-up` reconstrói as imagens, aplica as migrations e troca o que mudou.
