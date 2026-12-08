import assert from 'node:assert/strict'
import { chmodSync, cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { branchEligibility } from '../src/branch-deployment.ts'
import { evaluateExpression } from './support/expressions.ts'
import { fixture, root, workflow } from './support/helpers.ts'
import { check, plannedCheck, runJob } from './support/run-check.ts'
import { composite } from './support/run-composite.ts'

test('two components build and deploy independently across a cancelled push, an obsolete rerun and an uncertain upload', (t) => {
  const project = fixture(t)
  project.write('.git/info/exclude', '/runner/\n/site-output/\n/installed\n/step-output\n')
  const remote = join(project.cwd, '.git', 'github.json')
  const save = (state: object) => writeFileSync(remote, JSON.stringify(state))
  const load = () => JSON.parse(readFileSync(remote, 'utf8'))
  save({ head: '', records: [], nextId: 1 })
  // The real cli is used in the workflow. Only the remote GitHub API is replaced.
  project.write('.git/bin/api.cjs', `
const fs = require('node:fs')
const path = require('node:path')
const state = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../github.json')))
const url = new URL(process.argv[2], 'https://api.invalid/')
if (state.historyError && url.pathname.includes(state.historyError.path)) {
  console.error(state.historyError.message)
  process.exit(1)
}
if (url.searchParams.has('environment')) {
  const target = state.records.filter(record => record.environment === url.searchParams.get('environment'))
  console.log(JSON.stringify(target.slice(-1)))
} else if (url.pathname.endsWith('/statuses')) {
  const id = Number(url.pathname.split('/').at(-2))
  console.log(JSON.stringify(state.records.find(record => record.id === id).statuses))
} else if (url.pathname.includes('/actions/jobs/')) {
  const id = Number(url.pathname.split('/').at(-1))
  console.log(JSON.stringify(state.records.find(record => record.id === id).job))
} else {
  throw Error(url.pathname)
}`)
  project.write('.git/bin/gh', `#!/bin/sh\ntest "$1" = api || exit 1\nshift\nexec node "$(dirname "$0")/api.cjs" "$@"\n`)
  chmodSync(join(project.cwd, '.git/bin/gh'), 0o755)
  const previousPath = process.env.PATH
  process.env.PATH = `${join(project.cwd, '.git/bin')}:${previousPath}`
  t.after(() => {
    process.env.PATH = previousPath
  })
  cpSync(join(root, 'test/fixtures/multi-site/.github'), join(project.cwd, '.github'), { recursive: true })
  for (const site of ['handbook', 'api']) {
    const path = `.github/xova-${site}.json`
    const config = JSON.parse(readFileSync(join(project.cwd, path), 'utf8'))
    config.checks = { full: 'node --check source.js' }
    config.setup = { 'install-command': 'touch installed' }
    Object.assign(config.artifact, { 'check-command': `test -s sites/${site}/page`, 'build-command': `mkdir -p site-output && cp sites/${site}/page site-output/index.html`, 'output-directory': 'site-output' })
    project.write(path, config)
    project.write(`sites/${site}/page`, 'original')
  }
  const original = project.commit('docs: initial sites')
  function push(sha: string) {
    save({
      ...load(),
      head: sha,
    })
  }
  function eligible(sha: string) {
    return branchEligibility({
      EXPECTED_SHA: sha,
      GITHUB_SHA: sha,
      GITHUB_REPOSITORY: 'fixture/project',
      GITHUB_EVENT_NAME: 'push',
      GITHUB_REF: 'refs/heads/main',
      BRANCH: 'main',
    }, (path) => {
      assert.equal(path, 'repos/fixture/project/git/ref/heads/main')
      return {
        object: { sha: load().head },
      }
    }).eligible === 'true'
  }
  function deployment(sha: string, site: string, state: string, upload: string) {
    const history = load()
    const id = history.nextId++
    history.records.push({
      id,
      sha,
      task: 'deploy',
      environment: `docs-${site}`,
      statuses: [
        { state, log_url: `https://github.com/fixture/project/actions/runs/1/job/${id}` },
      ],
      job: {
        conclusion: state,
        head_sha: sha,
        steps: [
          { name: `Deploy .github/xova-${site}.json to cloudflare-workers at ${sha}`, conclusion: upload },
        ],
      },
    })
    save(history)
  }
  function build(site: string, before: string, eventName = 'push', ref = 'refs/heads/main', detectChanges = true) {
    const buildInputs = { 'task': 'artifact', 'config-file': `.github/xova-${site}.json`, 'detect-changes': detectChanges }
    const result = check(project, buildInputs, () => ({}), {
      ref,
      event_name: eventName,
      event: { before },
    })
    assert.equal(result.status, 0, result.logs)
    return result.outputs
  }
  push(original)
  for (const site of ['handbook', 'api']) {
    assert.equal(build(site, original)['artifact-status'], 'built')
    deployment(original, site, 'success', 'success')
  }
  project.write('sites/handbook/page', 'new handbook')
  const a = project.commit('docs: new handbook')
  push(a)
  const oldBuild = build('handbook', original)
  project.write('tests.txt', 'unrelated')
  const b = project.commit('test: unrelated change')
  push(b)
  assert.equal(build('handbook', a)['artifact-status'], 'built')
  rmSync(join(project.cwd, 'installed'))
  const skipped = build('api', a)
  assert.equal(existsSync(join(project.cwd, 'installed')), false)
  assert.equal(skipped['artifact-status'], 'skipped')
  assert.equal(skipped['artifact-id'], '')
  assert.equal(build('api', a, 'push', 'refs/tags/v1')['artifact-status'], 'built')
  for (const event of ['workflow_dispatch', 'schedule']) {
    assert.equal(build('api', '', event)['artifact-status'], 'skipped')
    assert.equal(build('handbook', '', event)['artifact-status'], 'built')
  }
  function historyError(path: string, message: string) {
    save({
      ...load(),
      historyError: { path, message },
    })
  }
  for (const path of ['/deployments', '/statuses', '/actions/jobs/']) {
    historyError(path, 'gh: Resource not accessible by integration (HTTP 403)')
    const history = composite('prepare', project.cwd, {
      'task': 'ci',
      'expected-sha': b,
      'config-file': '.github/xova-api.json',
      'detect-changes': true,
    }, { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main' })
    assert.equal(history.status, 0, history.logs)
    assert.match(history.logs, /::warning::.*full artifact build/)
    assert.equal(JSON.parse(history.outputs.ctx).previous.deployment.status, 'unknown')
  }
  assert.equal(build('api', a)['artifact-status'], 'built')
  const ci = workflow('ci').jobs
  const github = {
    sha: b,
    token: '',
    event: {
      before: a,
      pull_request: {
        base: { sha: '' },
      },
    },
  }
  const inputs = { 'config-file': '.github/xova-api.json', 'detect-changes': true }
  const env = { GITHUB_SHA: b, GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main' }
  function ciPlan() {
    const summary = join(project.cwd, '.git', 'fixture-job-summary')
    writeFileSync(summary, '')
    const plan = runJob(ci.plan, project, { inputs, github }, env, () => ({}))
    assert.equal(plan.status, 0, plan.logs)
    const ctx = JSON.parse(plan.outputs.ctx)
    assert.equal(evaluateExpression(ci.build.if, {
      github,
      cancelled: () => false,
      needs: {
        plan: { result: 'success', outputs: plan.outputs },
        check: {
          result: 'success',
          outputs: { 'source-sha': b },
        },
      },
    }), ctx.plan.artifact.required)
    assert.equal(/^Planned delivery stages: deploy$/m.test(readFileSync(summary, 'utf8')), ctx.plan.artifact.required)
    return ctx
  }
  historyError('/deployments', 'gh: API rate limit exceeded (HTTP 403)')
  assert.equal(ciPlan().plan.artifact.required, true)
  assert.equal(build('api', a)['artifact-status'], 'built')
  historyError('/deployments', 'gh: Service Unavailable (HTTP 503)')
  const fallback = ciPlan()
  assert.equal(fallback.plan.artifact.required, true)
  assert.equal(fallback.previous.deployment.status, 'unknown')
  const checked = plannedCheck(project, {
    ctx: JSON.stringify(fallback),
  }, env, () => ({}))
  assert.equal(checked.status, 0, checked.logs)
  assert.deepEqual(checked.outputs, { 'source-sha': b, 'check-mode': 'full' })
  assert.equal(build('api', a)['artifact-status'], 'built')
  assert.equal(build('api', a, 'push', 'refs/heads/main', false)['artifact-status'], 'built')
  assert.equal(build('api', b, 'push', 'refs/heads/topic')['artifact-status'], 'skipped')
  assert.equal(build('api', b, 'push', 'refs/tags/v1')['artifact-status'], 'built')
  assert.equal(build('api', '', 'pull_request', 'refs/pull/1/merge')['artifact-status'], 'built')
  // A custom caller uses the same artifact task without any history input.
  const customInputs = { 'config-file': '.github/xova-api.json', 'task': 'artifact', 'detect-changes': true }
  const pushEvent = {
    ref: 'refs/heads/main',
    event_name: 'push',
    event: { before: b },
  }
  const configPath = join(project.cwd, customInputs['config-file'])
  const config = JSON.parse(readFileSync(configPath, 'utf8'))
  save({
    ...load(),
    historyError: null,
  })
  const unchanged = ciPlan()
  assert.deepEqual(unchanged.previous.deployment, { status: 'confirmed', sha: original })
  assert.deepEqual(unchanged.plan.artifact, { required: false, reason: 'No configured build input changed' })
  assert.equal(check(project, customInputs, undefined, pushEvent).outputs['artifact-status'], 'skipped')
  assert.equal(eligible(b), true)
  deployment(b, 'handbook', 'success', 'success')
  assert.equal(eligible(oldBuild['source-sha']), false)
  assert.equal(build('handbook', a)['artifact-status'], 'skipped')
  // Actions can report success after every provider step was skipped.
  deployment(a, 'handbook', 'success', 'skipped')
  assert.equal(build('handbook', b)['artifact-status'], 'built')
  for (const state of ['in_progress', 'failure']) {
    deployment(b, 'handbook', state, 'failure')
    assert.equal(build('handbook', b)['artifact-status'], 'built')
  }
  deployment('f'.repeat(40), 'handbook', 'success', 'success')
  assert.equal(build('handbook', b)['artifact-status'], 'built')
  historyError('/deployments', 'unexpected history lookup')
  for (const artifact of [
    { ...config.artifact, provider: 'none' },
    { ...config.artifact, 'build-paths': [] },
  ]) {
    project.write(customInputs['config-file'], { ...config, artifact })
    project.commit('ci: change artifact settings')
    const result = check(project, customInputs, undefined, pushEvent)
    assert.equal(result.status, 0, result.logs)
    assert.equal(result.outputs['artifact-status'], 'built')
  }
})
