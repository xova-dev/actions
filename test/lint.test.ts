import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { parse, stringify } from 'yaml'
import { fixture, output, root } from './support/helpers.ts'

function lintFixture(t: TestContext) {
  const project = fixture(t)
  const workflow = 'on: push\njobs:\n  check:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n'
  project.write('.github/workflows/check.yml', workflow)
  project.write('examples/sample/.github/workflows/check.yml', workflow)
  project.write('examples/npm-package/node_modules/old-package/package.json', {})
  const action = readFileSync(join(root, 'actions/artifact-pack/action.yml'), 'utf8')
  project.write('actions/fixture/action.yml', action)
  const lint = () => spawnSync(process.execPath, [
    join(root, 'scripts/lint-actions.ts'),
  ], {
    cwd: project.cwd,
    encoding: 'utf8',
    timeout: 30000,
  })
  return { ...project, lint, action }
}

test('lint rejects malformed composite metadata including nested action.yaml definitions', (t) => {
  const project = lintFixture(t)
  const valid = project.lint()
  assert.equal(valid.status, 0, output(valid))
  const mutations: ((definition: { runs: { steps: Record<string, unknown>[] }, inputs: Record<string, Record<string, unknown>> }) => void)[] = [
    (definition) => { delete definition.runs.steps[0].uses },
    (definition) => { definition.runs.steps[0]['working-directroy'] = '.' },
    (definition) => { definition.inputs['expected-sha'].required = 'sometimes' },
  ]
  for (const mutate of mutations) {
    const definition = parse(project.action)
    mutate(definition)
    project.write('actions/nested/group/action.yaml', stringify(definition))
    const rejected = project.lint()
    assert.notEqual(rejected.status, 0, 'Invalid composite action passed lint')
    assert.match(output(rejected), /actions\/nested\/group\/action.yaml/)
  }
})

test('lint still reports workflow errors when composite metadata is valid', (t) => {
  const project = lintFixture(t)
  project.write('examples/sample/.github/workflows/check.yml', 'on: push\njobs:\n  check:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n        invalid: value\n')
  const rejected = project.lint()
  assert.notEqual(rejected.status, 0)
  assert.match(output(rejected), /examples\/sample\/\.github\/workflows\/check.yml/)
})

test('lint resolves local example workflows in the consumer layout and validates their required inputs', (t) => {
  const project = lintFixture(t)
  project.write('examples/sample/.github/workflows/checks.yml', 'on:\n  workflow_call:\n    inputs:\n      source-sha:\n        type: string\n        required: true\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n')
  const caller = 'on: push\njobs:\n  check:\n    uses: ./.github/workflows/checks.yml\n'
  project.write('examples/sample/.github/workflows/check.yml', caller)
  const rejected = project.lint()
  assert.notEqual(rejected.status, 0)
  assert.match(output(rejected), /source-sha/)
  project.write('examples/sample/.github/workflows/check.yml', `${caller}    with:\n      source-sha: fixture\n`)
  const accepted = project.lint()
  assert.equal(accepted.status, 0, output(accepted))
})
