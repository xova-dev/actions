import type { TestContext } from 'node:test'
import type { Fields } from './support/helpers.ts'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { evaluateExpression } from './support/expressions.ts'
import { action, fixture, root, workflow } from './support/helpers.ts'
import { check, plannedCheck } from './support/run-check.ts'
import { composite } from './support/run-composite.ts'

interface ConfigFixture {
  setup: Record<string, unknown>
  checks: Record<string, string>
  artifact: Record<string, unknown>
  npm?: Record<string, unknown>
  unknown?: unknown
}
function configured(t: TestContext, mutate: (config: ConfigFixture) => void = () => {}) {
  const project = fixture(t)
  const config = {
    schemaVersion: 1,
    setup: { 'install-command': ':' },
    checks: { full: 'node --check source.js' },
    artifact: { 'check-command': 'node --check source.js', 'build-command': 'mkdir -p site/.well-known && cp source.js site/index.html && cp source.js site/.well-known/metadata', 'output-directory': 'site' },
  }
  mutate(config)
  project.write('.github/xova.json', config)
  project.commit('chore: configure checks')
  return project
}

test('full checks run each declared Node row before recording evidence, docs-only checks skip them', (t) => {
  const project = fixture(t)
  const config = {
    schemaVersion: 1,
    setup: { 'install-command': ':', 'working-directory': 'app' },
    docs: {
      paths: ['docs/**'],
    },
    checks: {
      full: 'test ! -f fail-base',
      docs: ':',
      matrix: {
        command: 'echo "$XOVA_MATRIX_PROFILE" >> profiles && test ! -f "fail-$XOVA_MATRIX_PROFILE"',
        include: [
          { 'os': 'ubuntu-latest', 'node-version': '24.x', 'profile': 'full' },
          { 'os': 'windows-latest', 'node-version': '22.18.0', 'profile': 'platform' },
        ],
      },
    },
  }
  project.write('.github/xova.json', config)
  project.write('app/source.js', '')
  const base = project.commit('ci: configure compatibility checks')
  project.write('docs/guide.md', 'Guide')
  const sha = project.commit('docs: guide')
  const profiles = join(project.cwd, 'app/profiles')
  const docs = check(project, { 'detect-changes': true }, undefined, {
    event_name: 'push',
    event: { before: base },
  })
  assert.deepEqual(docs.outputs, { 'source-sha': sha, 'check-mode': 'docs' })
  assert.equal(existsSync(profiles), false)
  const marker = `Full code checks (.github/xova.json) at ${sha}`
  for (const full of [false, true]) {
    const nodes: string[] = []
    const run = check(project, { full }, (uses, inputs) => {
      if (uses.startsWith('actions/setup-node@'))
        nodes.push(inputs['node-version'])
    })
    assert.equal(run.status, 0, run.logs)
    assert.deepEqual(nodes.slice(-2), ['24.x', '22.18.0'])
    assert.equal(readFileSync(profiles, 'utf8'), full ? 'full\nfull\n' : 'full\nplatform\n')
    assert.deepEqual(run.outputs, { 'source-sha': sha, 'check-mode': 'full' })
    assert.deepEqual(run.steps.filter(step => step.name === marker), [
      run.steps.at(-1),
    ])
    rmSync(profiles)
  }
  project.write('app/fail-platform', '')
  const failed = check(project)
  assert.notEqual(failed.status, 0)
  assert.equal(failed.outputs['source-sha'], undefined)
  assert.equal(failed.steps.some(step => step.name === marker), false)
  rmSync(profiles)
  rmSync(join(project.cwd, 'app/fail-platform'))
  project.write('app/fail-base', '')
  assert.notEqual(check(project).status, 0)
  assert.equal(existsSync(profiles), false)

  const matrixProject = fixture(t)
  const { docs: docsCommand, matrix } = config.checks
  matrixProject.write('.github/xova.json', {
    ...config,
    checks: { docs: docsCommand, matrix },
  })
  matrixProject.write('app/source.js', '')
  const matrixBase = matrixProject.commit('ci: run only compatibility rows')
  matrixProject.write('docs/guide.md', 'Updated guide')
  const matrixSha = matrixProject.commit('docs: update guide')
  const reduced = check(matrixProject, { 'detect-changes': true }, undefined, {
    event_name: 'push',
    event: { before: matrixBase },
  })
  assert.equal(reduced.status, 0, reduced.logs)
  assert.deepEqual(reduced.outputs, { 'source-sha': matrixSha, 'check-mode': 'docs' })
  assert.equal(existsSync(join(matrixProject.cwd, 'app/profiles')), false)
  const nodes: string[] = []
  const onlyMatrix = check(matrixProject, {}, (uses, inputs) => {
    if (uses.startsWith('actions/setup-node@'))
      nodes.push(inputs['node-version'])
  })
  assert.equal(onlyMatrix.status, 0, onlyMatrix.logs)
  assert.deepEqual(nodes, ['24.x', '22.18.0'])
  assert.deepEqual(onlyMatrix.outputs, { 'source-sha': matrixSha, 'check-mode': 'full' })
  assert.equal(onlyMatrix.steps.at(-1)?.name, `Full code checks (.github/xova.json) at ${matrixSha}`)
})

