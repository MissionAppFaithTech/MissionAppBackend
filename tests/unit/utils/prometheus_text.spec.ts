import { prometheusText } from '#utils/prometheus_text'
import { test } from '@japa/runner'

test.group('prometheusText', () => {
  test('escreve o tipo uma vez e cada medida com os seus rótulos', ({ assert }) => {
    const text = prometheusText([
      {
        name: 'missionapp_service_up',
        type: 'gauge',
        samples: [
          { labels: { service: 'kms' }, value: true },
          { labels: { service: 'main' }, value: false },
        ],
      },
      { name: 'missionapp_total', type: 'counter', samples: [{ value: 12.5 }] },
    ])
    assert.equal(
      text,
      '# TYPE missionapp_service_up gauge\n' +
        'missionapp_service_up{service="kms"} 1\n' +
        'missionapp_service_up{service="main"} 0\n' +
        '# TYPE missionapp_total counter\n' +
        'missionapp_total 12.5\n'
    )
  })

  test('o que não pôde ser medido fica de fora, e zero não', ({ assert }) => {
    const text = prometheusText([
      { name: 'desconhecida', type: 'gauge', samples: [{ value: null }, { value: undefined }] },
      { name: 'zero', type: 'gauge', samples: [{ value: null }, { value: 0 }] },
    ])
    assert.equal(text, '# TYPE zero gauge\nzero 0\n')
  })

  test('aspas e quebras de linha num rótulo não quebram o formato', ({ assert }) => {
    const text = prometheusText([
      { name: 'x', type: 'gauge', samples: [{ labels: { a: 'b"c\nd\\' }, value: 1 }] },
    ])
    assert.equal(text, '# TYPE x gauge\nx{a="b\\"c\\nd\\\\"} 1\n')
  })
})
