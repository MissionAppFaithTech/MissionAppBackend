import { test } from '@japa/runner'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'

const FOLDER = fileURLToPath(new URL('../../../.github/workflows/', import.meta.url))

type Step = { uses?: string; run?: string; with?: Record<string, unknown> }
type Job = { permissions?: unknown; steps: Step[] }
type Workflow = { on: unknown; permissions?: unknown; jobs: Record<string, Job> }

const workflows = readdirSync(FOLDER).map((file) => {
  const text = readFileSync(join(FOLDER, file), 'utf8')
  return { file, text, content: parse(text) as Workflow }
})
const jobs = workflows.flatMap(({ file, content }) =>
  Object.entries(content.jobs).map(([name, job]) => ({ job, where: `${file} > ${name}` }))
)
const steps = jobs.flatMap(({ job, where }) => job.steps.map((step) => ({ step, where })))

/** `dono/ação@<commit completo> # v1.2.3`: uma tag pode passar a apontar para outro código. */
const PINNED = /uses:\s+[\w.-]+(?:\/[\w.-]+)+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/

test.group('Workflows do GitHub Actions', () => {
  test('toda action está presa a um commit completo, com a versão ao lado', ({ assert }) => {
    const loose = workflows.flatMap(({ file, text }) =>
      text
        .split('\n')
        .filter((line) => /^\s*(?:#\s*)?(?:- )?uses:/.test(line) && !PINNED.test(line.trimEnd()))
        .map((line) => `${file}: ${line.trim()}`)
    )
    assert.deepEqual(loose, [])
  })

  test('nenhum job herda permissões: cada um declara as suas', ({ assert }) => {
    for (const { file, content } of workflows) assert.deepEqual(content.permissions, {}, file)
    for (const { job, where } of jobs) {
      assert.isObject(job.permissions, where)
      const levels = Object.values(job.permissions as object)
      assert.isNotEmpty(levels, where)
      for (const level of levels) assert.include(['read', 'write'], level, where)
    }
  })

  test('nenhum código de fora roda com os segredos do repositório', ({ assert }) => {
    for (const { file, text } of workflows) assert.notInclude(text, 'pull_request_target', file)
  })

  test('o checkout não deixa o token gravado para os passos seguintes', ({ assert }) => {
    for (const { step, where } of steps) {
      if (!step.uses?.startsWith('actions/checkout@')) continue
      assert.isFalse(step.with?.['persist-credentials'], where)
    }
  })

  test('toda instalação segue o lockfile e confere os pacotes', ({ assert }) => {
    const installs = steps.flatMap(({ step, where }) =>
      (step.run ?? '')
        .split('\n')
        .filter((line) => /\bpnpm (?:install|i)\b/.test(line))
        .map((line) => ({ line, where }))
    )
    assert.isNotEmpty(installs)
    for (const { line, where } of installs) {
      assert.include(line, '--frozen-lockfile', where)
      assert.notInclude(line, 'verify-store-integrity=false', where)
    }
  })
})
