# Certificado entre o site e a API

O site e a API apresentam certificados de uma autoridade privada nossa, e um nginx fica na frente da API
([ADR-0052](../architecture/decisions/0052-certificado-entre-o-site-e-a-api.md)). A configuração está em
`infra/nginx`.

## Montar

Numa máquina fora dos servidores:

```bash
cd infra/nginx
./certificates.sh authority ~/missionapp-ca
./certificates.sh issue ~/missionapp-ca api api.internal server
./certificates.sh issue ~/missionapp-ca site site.internal client
```

`ca.key` emite qualquer identidade: guarde-a no cofre de senhas da equipe e nunca a copie para um servidor.

| Onde  | Arquivos                                                                        | Variáveis                                                                                         |
| ----- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| nginx | `api.pem`, `api.key` e `ca.pem` como `authorities.pem`, em `/etc/nginx/channel` | `API_UPSTREAM`, `CHANNEL_LISTEN` (ex.: `8443`), `PROXY_SHARED_SECRET`                             |
| API   |                                                                                 | `SITE_CERTIFICATE_NAME=site.internal`, `PROXY_SHARED_SECRET`                                      |
| Site  | `site.pem`, `site.key` e `ca.pem`                                               | `API_URL=https://api.internal:8443`, `API_CLIENT_CERT_FILE`, `API_CLIENT_KEY_FILE`, `API_CA_FILE` |

- O nome em `API_URL` precisa ser o do certificado da API, e o servidor do site precisa saber resolvê-lo.
- `PROXY_SHARED_SECRET` é próprio (`openssl rand -hex 32`) e nunca vai para o site.
- A porta da API só deve aceitar conexões do nginx, e a do nginx, só do site.

## Acompanhar a validade

Os certificados valem 90 dias, e a autoridade, 5 anos. Se um deles vencer, o site deixa de falar com a API. Troque com
pelo menos 30 dias de folga:

```bash
openssl x509 -noout -enddate -in site.pem
```

## Trocar um certificado

Emita outro com o mesmo nome. O antigo continua valendo até vencer, então não há pressa entre os passos.

- **Do site:** substitua `site.pem` e `site.key`. O servidor os lê de novo em até um minuto. Se os arquivos novos estiverem
  com defeito, ele continua com os antigos e escreve `api_certificate_unreadable` no log.
- **Da API:** substitua `api.pem` e `api.key` e rode `nginx -s reload`. Nenhuma conexão cai.

## Trocar a autoridade

Em três passos, para nenhum lado encontrar algo que ainda não conhece:

1. Crie a nova em outra pasta. Junte as duas em `authorities.pem` no nginx e em `ca.pem` no site
   (`cat antiga/ca.pem nova/ca.pem`). Recarregue o nginx.
2. Emita pela nova os certificados do site e da API e troque-os.
3. Quando os dois estiverem em uso, deixe só a nova nos dois arquivos e recarregue o nginx.

## Se uma chave vazou

- **`site.key`:** troque a autoridade sem o passo 1, com os dois lados de uma vez. O site para por alguns minutos. Troque também
  `BFF_SHARED_SECRET` e siga [Código comprometido no site](./compromised-code.md) se houver suspeita de acesso ao servidor.
- **`ca.key`:** o mesmo, e guarde a nova em outro lugar.
- **`PROXY_SHARED_SECRET`:** troque no nginx e na API juntos.

## Conferir

```bash
node --test infra/nginx/site-channel.test.mjs
```

Sobe o nginx com a configuração do projeto num container e confere cada recusa e a troca da autoridade. O CI faz o mesmo.

| Sintoma                                              | Causa provável                                                                         |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Entrar e publicar respondem 403 `E_UNSIGNED_REQUEST` | O nome no certificado não é o de `SITE_CERTIFICATE_NAME`, ou o segredo do proxy difere |
| nginx responde 400                                   | O site não apresentou certificado, ou ele venceu ou é de outra autoridade              |
| O site não conecta                                   | O nome em `API_URL` não é o do certificado da API                                      |