test('base and matrix rows replace cache settings and retain the requested runtime', (t) => {
  const project = fixture(t)
  project.write('bin/uv', '#!/bin/bash\nprintf "%s\\n" "$UV_CACHE_DIR"\n')
  chmodSync(join(project.cwd, 'bin/uv'), 0o755)
  project.write('uv.lock', 'python')
  project.write('pnpm-lock.yaml', 'node')
  const row = { 'os': 'ubuntu-latest', 'node-version': '22' }
  const matrix = {
    cache: {
      npm: ['package.json', 'pnpm-lock.yaml'],
    },
    command: 'test -f installed',
    include: [
      row,
      {
        ...row,
        cache: { uv: 'uv.lock' },
      },
      { ...row, cache: {} },
    ],
  }
  project.write('.github/xova.json', {
    schemaVersion: 1,
    setup: {
      'toolchain': 'mise',
      'cache': { npm: 'unused.lock' },
      'install-command': 'touch installed',
    },
    checks: {
      cache: { pnpm: 'pnpm-lock.yaml' },
      full: 'test -f installed',
      matrix,
    },
  })
  project.commit('ci: check with several cache policies')
  const observed: string[] = []
  const result = check(project, {}, (uses, inputs) => {
    if (uses.startsWith('actions/setup-node@'))
      observed.push(`node-${inputs['node-version']}`)
    if (uses.startsWith('jdx/mise-action@'))
      observed.push('mise')
    if (uses.startsWith('actions/cache@')) {
      observed.push(inputs.key.startsWith('uv-')
        ? 'uv'
        : inputs.key.split('-').at(-2)!)
    }
  }, {}, {
    PATH: `${join(project.cwd, 'bin')}:${process.env.PATH}`,
    UV_CACHE_DIR: join(project.cwd, 'uv-downloads'),
  })
  assert.equal(result.status, 0, result.logs)
  assert.deepEqual(observed, [
    'mise',
    'pnpm',
    'mise',
    'node-22',
    'npm',
    'mise',
    'node-22',
    'uv',
    'mise',
    'node-22',
  ])
})

test('config-driven builds expose the checked artifact with the selected upload settings', (t) => {
  const project = configured(t)
  const uploads: Fields[] = []
  const built = check(project, { 'task': 'artifact', 'artifact-name': 'docs-api', 'retention-days': 3 }, (uses, inputs) => {
    if (uses.startsWith('actions/upload-artifact@')) {
      uploads.push(inputs)
      return { 'artifact-id': '749' }
    }
    return {}
  })
  assert.equal(built.status, 0, built.logs)
  assert.equal(built.outputs['source-sha'], project.git('rev-parse', 'HEAD'))
  assert.equal(built.outputs['artifact-id'], '749')
  assert.equal(built.outputs.ctx, undefined)
  assert.equal(built.outputs['check-mode'], undefined)
  assert.equal(uploads.length, 1)
  assert.equal(uploads[0].name, 'docs-api')
  assert.equal(uploads[0]['retention-days'], '3')
  assert.equal(uploads[0]['include-hidden-files'], 'true')
  assert.match(readFileSync(join(uploads[0].path, 'payload/.well-known/metadata'), 'utf8'), /answer/)
})

