# [ADR-0054]: Entrada dos Visitantes e Ensaio Local

## Dados

- **Status:** 🟢 Aceito
- **Data:** 2026-12-30
- **Proponentes:** [@Amaro-peter](https://github.com/Amaro-peter)

---

## Contexto e Problema

Os limites por endereço são contados no Dragonfly ([ADR-0047](./0047-limites-de-producao-e-capacidade-de-senha.md)). Com ele fora do ar, cada réplica conta sozinha. E o site só conhece o endereço de quem visita se algo na frente dele o informar sem deixar a pessoa mentir.

Também não havia como ver tudo junto (site, API, workers, certificados e limites) antes de ter um servidor.

A questão central é: **o que fica entre a internet e o site, e como ensaiar uma instalação inteira nesta máquina?**

## Decisão

### 1. Um nginx na entrada

É o único serviço com porta aberta para a internet. Cuida do HTTPS, redireciona HTTP e recusa domínios que não são nossos.

| Limite por endereço        | Ritmo         | Reserva |
| -------------------------- | ------------- | ------- |
| Páginas e dados            | 1.000/segundo | 500     |
| Entrar e cadastrar         | 134/segundo   | 100     |
| Scripts, estilos e imagens | sem limite    |         |

- **São os números da API**, para nunca recusar quem ela aceitaria: uma igreja inteira pode dividir um endereço. Limites por conta, e-mail e navegador continuam só na API.
- **Não dependem do Dragonfly.** A contagem fica na memória do nginx.
- A recusa responde 429, `Retry-After: 5` e "Tente novamente em instantes", no mesmo formato do site.
- O endereço de quem visita é sempre reescrito. Headers internos vindos de fora são apagados.
- O log não guarda a parte do endereço depois do `?`: o link de recuperação de senha leva um código de uso único.

### 2. Um ensaio local

`just stack-up` sobe a instalação inteira em containers, com dados e senhas próprios: entrada, site, API, workers, cofre de chaves, bancos e armazenamento. As imagens são as mesmas do deploy.

- **Nada nele alcança a internet.** Os e-mails da API param numa caixa local.
- **Cada serviço só enxerga o que usa.** O site não alcança o banco, e a entrada não alcança a API.
- **A autoridade que o navegador aceita só vale para `missionapp.localhost`.** Mesmo com a chave dela, ninguém imita outro site nem um endereço IP.

O desenvolvimento do dia a dia continua sem nginx nem certificados.

## Alternativas Consideradas

**1. Limites menores que os da API**

Parariam um ataque antes, mas um evento grande atrás de um só endereço veria recusas.

**2. Certificados e nginx também no desenvolvimento**

Mais parecido com a produção, porém todo início dependeria deles.

## Consequências (Trade-offs)

### Positivas

- Existe um limite por endereço mesmo com o Dragonfly parado.
- Uma troca de versão, uma queda ou um certificado novo podem ser ensaiados antes.

### Negativas / Riscos

- Com mais de um nginx, cada um conta sozinho.
- Uma CDN na frente mudaria o endereço que o nginx vê. É preciso configurar `set_real_ip_from` antes.
- O ensaio usa cerca de 5 GB de memória, e não mede capacidade: isso exige o servidor de verdade.

## Referências

- [Guia do ensaio](../../operations/local-stack.md)
- [nginx: ngx_http_limit_req_module](https://nginx.org/en/docs/http/ngx_http_limit_req_module.html)
- [RFC 5280, seção 4.2.1.10](https://www.rfc-editor.org/rfc/rfc5280#section-4.2.1.10): limites de nomes numa autoridade
