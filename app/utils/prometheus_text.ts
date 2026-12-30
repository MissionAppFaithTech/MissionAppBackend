type Sample = { labels?: Record<string, string>; value: number | boolean | null | undefined }

export type Metric = { name: string; type: 'gauge' | 'counter'; samples: Sample[] }

const labelsOf = (labels: Record<string, string> = {}) => {
  const pairs = Object.entries(labels).map(([name, value]) => `${name}=${JSON.stringify(value)}`)
  return pairs.length > 0 ? `{${pairs.join(',')}}` : ''
}

/**
 * Escreve medidas no formato de texto que o Prometheus lê. O que não pôde ser medido (`null`)
 * fica de fora: um zero inventado esconderia o problema.
 *
 * @param metrics Medidas; os rótulos são só nomes fixos do código.
 * @returns O corpo da resposta.
 * @example
 * prometheusText([{ name: 'up', type: 'gauge', samples: [{ value: true }] }])
 */
export function prometheusText(metrics: Metric[]): string {
  const lines = metrics.flatMap(({ name, type, samples }) => {
    const known = samples.filter(({ value }) => value !== null && value !== undefined)
    if (known.length === 0) return []
    return [
      `# TYPE ${name} ${type}`,
      ...known.map(({ labels, value }) => `${name}${labelsOf(labels)} ${Number(value)}`),
    ]
  })
  return `${lines.join('\n')}\n`
}