test('standalone artifact builds reject absent plans and skip unchanged inputs before setup', (t) => {
  const project = configured(t, (config) => {
    config.artifact['build-paths'] = ['source.js']
    config.setup['install-command'] = 'touch installed'
  })
  const base = project.git('rev-parse', 'HEAD')
  project.write('README.md', 'Documentation')
  const sha = project.commit('docs: update README')
  for (const task of ['code', 'artifact']) {
    const prepared = composite('prepare', project.cwd, {
      'task': task,
      'expected-sha': sha,
      'detect-changes': 'true',
      'base-sha': base,
    }, { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main' })
    assert.equal(prepared.status, 0, prepared.logs)
    const scheduled = evaluateExpression(workflow('artifact').jobs.artifact.if, { inputs: prepared.outputs })
    assert.equal(scheduled, task === 'code', 'Only an explicit skip may bypass the artifact job')
    const result = composite('artifact-build', project.cwd, { ctx: prepared.outputs.ctx }, {}, () => assert.fail('Unexpected setup or upload'))
    if (task === 'code') {
      assert.notEqual(result.status, 0)
      assert.match(result.logs, /requires a prepared artifact plan/)
    }
    else {
      assert.equal(result.status, 0, result.logs)
      assert.deepEqual(result.outputs, { 'source-sha': '', 'artifact-id': '' })
    }
    assert.equal(existsSync(join(project.cwd, 'installed')), false)
    assert.equal(existsSync(join(project.cwd, 'site')), false)
  }
})

test('an explicit full check without a check plan fails before checkout for a matrix-only project', (t) => {
  const project = fixture(t)
  project.write('.github/xova.json', {
    schemaVersion: 1,
    checks: {
      matrix: {
        command: 'true',
        include: [
          { 'os': 'ubuntu-latest', 'node-version': '24.x' },
        ],
      },
    },
    artifact: { 'check-command': 'true', 'build-command': 'true', 'output-directory': 'out' },
  })
  const sha = project.commit('test: configure matrix and artifact')
  const prepared = composite('prepare', project.cwd, { 'task': 'artifact', 'expected-sha': sha })
  assert.equal(prepared.status, 0, prepared.logs)
  const result = plannedCheck(project, { 'ctx': prepared.outputs.ctx, 'require-full-check': true }, {}, () => assert.fail('Unexpected checkout'))
  assert.equal(result.status, 1)
  assert.match(result.logs, /require a check plan/)
  assert.deepEqual(result.outputs, {})
})

test('an optional artifact reports skipped without running any build job steps', (t) => {
  const project = configured(t, (config) => {
    config.artifact['build-paths'] = ['source.js']
  })
  const base = project.git('rev-parse', 'HEAD')
  project.write('README.md', 'Documentation only')
  project.commit('docs: change readme')
  const result = check(project, { 'task': 'artifact', 'detect-changes': true }, undefined, {
    event_name: 'push',
    event: { before: base },
  })
  assert.equal(result.status, 0, result.logs)
  assert.deepEqual(result.steps, [])
  assert.deepEqual(result.outputs, { 'artifact-status': 'skipped', 'artifact-id': '', 'source-sha': '' })
})

test('check rejects absent, unknown and empty check plans before setup', (t) => {
  const project = configured(t)
  const prepared = composite('prepare', project.cwd, {
    'task': 'artifact',
    'expected-sha': project.git('rev-parse', 'HEAD'),
  })
  assert.equal(prepared.status, 0, prepared.logs)
  const ctx = JSON.parse(prepared.outputs.ctx)
  assert.equal(ctx.plan.check, null)
  for (const selection of [
    ctx.plan.check,
    { mode: 'other' },
    { mode: 'docs' },
  ]) {
    ctx.plan.check = selection
    const result = composite('check', project.cwd, {
      ctx: JSON.stringify(ctx),
    }, {}, () => assert.fail('Setup ran for an invalid check plan'))
    assert.notEqual(result.status, 0)
    assert.deepEqual(result.outputs, {})
  }
})

test('project checks and builds use the selected node while Xova commands use runner Node 24', (t) => {
  const project = configured(t, (config) => {
    config.setup['node-version'] = '22'
    config.setup.cache = {}
    config.setup['install-command'] = 'node probe.cjs install'
    config.checks.full = 'node probe.cjs check'
    config.artifact['check-command'] = 'node probe.cjs artifact-check'
    config.artifact['build-command'] = 'node probe.cjs build && mkdir site && cp source.js site/index.html'
  })
  // A distinct executable on PATH also exercises isolation on machines with only Node 24.
  project.write('bin/node', '#!/bin/sh\nexport PROJECT_NODE_SELECTED=yes\nexec "$PROJECT_NODE" "$@"\n')
  chmodSync(join(project.cwd, 'bin/node'), 0o755)
  project.write('probe.cjs', `
const assert = require('node:assert/strict')
assert.equal(process.env.PROJECT_NODE_SELECTED, 'yes')
if (process.env.XOVA_TEST_NODE22) assert.equal(process.versions.node.split('.')[0], '22')
require('node:fs').appendFileSync(process.env.RUNTIME_LOG, process.argv[2] + '\\n')
`)
  project.write('trace.cjs', `
if (process.argv[1]?.endsWith('/dist/cli.mjs')) {
  const assert = require('node:assert/strict')
  assert.equal(process.env.PROJECT_NODE_SELECTED, undefined)
  assert.equal(process.versions.node.split('.')[0], '24')
  require('node:fs').appendFileSync(process.env.RUNTIME_LOG, process.env.INPUT_COMMAND + '\\n')
}
`)
  project.commit('test: record runtime selection')
  const log = join(project.cwd, '.git/runtime.log')
  const env = {
    PROJECT_NODE: process.env.XOVA_TEST_NODE22 || process.execPath,
    RUNTIME_LOG: log,
    PATH: `${join(project.cwd, 'bin')}:${process.env.PATH}`,
    NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --require "${join(project.cwd, 'trace.cjs')}"`,
  }
  for (const task of ['code', 'artifact']) {
    const versions: string[] = []
    const result = check(project, { task }, (uses, inputs) => {
      if (uses.startsWith('actions/setup-node@'))
        versions.push(inputs['node-version'])
    }, {}, env)
    assert.equal(result.status, 0, result.logs)
    assert.deepEqual(versions, ['22'])
  }
  assert.deepEqual(readFileSync(log, 'utf8').trimEnd().split('\n'), [
    'install',
    'source',
    'check',
    'source',
    'install',
    'source',
    'artifact-check',
    'build',
    'artifact-pack',
    'source',
  ])
})

test('the shared check job stops invalid configuration, installation/check failures and changed sources before success', (t) => {
  for (const [name, mutate, task] of [
    [
      'invalid configuration',
      (config) => { config.unknown = true },
      'artifact',
    ],
    [
      'installation failure',
      (config) => { config.setup['install-command'] = 'exit 17' },
      'artifact',
    ],
    [
      'dirty installation',
      (config) => { config.setup['install-command'] = 'printf changed > source.js' },
      'artifact',
    ],
    [
      'documentation failure',
      (config) => { config.artifact['check-command'] = 'exit 18' },
      'artifact',
    ],
    [
      'dirty documentation',
      (config) => { config.artifact['build-command'] = 'mkdir site && cp source.js site/index.html && printf changed > source.js' },
      'artifact',
    ],
    [
      'code failure',
      (config) => { config.checks.full = 'exit 19' },
      'code',
    ],
    [
      'dirty code',
      (config) => { config.checks.full = 'printf changed > source.js' },
      'code',
    ],
  ] satisfies [string, (config: ConfigFixture) => void, string][]) {
    const project = configured(t, mutate)
    const result = check(project, { task }, (uses) => {
      assert.doesNotMatch(uses, /upload-artifact/, name)
      return {}
    })
    assert.notEqual(result.status, 0, name)
    assert.deepEqual(result.outputs, {}, name)
  }
  const wrongSource = configured(t)
  assert.notEqual(check(wrongSource, {
    'source-sha': 'b'.repeat(40),
  }).status, 0)
  assert.equal(existsSync(join(wrongSource.cwd, 'site')), false)
  for (const file of ['', ' ', 'missing.json']) {
    const project = configured(t, (config) => {
      config.setup['install-command'] = 'touch install-ran'
    })
    const rejected = check(project, { 'task': 'artifact', 'config-file': file })
    assert.notEqual(rejected.status, 0)
    assert.deepEqual(rejected.outputs, {})
    assert.equal(existsSync(join(project.cwd, 'install-ran')), false)
  }
})

test('code and docs checks accept incomplete commands belonging only to other tasks', (t) => {
  const code = configured(t, (config) => {
    config.npm = {}
    config.artifact = { provider: 'github-pages' }
  })
  const checked = check(code, { task: 'code' })
  assert.equal(checked.status, 0, checked.logs)
  assert.equal(checked.outputs['source-sha'], code.git('rev-parse', 'HEAD'))
  const docs = configured(t, (config) => {
    config.npm = {}
  })
  const built = check(docs, { task: 'artifact' })
  assert.equal(built.status, 0, built.logs)
  assert.equal(built.outputs['source-sha'], docs.git('rev-parse', 'HEAD'))
})

test('independent source guards reject installation and command mutations before successful outputs', (t) => {
  const mutations = [
    'printf changed > source.js',
    'printf changed > source.js && git add source.js && git restore --worktree source.js',
    'git -c commit.gpgsign=false commit --allow-empty -qm fixture',
  ]
  for (const task of ['code', 'artifact']) {
    for (const mutate of mutations) {
      const installed = configured(t, (config) => {
        config.setup['install-command'] = mutate
        config.checks.full = 'touch check-ran && git restore source.js'
        config.artifact['check-command'] = 'touch check-ran && git restore source.js'
      })
      const stopped = check(installed, { task }, (uses) => {
        assert.doesNotMatch(uses, /upload-artifact/)
        return {}
      })
      assert.notEqual(stopped.status, 0, `${task} / installation / ${mutate}`)
      assert.deepEqual(stopped.outputs, {})
      assert.equal(existsSync(join(installed.cwd, 'check-ran')), false)
      const checked = configured(t, (config) => {
        if (task === 'code')
          config.checks.full = mutate
        else config.artifact['check-command'] = mutate
      })
      const rejected = check(checked, { task }, (uses) => {
        assert.doesNotMatch(uses, /upload-artifact/)
        return {}
      })
      assert.notEqual(rejected.status, 0, `${task} / check / ${mutate}`)
      assert.deepEqual(rejected.outputs, {})
    }
  }
  const project = configured(t)
  const invalidID = check(project, { task: 'artifact' }, (uses) => {
    if (uses.startsWith('actions/upload-artifact@'))
      return { 'artifact-id': '0' }
  })
  assert.notEqual(invalidID.status, 0)
  assert.match(invalidID.logs, /positive numeric ID/)
  assert.deepEqual(invalidID.outputs, {})
  const changedAfterUpload = check(project, { task: 'artifact' }, (uses) => {
    if (uses.startsWith('actions/upload-artifact@'))
      project.write('.github/xova.json', '{}')
    return {}
  })
  assert.notEqual(changedAfterUpload.status, 0, changedAfterUpload.logs)
  assert.deepEqual(changedAfterUpload.outputs, {})
})

test('standard workflows expose only configuration and runtime selectors', () => {
  const ci = workflow('ci')
  assert.equal(ci.on.workflow_call.inputs['detect-changes'].default, true)
  assert.equal(ci.jobs.check.with.ctx, '${{ needs.plan.outputs.ctx }}')
  assert.equal(ci.jobs.build.steps.at(-1)?.with.ctx, '${{ needs.plan.outputs.ctx }}')
  const contracts = {
    ci: ['config-file', 'detect-changes', 'full'],
    tag: ['config-file', 'workflow-file'],
    prepare: [
      'task',
      'config-file',
      'source-sha',
      'require-reachable',
      'detect-changes',
    ],
    check: ['ctx', 'full', 'require-full-check'],
    artifact: ['ctx', 'artifact-name', 'retention-days'],
    publish: ['ctx', 'release-tag', 'release-artifact-id'],
    verify: [
      'ctx',
      'workflow-file',
      'wait-seconds',
      'lookup-only',
    ],
    deploy: [
      'ctx',
      'target',
      'release-tag',
      'artifact-id',
      'artifact-name',
    ],
  }
  for (const [name, keys] of Object.entries(contracts)) {
    const { inputs } = workflow(name).on.workflow_call
    assert.deepEqual(new Set(Object.keys(inputs)), new Set(keys))
    if ('ctx' in inputs)
      assert.equal(inputs.ctx.required, true)
    else assert.equal(inputs['config-file'].default, '.github/xova.json')
  }
  for (const retired of [
    'internal-check.yml',
    'deployment-base.yml',
    'release.yml',
    'ci-lookup.yml',
    'docs-deploy.yml',
    'docs-preview.yml',
  ])
    assert.equal(existsSync(join(root, '.github/workflows', retired)), false, retired)
  const publish = workflow('publish').jobs.npm
  assert.deepEqual(publish.permissions, { 'contents': 'read', 'id-token': 'write' })
  assert.deepEqual(workflow('publish').jobs['github-release'].permissions, { contents: 'write' })
  assert.equal(publish.environment, '${{ fromJSON(needs.source.outputs.config).npm.environment }}')
  assert.equal(publish.concurrency['cancel-in-progress'], false)
  assert.deepEqual(workflow('publish').jobs.source.permissions, { contents: 'read' })
})

test('code and docs use their selected install command, directory and cache', (t) => {
  for (const task of ['code', 'artifact']) {
    const project = configured(t, (config) => {
      config.setup.cache = { npm: 'package.json' }
      config.setup['install-command'] = 'touch code-installed'
      config.artifact['working-directory'] = 'guide'
      config.artifact['install-command'] = 'touch docs-installed'
      config.artifact.cache = {}
      config.checks.full = 'test -f code-installed && test -n "$NPM_CONFIG_CACHE"'
      config.artifact['check-command'] = 'test -f docs-installed'
    })
    project.write('guide/source.js', 'export const answer = 42')
    project.write('guide/package-lock.json', '{}')
    project.write('package-lock.json', '{}')
    project.commit('docs: add guide source')
    const caches: string[] = []
    const checked = check(project, { task }, (uses, inputs) => {
      if (uses.startsWith('actions/cache@'))
        caches.push(inputs.key)
      return {}
    })
    assert.equal(checked.status, 0, checked.logs)
    const hash = createHash('sha256').update(readFileSync(join(project.cwd, 'package.json'))).digest('hex')
    assert.deepEqual(caches, task === 'code'
      ? [`node-cache-fixture-os-${process.arch}-npm-${hash}`]
      : [])
    assert.equal(existsSync(join(project.cwd, 'guide/docs-installed')), task === 'artifact')
    assert.equal(existsSync(join(project.cwd, 'code-installed')), task === 'code')
  }
  const publishSetup = workflow('publish').jobs.npm.steps.find(step => step.uses === '$/actions/setup')
  assert.ok(publishSetup)
  assert.match(publishSetup.with.cache, /\.setup\.cache/)
  assert.equal(publishSetup.with['cache-pnpm-verification'], undefined)
  assert.equal(action('check').runs.steps.find(step => step.uses === '$/actions/setup')!.with['cache-pnpm-verification'], 'true')
})

test('checks detect the lockfile in their own install directory when cache is omitted', (t) => {
  const project = configured(t, (config) => {
    config.artifact['working-directory'] = 'user guide'
  })
  project.write('package-lock.json', '{}')
  project.write('user guide/package-lock.json', '{}')
  project.write('user guide/npm-shrinkwrap.json', '{"lockfileVersion":3}')
  project.write('user guide/source.js', 'export const answer = 42')
  project.commit('test: configure independent installs')
  for (const [task, lock] of [
    ['code', 'package-lock.json'],
    ['artifact', 'user guide/npm-shrinkwrap.json'],
  ]) {
    const caches: string[] = []
    const checked = check(project, { task }, (uses, inputs) => {
      if (uses.startsWith('actions/cache@'))
        caches.push(inputs.key)
      return {}
    })
    assert.equal(checked.status, 0, checked.logs)
    const hash = createHash('sha256').update(readFileSync(join(project.cwd, lock))).digest('hex')
    assert.deepEqual(caches, [`node-cache-fixture-os-${process.arch}-npm-${hash}`])
  }
})
