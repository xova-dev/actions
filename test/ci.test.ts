import type { TestContext } from 'node:test'
import type { Action, Fixture, Step, Workflow } from './support/helpers.ts'
import assert from 'node:assert/strict'
import { cpSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { evaluateExpression, interpolate } from './support/expressions.ts'
import { action, copyExample, fixture, output, root, runStep, workflow } from './support/helpers.ts'
import { check, plannedCheck, runJob } from './support/run-check.ts'
import { composite } from './support/run-composite.ts'

const e = (value: string) => `$` + `{{ ${value} }}`
const uploadedId = '12345678901'

function assertReadOnlyBoundary(ci: Workflow, shared: Workflow, definition: Action, setup = action('setup')) {
  assert.deepEqual(ci.permissions, { contents: 'read' })
  assert.deepEqual(shared.jobs.check.permissions, { contents: 'read' })
  assert.equal(workflow('prepare').jobs.plan.steps.find(step => step.id === 'prepare')?.uses, '$/actions/prepare')
  assert.equal(ci.env, undefined)
  assert.equal(shared.env, undefined)
  const allowed = new Set([
    'actions/checkout',
    'actions/setup-node',
    'pnpm/action-setup',
    'astral-sh/setup-uv',
    'jdx/mise-action',
    'actions/cache',
    'actions/cache/restore',
    'actions/cache/save',
    'actions/upload-artifact',
    'actions/download-artifact',
  ])
  const local: Record<string, Action> = {
    'artifact-pack': definition,
    'check': action('check'),
    'artifact-build': action('artifact-build'),
    'artifact-restore': action('artifact-restore'),
    setup,
    'prepare': action('prepare'),
    'cli': action('cli'),
  }
  function inspect(steps: Step[]) {
    for (const step of steps) {
      if (!step.uses)
        continue
      if (step.uses.startsWith('$/actions/') || step.uses.startsWith('./actions/')) {
        const dependency = local[step.uses.slice('$/actions/'.length)]
        assert.ok(dependency, `Unexpected local action in CI integration: ${step.uses}`)
        if (step.uses === '$/actions/prepare' || step.uses === '$/actions/cli') {
          assert.equal(dependency.runs.using, 'node24')
          continue
        }
        assert.equal(dependency.runs.using, 'composite')
        inspect(dependency.runs.steps)
      }
      else {
        assert.ok(allowed.has(step.uses.split('@')[0]), `Unexpected action in CI integration: ${step.uses}`)
      }
    }
  }
  for (const kind of ['code', 'docs']) {
    assert.equal(ci.jobs[kind].uses, `./.github/workflows/${kind === 'code'
      ? 'check'
      : 'artifact'}.yml`)
    assert.equal(ci.jobs[kind].needs, 'plan')
  }
  for (const job of [
    ci.jobs.manual,
    workflow('ci').jobs.check,
    workflow('ci').jobs.build,
    ci.jobs.code,
    ci.jobs.docs,
    ci.jobs.verify,
    ...Object.values(shared.jobs),
    workflow('prepare').jobs.plan,
    workflow('artifact').jobs.artifact,
  ]) {
    assert.equal(job.environment, undefined)
    assert.equal(job.secrets, undefined)
    assert.equal(job.env, undefined)
    assert.equal(job['continue-on-error'], undefined)
    if (job.permissions && Object.keys(job.permissions).length)
      assert.deepEqual(job.permissions, { contents: 'read' })
    inspect(job.steps || [])
  }
}

test('CI runs code/docs checks in parallel and verifies both outputs and the downloaded artifact', () => {
  const ci = workflow('internal-ci')
  assert.equal(ci.jobs.plan.with['config-file'], '.github/xova-ci.json')
  assert.equal(ci.jobs.code.with.ctx, ci.jobs.docs.with.ctx)
  const config = JSON.parse(readFileSync(join(root, ci.jobs.plan.with['config-file']), 'utf8'))
  assert.equal(config.setup.toolchain, 'mise')
  assert.equal(config.setup['install-command'], 'pnpm install --frozen-lockfile')
  assert.equal(config.setup.cache, undefined)
  assert.equal(config.artifact['install-command'], ':')
  assert.equal(config.npm, undefined)
  const verify = ci.jobs.verify
  assert.deepEqual(verify.needs, ['code', 'docs'])
  const restore = verify.steps.find(step => step.id === 'restore')
  assert.ok(restore)
  assert.equal(verify.steps.some(step => step.uses?.startsWith('actions/checkout@')), false)
  const setupNode = verify.steps.slice(0, verify.steps.indexOf(restore)).find(step => step.uses?.startsWith('actions/setup-node@'))
  assert.equal(setupNode, undefined)
  assert.equal(restore.uses, '$/actions/artifact-restore')
  assert.deepEqual(restore.with, {
    'expected-sha': e('github.sha'),
    'artifact-id': e('needs.docs.outputs.artifact-id'),
  })
  assert.deepEqual(verify.steps.at(-1)?.env, {
    CODE_SOURCE_SHA: e('needs.code.outputs.source-sha'),
    CHECK_MODE: e('needs.code.outputs.check-mode'),
    DOCS_SOURCE_SHA: e('needs.docs.outputs.source-sha'),
    PAYLOAD_DIRECTORY: e('steps.restore.outputs.payload-directory'),
  })
  assertReadOnlyBoundary(ci, workflow('check'), action('artifact-pack'))
})

test('CI integration rejects nested publishers, elevated grants and production environments', () => {
  for (const mutate of [
    ({ definition }) => definition.runs.steps.push({ uses: '$/actions/publish-npm' } as Step),
    ({ shared }) => { shared.jobs.check.permissions = { contents: 'write' } },
    ({ shared }) => { shared.jobs.matrix.steps.push({ uses: './.github/workflows/publish.yml' } as Step) },
    ({ setup }) => { setup.runs.steps.push({ uses: '$/actions/publish-npm' } as Step) },
    ({ ci }) => { ci.jobs.code.permissions = { 'id-token': 'write' } },
    ({ ci }) => { ci.jobs.docs.environment = 'production' },
    ({ ci }) => { ci.jobs.verify.environment = 'production' },
  ] satisfies ((graph: { ci: Workflow, shared: Workflow, definition: Action, setup: Action }) => void)[]) {
    const graph = {
      ci: workflow('internal-ci'),
      shared: workflow('check'),
      definition: action('artifact-pack'),
      setup: action('setup'),
    }
    mutate(graph)
    assert.throws(() => assertReadOnlyBoundary(graph.ci, graph.shared, graph.definition, graph.setup))
  }
})

test('a failed plan fails the required check before checkout or project commands', (t) => {
  const project = fixture(t)
  const job = workflow('ci').jobs.check
  const scope = {
    cancelled: () => false,
    needs: {
      plan: {
        result: 'failure',
        outputs: { ctx: '' },
      },
    },
  }
  assert.equal(evaluateExpression(job.if, scope), true)
  const result = runJob(workflow('check').jobs.check, project, {
    inputs: { ctx: '' },
  }, {}, () => assert.fail('Project checkout ran after plan failure'))
  assert.equal(result.status, 1)
  assert.equal(result.outputs['source-sha'], undefined)
})

test('example verification gates standard CI on PRs and pushes while dispatch runs only the standalone project check', (t) => {
  const { manual, toolkit, verify } = workflow('internal-ci').jobs
  assert.equal(manual.uses, './.github/workflows/check.yml')
  assert.equal(workflow('prepare').on.workflow_call.inputs['detect-changes'].default, false)
  assert.equal(manual.with.ctx, e('needs.manual-plan.outputs.ctx'))
  assert.equal(toolkit.uses, './.github/workflows/ci.yml')
  assert.equal(toolkit.needs, 'verify')
  assert.doesNotMatch(toolkit.if, /always|cancelled|failure|success\(/)
  assert.deepEqual(toolkit.permissions, { contents: 'read', actions: 'read', deployments: 'read' })
  assert.equal(manual.secrets, undefined)
  const secrets: Record<string, string> = Object.fromEntries(['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'].map(name => [name, name]))
  assert.ok(typeof toolkit.secrets === 'object')
  assert.deepEqual(Object.keys(toolkit.secrets).sort(), Object.keys(secrets).sort())
  for (const event_name of ['pull_request', 'push', 'workflow_dispatch']) {
    const scope = {
      github: { event_name },
      secrets,
    }
    assert.equal(evaluateExpression(toolkit.if, scope), event_name !== 'workflow_dispatch')
    assert.equal(evaluateExpression(manual.if, scope), event_name === 'workflow_dispatch')
    for (const [name, expression] of Object.entries(toolkit.secrets)) {
      assert.equal(evaluateExpression(expression, scope), event_name === 'push'
        ? secrets[name]
        : '')
    }
  }
  const project = fixture(t)
  for (const [code, docs] of [
    ['failure', 'success'],
    ['success', 'failure'],
    ['skipped', 'success'],
  ]) {
    const scope = {
      needs: {
        code: { result: code },
        docs: { result: docs },
      },
      cancelled: () => false,
    }
    assert.equal(evaluateExpression(verify.if, scope), true)
    const result = runJob(verify, project, scope, {}, () => assert.fail('Restore ran after a failed example'))
    assert.match(result.logs, /Both example workflows must succeed/)
    assert.notEqual(result.status, 0)
  }
  assert.equal(evaluateExpression(verify.steps[0].if, {
    needs: {
      code: { result: 'success' },
      docs: { result: 'success' },
    },
  }), false)
})

test('the Worker build skips its docs test only after a completed full project check', (t) => {
  const ci = workflow('ci')
  const configFile = ci.on.workflow_call.inputs['config-file'].default
  assert.ok(typeof configFile === 'string')
  const config = JSON.parse(readFileSync(join(root, configFile), 'utf8'))
  assert.equal(config.checks.full, 'pnpm build:check && pnpm typecheck && pnpm test && pnpm lint')
  assert.equal(config.artifact['build-command'], 'pnpm docs:build:worker')
  assert.equal(config.artifact['deployment-branch'], 'main')
  const project = fixture(t)
  project.write('test/docs.test.ts', 'process.exitCode = 23')
  for (const mode of ['full', 'docs', '']) {
    const previous = evaluateExpression(ci.jobs.build.steps.at(-1)!.env.XOVA_CHECK_MODE, {
      needs: {
        check: {
          outputs: { 'check-mode': mode },
        },
      },
    })
    const result = runStep(config.artifact['check-command'], project.cwd, {
      XOVA_CHECK_MODE: String(previous),
    })
    assert.equal(result.status === 0, mode === 'full', result.stderr)
  }
  assert.equal(workflow('artifact').jobs.artifact.steps.at(-1)!.env?.XOVA_CHECK_MODE, undefined)
})

test('a new CI run supersedes only an earlier run on the same pull request', () => {
  const { concurrency } = workflow('internal-ci')
  function policy(event: string, ref: string, runId: number, number?: number) {
    const context = {
      github: {
        event_name: event,
        event: { number },
        ref,
        run_id: runId,
      },
    }
    return {
      group: interpolate(concurrency.group, context),
      cancel: evaluateExpression(concurrency['cancel-in-progress'], context),
    }
  }
  const pr = policy('pull_request', 'refs/pull/7/merge', 10, 7)
  assert.equal(pr.cancel, true)
  assert.deepEqual(policy('pull_request', 'refs/pull/7/merge', 11, 7), pr)
  assert.notEqual(policy('pull_request', 'refs/pull/8/merge', 12, 8).group, pr.group)
  for (const event of ['push', 'workflow_dispatch']) {
    const first = policy(event, 'refs/heads/main', 20)
    assert.equal(first.cancel, false)
    assert.notEqual(policy(event, 'refs/heads/main', 21).group, first.group)
  }
})

function project(t: TestContext) {
  const value = fixture(t)
  value.write('.github/xova-ci.json', readFileSync(join(root, '.github/xova-ci.json'), 'utf8'))
  copyExample('monorepo', join(value.cwd, 'examples/monorepo'))
  value.commit('test: configure workflow integration')
  return value
}

function runPaths(project: Fixture) {
  const ci = workflow('internal-ci')
  const sha = project.git('rev-parse', 'HEAD')
  const prepared = composite('prepare', project.cwd, { ...ci.jobs.plan.with, 'expected-sha': sha })
  assert.equal(prepared.status, 0, prepared.logs)
  const ctx = prepared.outputs.ctx
  const code = plannedCheck(project, { ctx }, { GITHUB_SHA: sha }, (uses) => {
    assert.doesNotMatch(uses, /upload-artifact/, 'The code path uploaded a documentation artifact')
    return {}
  })
  assert.equal(code.status, 0, code.logs)
  assert.equal(code.outputs['artifact-id'], undefined)
  let artifact: string | undefined
  const docs = runJob(workflow('artifact').jobs.artifact, project, {
    inputs: { ctx, 'artifact-name': '', 'retention-days': 7 },
  }, { GITHUB_SHA: sha }, (uses, values) => {
    if (uses.startsWith('actions/upload-artifact@')) {
      assert.equal(values['include-hidden-files'], 'true')
      assert.equal(artifact, undefined, 'The docs path uploaded more than one artifact')
      artifact = values.path
      return { 'artifact-id': uploadedId }
    }
    return {}
  })
  assert.equal(docs.status, 0, docs.logs)
  assert.ok(artifact)
  return {
    CODE_SOURCE_SHA: code.outputs['source-sha'],
    CHECK_MODE: code.outputs['check-mode'],
    DOCS_SOURCE_SHA: docs.outputs['source-sha'],
    GITHUB_SHA: sha,
    artifact,
    artifactId: docs.outputs['artifact-id'],
  }
}

function verify(cwd: string, { artifact, artifactId, ...env }: ReturnType<typeof runPaths> & NodeJS.ProcessEnv) {
  const restored = composite('artifact-restore', cwd, { 'expected-sha': env.GITHUB_SHA, 'artifact-id': artifactId }, env, (uses, options) => {
    assert.match(uses, /^actions\/download-artifact@/)
    assert.equal(options['artifact-ids'], uploadedId, 'Unexpected artifact ID reached download')
    cpSync(artifact, options.path, { recursive: true })
    return { 'download-path': options.path }
  })
  if (restored.status !== 0)
    return { ...restored, restored: false }
  const result = runStep(workflow('internal-ci').jobs.verify.steps.at(-1)!.run, cwd, { ...env, PAYLOAD_DIRECTORY: restored.outputs['payload-directory'] })
  assert.ok(result)
  return {
    status: result.status,
    logs: output(result),
    restored: true,
  }
}

test('the shared code path runs the workspace tests and rejects a broken core dependency', (t) => {
  const value = project(t)
  value.write('examples/monorepo/packages/core/index.mjs', 'export const answer = 41\n')
  const sha = value.commit('test: break the example export')
  const failed = check(value, {
    'config-file': workflow('internal-ci').jobs.plan.with['config-file'],
    'source-sha': sha,
  })
  assert.notEqual(failed.status, 0, failed.logs)
  assert.match(failed.logs, /widget uses the core answer/)
  assert.match(failed.logs, /AssertionError/)
  assert.deepEqual(failed.outputs, {})
})

test('the shared CI verifier accepts real workflow outputs and rejects missing/wrong receipts and altered artifacts', (t) => {
  const value = project(t)
  const env = runPaths(value)
  const verified = verify(value.cwd, env)
  assert.equal(verified.status, 0, verified.logs)
  for (const changed of [
    { CODE_SOURCE_SHA: '' },
    {
      CODE_SOURCE_SHA: 'b'.repeat(40),
    },
    { CHECK_MODE: '' },
    { CHECK_MODE: 'docs' },
    { DOCS_SOURCE_SHA: '' },
    {
      DOCS_SOURCE_SHA: 'b'.repeat(40),
    },
    { GITHUB_SHA: '' },
    { GITHUB_SHA: 'invalid' },
    { GITHUB_REPOSITORY: 'other/project' },
  ]) {
    const rejected = verify(value.cwd, {
      ...env,
      ...changed,
    })
    assert.notEqual(rejected.status, 0, JSON.stringify(changed))
  }
  const metadataPath = join(env.artifact, 'source.json')
  const metadata = readFileSync(metadataPath, 'utf8')
  writeFileSync(metadataPath, JSON.stringify({
    ...JSON.parse(metadata),
    sha: 'b'.repeat(40),
  }))
  assert.notEqual(verify(value.cwd, env).status, 0)
  writeFileSync(metadataPath, metadata)
  writeFileSync(join(env.artifact, 'payload/.well-known/security.txt'), 'changed hidden bytes')
  const changed = verify(value.cwd, env)
  assert.notEqual(changed.status, 0)
  assert.match(changed.logs, /digest/)
})

test('the verifier also rejects unexpected HTML and hidden content with valid artifact digests', (t) => {
  for (const [before, after] of [
    ['Documentation', 'Unexpected'],
    ['security@example.invalid', 'other@example.invalid'],
  ]) {
    const value = project(t)
    const builder = 'examples/monorepo/apps/docs/build.mjs'
    value.write(builder, readFileSync(join(value.cwd, builder), 'utf8').replaceAll(before, after))
    value.commit('test: produce unexpected documentation')
    const env = runPaths(value)
    const result = verify(value.cwd, env)
    assert.equal(result.restored, true, result.logs)
    assert.notEqual(result.status, 0)
  }
})
