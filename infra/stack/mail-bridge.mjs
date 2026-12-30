/**
 * Faz o papel do Resend no ensaio: recebe o e-mail da API e o entrega na caixa local (Mailpit),
 * que se abre no navegador. Nada sai desta máquina.
 */
import { createServer } from 'node:http'

const MAILPIT = 'http://mailpit:8025/api/v1/send'

/** `Nome <endereço>`, ou só o endereço. */
function address(text) {
  const [, name, email] = /^(.*)<([^<>]+)>$/.exec(text.trim()) ?? [undefined, '', text.trim()]
  return { Email: email, Name: name.replaceAll('"', '').trim() }
}

async function deliver(mail) {
  const response = await fetch(MAILPIT, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      From: address(mail.from),
      To: [mail.to].flat().map(address),
      Subject: mail.subject,
      HTML: mail.html,
      Text: mail.text,
      Attachments: (mail.attachments ?? []).map(({ content, filename, content_id: id }) => ({
        Content: content,
        Filename: filename,
        ...(id ? { ContentID: id } : {}),
      })),
    }),
  })
  if (!response.ok) throw new Error(`Mailpit: ${response.status} ${await response.text()}`)
  return (await response.json()).ID
}

const server = createServer(async (request, response) => {
  try {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const id = await deliver(JSON.parse(Buffer.concat(chunks).toString()))
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id }))
  } catch (error) {
    console.error(error.message)
    response.writeHead(500).end()
  }
})
server.listen(4010)
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0))
