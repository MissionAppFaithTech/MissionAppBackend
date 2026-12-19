import { emailMask } from '#utils/email_mask'
import { test } from '@japa/runner'

test.group('emailMask', () => {
  test('{label}')
    .with([
      {
        label: 'mantém os dois primeiros caracteres e o domínio',
        input: 'joao.silva@example.com',
        expected: 'jo***@example.com',
      },
      {
        label: 'nome curto mostra só o primeiro caractere',
        input: 'ab@example.com',
        expected: 'a***@example.com',
      },
      { label: 'nome de um caractere', input: 'a@example.com', expected: 'a***@example.com' },
      {
        label: 'a máscara tem tamanho fixo e não revela o comprimento do nome',
        input: 'nome.bem.comprido.mesmo@example.com',
        expected: 'no***@example.com',
      },
      { label: 'sem arroba é todo mascarado', input: 'invalido', expected: '***' },
    ])
    .run(({ assert }, row) => {
      assert.equal(emailMask(row.input), row.expected)
    })
})
