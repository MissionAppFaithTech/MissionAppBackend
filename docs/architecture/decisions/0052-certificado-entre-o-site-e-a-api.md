# [ADR-0052]: Certificado entre o Site e a API

## Dados

- **Status:** 🟢 Aceito
- **Data:** 2026-12-30
- **Proponentes:** [@Amaro-peter](https://github.com/Amaro-peter)

---

## Contexto e Problema

A API reconhece o servidor do site por um segredo compartilhado ([ADR-0032](./0032-ip-do-usuario-repassado-pelo-bff-com-segredo-compartilhado.md)). Depois do [ADR-0050](./0050-chave-do-navegador-e-recuperacao-da-renovacao.md), quem é reconhecido como o site também declara qual navegador assinou um pedido. É muita confiança para um texto que vai em todos os pedidos.

A questão central é: **como a API pode ter certeza de que fala com o servidor do site, e o site de que fala com a API?**

## Decisão

Os dois lados apresentam certificados de uma autoridade privada nossa (mTLS, só TLS 1.3). Um **nginx** na frente da API recebe as conexões do site.

| Quem  | O que confere                                                                                                  |
| ----- | -------------------------------------------------------------------------------------------------------------- |
| nginx | O certificado foi emitido pela nossa autoridade, está na validade e serve para um cliente                      |
| API   | O pedido passou pelo nginx, e o certificado tem o **nome de serviço** do site                                  |
| Site  | O certificado da API é da nossa autoridade e tem o nome do endereço chamado. Nenhum redirecionamento é seguido |

O nginx repassa o certificado inteiro em `x-missionapp-client-certificate` e prova que foi ele com `x-missionapp-proxy-secret`, um segredo que o site não conhece. Os dois headers são sempre reescritos: o que vier de fora com esses nomes é descartado.

A API só trata um pedido como do site com as três provas: o segredo do site, o do nginx e o nome certo no certificado. Vale para tudo o que dependia do segredo do ADR-0032, inclusive o IP repassado e as rotas assinadas.

`SITE_CERTIFICATE_NAME` e `PROXY_SHARED_SECRET` são obrigatórios em produção: sem eles, a API não sobe. Em desenvolvimento, sem eles, vale só o segredo do site.

## Justificativa

- **O nome é conferido na API, não no nginx.** O nginx só lê o nome antigo do certificado (CN), que é texto livre. O Node lê os nomes de serviço (SAN), que são os que valem, sem módulo extra para manter.
- **O segredo do nginx** impede que alguém com acesso à rede interna fale direto com a API e invente o certificado.
- **Os arquivos podem ser trocados com tudo no ar:** o site os lê de novo em até um minuto, e o nginx, ao recarregar. Durante a troca, a autoridade antiga e a nova valem juntas.

## Alternativas Consideradas

**1. A própria API conferir a conexão**

Menos um componente, e nenhum header em que confiar. Mas a API passaria a cuidar de TLS e da recarga dos arquivos.

**2. Caddy no lugar do nginx**

Confere os nomes de serviço sozinho e tem uma configuração menor. O nginx é mais conhecido e está disponível em mais hospedagens, e a conferência na API cobre a diferença.

**3. Manter só o segredo**

Não distingue o site de quem copiou o segredo, e o site não tem como saber se fala mesmo com a API.

## Consequências (Trade-offs)

### Positivas

- Um segredo copiado não basta para se passar pelo site.
- Um certificado válido de outro serviço nosso também não.

### Negativas / Riscos

- Mais um componente em produção, e certificados que vencem: sem renovação, o site para de falar com a API. O [guia de operação](../../operations/site-certificate.md) diz como acompanhar e trocar.
- A chave da autoridade emite qualquer identidade. Ela fica fora dos servidores.
- A troca é entre serviços: nada muda para quem usa o site.

## Referências

- [nginx: ngx_http_ssl_module](https://nginx.org/en/docs/http/ngx_http_ssl_module.html)
- [Node.js: X509Certificate](https://nodejs.org/api/crypto.html#class-x509certificate)
- [RFC 8446](https://www.rfc-editor.org/rfc/rfc8446): TLS 1.3
- [RFC 9525](https://www.rfc-editor.org/rfc/rfc9525): identidade de serviço em certificados
