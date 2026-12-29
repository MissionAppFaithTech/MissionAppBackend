# [ADR-0050]: Chave do Navegador e Recuperação da Renovação

## Dados

- **Status:** 🟢 Aceito
- **Data:** 2026-12-29
- **Proponentes:** [@Amaro-peter](https://github.com/Amaro-peter)

---

## Contexto e Problema

O [ADR-0049](./0049-sessoes-de-uso-unico-com-escritor-isolado.md) fez cada segredo de renovação valer uma vez só, sem tolerância. Numa rede ruim isso cobra caro: a troca acontece, a resposta se perde no caminho e a pessoa precisa entrar de novo, sem ter feito nada errado. No celular, em viagem ou em campo missionário, é uma situação comum.

Aceitar o mesmo segredo por alguns segundos resolveria a rede ruim, mas também atenderia quem tivesse copiado os cookies. Para distinguir os dois casos, a API precisa de algo que uma cópia não leva.

A questão central é: **como entregar de novo uma renovação perdida só ao navegador que a pediu, sem voltar a aceitar um segredo usado?**

## Decisão

### 1. Cada sessão pertence a uma chave do navegador

Ao entrar, o navegador cria um par de chaves ECDSA P-256 que não pode ser exportado. O site confere a assinatura de cada pedido sensível (RFC 9421) e só então informa à API, pelo canal que já o autentica, a impressão digital da chave (RFC 7638) em `x-missionapp-browser-key`. De qualquer outra origem, esse header é ignorado.

A impressão digital fica em `auth_sessions.browser_jkt`, no registro do escritor e no access token (`browser_jkt`). As três precisam coincidir.

O formulário de entrada e o de cadastro levam a mesma impressão digital **dentro** do conteúdo cifrado (`boundTo`). A sessão só é criada se a de dentro for igual à de fora.

### 2. Rotas assinadas

Duas políticas se somam às do ADR-0049:

| Política          | Uso                                                                                            | Sem a assinatura                                     |
| ----------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `signedLifecycle` | Entrar, cadastrar apoiador, renovar, conferir, retomar e sair                                  | 403 `E_UNSIGNED_REQUEST`, antes de conferir a senha  |
| `signedWrite`     | Encerrar todas as sessões e, nas próximas entregas, as mudanças sensíveis e o conteúdo público | 403 `E_UNSIGNED_REQUEST`, antes de consultar o banco |

### 3. Uma renovação perdida pode ser entregue de novo por 30 segundos

Ao trocar o segredo, o escritor guarda também uma cópia **cifrada** do novo (JWE `dir` + `A256GCM`), presa à conta, à sessão, ao navegador, à geração e ao segredo que foi trocado. A chave dessa cifra existe só na API; o escritor nunca a vê.

| Segredo apresentado                            | Conferir (`CHECK`) | Retomar (`RESUME`)      | Renovar (`ROTATE`)                |
| ---------------------------------------------- | ------------------ | ----------------------- | --------------------------------- |
| Atual, na hora de renovar                      | `current`          | Troca uma vez           | Troca                             |
| Atual, cedo demais                             | `current`          | 409 `E_REFRESH_NOT_DUE` | 409 `E_REFRESH_NOT_DUE`           |
| Anterior, há menos de 30 s                     | `recoverable`      | Os mesmos tokens        | Os mesmos tokens                  |
| Anterior há mais de 30 s, ou mais antigo ainda | `old`              | Encerra só esta sessão  | Encerra todas as sessões da conta |
| Sessão encerrada, vencida ou outro navegador   | 401                | 401                     | 401                               |

- A reentrega devolve **os mesmos** tokens, com os mesmos horários e identificadores. Nenhum prazo é estendido, nem o que restava ao segredo anterior.
- Conferir nunca escreve nada e nunca bloqueia a conta.
- Um segredo que nunca existiu encerra o pedido, não a conta: valor aleatório não é sinal de roubo.
- Só se renova nos últimos 45 segundos do access token, ou depois dele.
- A renovação, a conferência e a reentrega não consultam o PostgreSQL.

### 4. Chaves

- `REFRESH_RECOVERY_KEYS_JSON` e `REFRESH_RECOVERY_ACTIVE_KID` seguem o formato das chaves do access token, com exatamente 32 bytes, e são iguais em toda réplica.
- A API não sobe se duas das suas chaves forem iguais, mesmo escritas em formatos diferentes.
- Cada réplica confere, por uma cópia de prova sem dados de usuário, se tem a mesma chave que as outras. A que tiver outra responde 503 em `/health/ready` e sai do tráfego. Isso nunca é tratado como roubo. Trocar uma chave exige um `kid` novo.

## Justificativa

- **A cópia dos cookies não basta.** A chave privada fica no navegador e não pode ser lida nem pela própria página. Sem ela, não há assinatura, e sem assinatura não há renovação nem reentrega.
- **30 segundos cobrem uma queda de sinal** e cabem no limite de renovações da sessão: renovar, conferir e retomar são três pedidos.
- **Devolver os mesmos tokens** em vez de criar outros mantém uma única linha de renovações por sessão. Assim, um segredo antigo continua denunciando uma cópia.
- **Separar "chegou tarde" de "é roubo".** Quem retoma declara que perdeu uma resposta, e no pior caso perde só aquela sessão.

## Alternativas Consideradas

**1. Aceitar o segredo anterior por alguns segundos, sem chave**

Mais simples, mas atenderia igualmente a uma cópia.

**2. Um identificador de tentativa gerado pelo cliente**

Também seria copiado com o resto do pedido.

**3. Certificado no aparelho (mTLS) ou token vinculado ao TLS**

Os navegadores não oferecem uma forma utilizável para um site público.

**4. Calcular o segredo novo a partir do anterior (HMAC)**

Dispensaria a cópia, mas quem obtivesse a chave do cálculo derivaria todos os segredos seguintes.

## Consequências (Trade-offs)

### Positivas / Benefícios

- Uma renovação perdida se resolve sozinha, sem novo login.
- Duas abas ou duas réplicas com o mesmo segredo recebem o mesmo resultado, em vez de encerrar a conta.
- Entrar, renovar e sair deixam de depender só de cookies.

### Negativas / Riscos

- Apagar os dados do site no navegador apaga a chave: a pessoa entra de novo.
- O login direto na API, sem o servidor do site, deixa de existir. A coleção Bruno faz o papel do site em desenvolvimento.
- Mais uma chave para guardar e trocar.
- API e site precisam ser publicados juntos, e todos entram de novo uma vez.

Este ADR substitui no [ADR-0049](./0049-sessoes-de-uso-unico-com-escritor-isolado.md) a regra "sem janela de tolerância" (seção 3) e complementa o [ADR-0046](./0046-criptografia-pii-em-repouso-kms-e-envelope-anti-mitm-bff.md).

## Referências

- [RFC 9421](https://www.rfc-editor.org/rfc/rfc9421): assinatura de mensagens HTTP
- [RFC 7638](https://www.rfc-editor.org/rfc/rfc7638): impressão digital de uma chave JWK
- [RFC 7516](https://www.rfc-editor.org/rfc/rfc7516): conteúdo cifrado em JWE
- [RFC 9700](https://www.rfc-editor.org/rfc/rfc9700): boas práticas de segurança do OAuth 2.0
