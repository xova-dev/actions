import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { check } from './check.mjs'
import { fixture, root, workflow } from './helpers.mjs'

function configured(t, mutate = () => {}) {
  const project = fixture(t)
  const config = {
    schemaVersion: 1,
    setup: { 'install-command': ':' },
    code: { 'check-command': 'node --check source.js' },
    artifact: { 'check-command': 'node --check source.js', 'build-command': 'mkdir -p site/.well-known && cp source.js site/index.html && cp source.js site/.well-known/metadata', 'output-directory': 'site' },
  }
  mutate(config)
  project.write('.github/xova.json', config)
  project.commit('chore: configure checks')
  return project
}

test('config-driven builds expose the checked artifact with the selected upload settings', (t) => {
  const project = configured(t)
  const uploads = []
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
  assert.equal(built.outputs['full-code-check-required'], '')
  assert.equal(uploads.length, 1)
  assert.equal(uploads[0].name, 'docs-api')
  assert.equal(uploads[0]['retention-days'], '3')
  assert.equal(uploads[0]['include-hidden-files'], 'true')
  assert.match(readFileSync(join(uploads[0].path, 'payload/.well-known/metadata'), 'utf8'), /answer/)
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
      (config) => { config.code['check-command'] = 'exit 19' },
      'code',
    ],
    [
      'dirty code',
      (config) => { config.code['check-command'] = 'printf changed > source.js' },
      'code',
    ],
  ]) {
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
    config.code = {}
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
        config.code['check-command'] = 'touch check-ran && git restore source.js'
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
        config[task]['check-command'] = mutate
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
  for (const job of [ci.jobs.check, ci.jobs.build])
    assert.equal(job.with['detect-changes'], '${{ inputs.detect-changes }}')
  const contracts = {
    'ci': ['config-file', 'detect-changes'],
    'tag': ['config-file', 'workflow-file'],
    'check': [
      'task',
      'config-file',
      'source-sha',
      'require-reachable',
      'detect-changes',
      'artifact-name',
      'retention-days',
    ],
    'publish': [
      'config-file',
      'release-tag',
      'expected-sha',
      'release-artifact-id',
    ],
    'check-ci': [
      'config-file',
      'workflow-file',
      'wait-seconds',
      'run-check-on-miss',
    ],
    'deploy': [
      'config-file',
      'target',
      'source-sha',
      'release-tag',
      'artifact-id',
      'artifact-name',
    ],
  }
  for (const [name, keys] of Object.entries(contracts)) {
    const { inputs } = workflow(name).on.workflow_call
    assert.deepEqual(new Set(Object.keys(inputs)), new Set(keys))
    assert.equal(inputs['config-file'].default, '.github/xova.json')
  }
  for (const retired of [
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
      config.code['check-command'] = 'test -f code-installed && test -n "$NPM_CONFIG_CACHE"'
      config.artifact['check-command'] = 'test -f docs-installed'
    })
    project.write('guide/source.js', 'export const answer = 42')
    project.write('guide/package-lock.json', '{}')
    project.write('package-lock.json', '{}')
    project.commit('docs: add guide source')
    const caches = []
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
  assert.match(publishSetup.with.cache, /\.setup\.cache/)
  assert.equal(publishSetup.with['cache-pnpm-verification'], undefined)
  assert.equal(workflow('check').jobs.check.steps.find(step => step.uses === '$/actions/setup').with['cache-pnpm-verification'], 'true')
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
    const caches = []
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
