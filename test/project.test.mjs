import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, readFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { check } from './check.mjs'
import { composite } from './composite.mjs'
import { actionStep, fixture, linkReleaseIt, output, root, runStep, stubNpmPublication, workflow } from './helpers.mjs'

function settings() {
  return {
    schemaVersion: 1,
    setup: { 'install-command': ':' },
    code: {
      'check-command': 'node --check source.js',
      'docs-only-command': 'true',
      'docs-only-paths': ['docs/**', 'README.md'],
    },
    npm: { 'verify-command': 'mkdir dist && cp source.js dist/index.js' },
    artifact: {
      'provider': 'github-pages',
      'check-command': 'node --check source.js',
      'build-command': 'mkdir site && cp source.js site/index.html',
      'output-directory': 'site',
    },
  }
}
function configured(t, config = settings()) {
  const project = fixture(t)
  project.write('.github/xova.json', config)
  const sha = project.commit('chore: configure project')
  const read = (task = 'code', inputs = {}, env = {}) => composite('project-config', project.cwd, {
    task,
    'expected-sha': project.git('rev-parse', 'HEAD'),
    ...inputs,
  }, env)
  return { ...project, sha, read }
}

test('project configuration supplies shared defaults and remains independent of toolkit dependencies', (t) => {
  const project = configured(t)
  const toolkit = join(project.cwd, 'downloaded-toolkit')
  for (const name of ['lib', 'dist']) cpSync(join(root, name), join(toolkit, name), { recursive: true })
  const result = runStep(actionStep('project-config', 'config').run, project.cwd, {
    XOVA_ACTION_PATH: join(toolkit, 'actions/project-config'),
    CONFIG_FILE: '.github/xova.json',
    EXPECTED_SHA: project.sha,
    PROJECT_TASK: 'code',
  })
  assert.equal(result.status, 0, output(result))
  assert.equal(existsSync(join(toolkit, 'node_modules')), false)
  const parsed = project.read()
  assert.equal(parsed.status, 0, parsed.logs)
  const config = JSON.parse(parsed.outputs.config)
  assert.equal(config.setup.toolchain, 'node')
  assert.equal(config.artifact['install-command'], ':')
  assert.equal(config.artifact['working-directory'], config.setup['working-directory'])
  assert.equal(parsed.outputs['source-sha'], project.sha)
})

test('source guards run without configuration readers or unrelated runtime bundles', (t) => {
  const project = configured(t)
  const toolkit = 'source-toolkit'
  for (const name of ['cli.mjs', 'git.mjs'])
    project.write(`${toolkit}/lib/${name}`, readFileSync(join(root, 'lib', name), 'utf8'))
  project.write(`${toolkit}/actions/check-source/action.yml`, readFileSync(join(root, 'actions/check-source/action.yml'), 'utf8'))
  const checked = runStep(actionStep('check-source', 'source').run, project.cwd, {
    XOVA_ACTION_PATH: join(project.cwd, toolkit, 'actions/check-source'),
    EXPECTED_SHA: project.sha,
  })
  assert.equal(checked.status, 0, output(checked))
  assert.equal(readFileSync(join(project.cwd, 'step-output'), 'utf8'), `source-sha=${project.sha}\n`)
})

test('project-config reports the rejected field and exports no outputs', (t) => {
  const config = settings()
  config.setup.toolchain = 'unknown'
  const result = configured(t, config).read()
  assert.notEqual(result.status, 0)
  assert.match(result.logs, /Invalid project configuration at \/setup\/toolchain/)
  assert.deepEqual(result.outputs, {})
})

test('configuration must belong to the exact clean tracked source and stay within the repository', (t) => {
  const project = configured(t)
  assert.notEqual(project.read('code', {
    'expected-sha': 'a'.repeat(40),
  }).status, 0)
  project.write('untracked.json', settings())
  assert.notEqual(project.read('code', { 'config-file': 'untracked.json' }).status, 0)
  project.write('.github/xov*.json', settings())
  assert.notEqual(project.read('code', { 'config-file': '.github/xov*.json' }).status, 0, 'A filename must not be interpreted as a Git pathspec')
  const outside = configured(t)
  symlinkSync(join(outside.cwd, '.github/xova.json'), join(project.cwd, 'external.json'))
  assert.notEqual(project.read('code', { 'config-file': 'external.json' }).status, 0)
  project.write('.github/xova.json', {
    ...settings(),
    setup: { 'install-command': 'touch not-executed' },
  })
  assert.notEqual(project.read().status, 0)
  assert.equal(existsSync(join(project.cwd, 'not-executed')), false)
})

test('docs-only optimization handles real changes and never replaces final-candidate checks', (t) => {
  for (const [file, changed] of [
    ['docs/guide.md', 'false'],
    ['README.md', 'false'],
    ['source.js', 'true'],
    ['.github/xova.json', 'true'],
  ]) {
    const project = configured(t)
    project.write(file, file.endsWith('.json')
      ? {
          ...settings(),
          setup: { 'node-version': '26' },
        }
      : 'changed')
    project.commit('docs: or source changes')
    const inputs = { 'detect-changes': 'true', 'base-sha': project.sha }
    const ordinary = project.read('code', inputs, { GITHUB_EVENT_NAME: 'push' })
    assert.equal(ordinary.status, 0, ordinary.logs)
    assert.equal(ordinary.outputs['full-code-check-required'], changed, file)
    const release = project.read('publish', inputs)
    assert.equal(release.status, 0, release.logs)
    assert.equal(release.outputs['full-code-check-required'], 'true')
  }
  const renamed = configured(t)
  renamed.write('docs/README.md', 'documentation')
  renamed.git('mv', 'source.js', 'docs/source.js')
  renamed.commit('docs: move source')
  assert.equal(renamed.read('code', { 'detect-changes': 'true', 'base-sha': renamed.sha }, { GITHUB_EVENT_NAME: 'push' }).outputs['full-code-check-required'], 'true')
  const tagged = configured(t)
  tagged.write('docs/guide.md', 'documentation')
  tagged.commit('docs: tagged candidate')
  for (const env of [
    { GITHUB_EVENT_NAME: 'release' },
    { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/tags/v0.1.0' },
    { GITHUB_EVENT_NAME: 'workflow_dispatch' },
  ])
    assert.equal(tagged.read('code', { 'detect-changes': 'true', 'base-sha': tagged.sha }, env).outputs['full-code-check-required'], 'true')
})

test('missing bases, empty diffs and manual runs conservatively retain complete code checks', (t) => {
  const project = configured(t)
  for (const base of [
    '',
    '0'.repeat(40),
    'b'.repeat(40),
    project.sha,
  ]) {
    const result = project.read('code', { 'detect-changes': 'true', 'base-sha': base })
    assert.equal(result.status, 0, result.logs)
    assert.equal(result.outputs['full-code-check-required'], 'true')
  }
  const invalid = project.read('typo')
  assert.notEqual(invalid.status, 0)
})

test('artifact selection matches changed site inputs across push and PR diffs', (t) => {
  const config = JSON.parse(readFileSync(join(root, '.github/xova.json'), 'utf8'))
  const project = configured(t, config)
  project.write('.git/info/exclude', '/runner/\n')
  const select = (base, event = 'push') => project.read('artifact', {
    'detect-changes': 'true',
    'base-sha': base,
  }, {
    GITHUB_EVENT_NAME: event,
    GITHUB_REF: event === 'pull_request'
      ? 'refs/pull/1/merge'
      : 'refs/heads/topic',
  }).outputs['artifact-build-required']
  assert.equal(select(project.sha), 'false')
  for (const base of [
    '',
    'invalid',
    '0'.repeat(40),
    'f'.repeat(40),
  ])
    assert.equal(select(base), 'true')
  const unrelatedRoot = project.git('commit-tree', 'HEAD^{tree}', '-m', 'Independent root')
  assert.equal(select(unrelatedRoot, 'pull_request'), 'true')
  assert.equal(select('', 'workflow_dispatch'), 'true')
  project.write('.github/workflows/ci.yml', 'name: Project CI')
  project.commit('ci: update standard entry')
  assert.equal(select(project.sha, 'pull_request'), 'false')
  project.write('lib/npm.mjs', '// change')
  const code = project.commit('fix: unrelated package logic')
  assert.equal(select(project.sha), 'false')
  project.write('examples/monorepo/.github/workflows/tag.yml', 'name: example')
  const docs = project.commit('docs: update embedded example')
  assert.equal(select(project.sha), 'true')
  project.git('mv', 'examples/monorepo/.github/workflows/tag.yml', 'sample.yml')
  project.commit('docs: remove embedded example')
  assert.equal(select(docs), 'true')
  project.git('checkout', '-qb', 'feature', code)
  project.write('test/package.test.mjs', '// unrelated test')
  project.commit('test: package')
  assert.equal(select(docs, 'pull_request'), 'false')
  project.write('.github/xova.json', {
    ...config,
    setup: { 'install-command': ':' },
  })
  project.commit('ci: update site configuration')
  assert.equal(select(docs, 'pull_request'), 'true')
})

test('artifact selection builds when matching deleted paths exceed a megabyte', (t) => {
  const config = settings()
  config.artifact['build-paths'] = ['docs/**']
  const project = configured(t, config)
  // Give the baseline a large docs tree without creating thousands of working files.
  const blob = project.git('rev-parse', 'HEAD:source.js')
  const entries = Array.from({ length: 11000 }, (_, i) => `100644 blob ${blob}\t${'a'.repeat(100)}-${i}.md\n`)
  const docs = execFileSync('git', ['mktree'], {
    cwd: project.cwd,
    input: entries.join(''),
    encoding: 'utf8',
  }).trim()
  project.git('read-tree', '--prefix=docs/', docs)
  const baseline = project.git('commit-tree', project.git('write-tree'), '-m', 'Previous site')
  project.git('read-tree', 'HEAD')

  const result = project.read('artifact', { 'detect-changes': 'true', 'base-sha': baseline }, { GITHUB_EVENT_NAME: 'push' })
  assert.equal(result.status, 0, result.logs)
  assert.equal(result.outputs['artifact-build-required'], 'true')
})

test('configuration uses the action default and rejects empty or missing file selections', (t) => {
  const project = configured(t)
  assert.equal(project.read('publish').status, 0)
  for (const value of ['', '  ', 'missing.json']) {
    const rejected = project.read('publish', { 'config-file': value })
    assert.notEqual(rejected.status, 0, value)
    assert.deepEqual(rejected.outputs, {})
  }
  const unconfigured = configured(t)
  unconfigured.git('rm', '.github/xova.json')
  unconfigured.commit('chore: remove configuration')
  const missing = unconfigured.read('publish')
  assert.notEqual(missing.status, 0)
  assert.match(missing.logs, /ENOENT/)
  assert.deepEqual(missing.outputs, {})
})

test('configured publication builds, tests and publishes the same bytes through native release-it', (t) => {
  const project = configured(t)
  project.git('tag', '-f', 'v0.1.0')
  linkReleaseIt(project.cwd)
  const resolved = project.read('publish')
  assert.equal(resolved.status, 0, resolved.logs)
  const { npm } = JSON.parse(resolved.outputs.config)
  const published = composite('publish-npm', project.cwd, {
    ...npm,
    'release-tag': 'v0.1.0',
    'expected-sha': project.sha,
    'tarball-verify-command': 'test -f "$TARBALL"',
  }, {
    ...stubNpmPublication(project),
    GITHUB_SHA: project.sha,
    GITHUB_REF: 'refs/tags/v0.1.0',
  })
  assert.equal(published.status, 0, published.logs)
  const record = JSON.parse(readFileSync(join(project.cwd, 'publication.json')))
  assert.equal(record.digest, published.outputs['tarball-sha256'])
  assert.equal(published.outputs['source-sha'], project.sha)
})

test('independent docs checks and delivery share configuration without an npm package or release', (t) => {
  const config = settings()
  delete config.npm
  delete config.code
  config.artifact['deployment-policy'] = 'always'
  const project = configured(t, config)
  project.git('rm', 'package.json')
  const sha = project.commit('docs: standalone site')
  const checked = project.read('artifact')
  assert.equal(checked.status, 0, checked.logs)
  const { artifact: docs } = JSON.parse(checked.outputs.config)
  let artifact
  const built = check(project, { task: 'artifact' }, (uses, inputs) => {
    if (uses.startsWith('actions/upload-artifact@'))
      artifact = inputs.path
    return {}
  })
  assert.equal(built.status, 0, built.logs)
  const selected = project.read('deploy')
  assert.equal(selected.status, 0, selected.logs)
  assert.deepEqual(JSON.parse(selected.outputs.config).artifact, docs)
  const deployed = composite('deploy-github-pages', project.cwd, { 'expected-sha': sha, 'artifact-id': built.outputs['artifact-id'] }, {}, (uses, inputs) => {
    if (uses.startsWith('actions/download-artifact@'))
      return { 'download-path': artifact }
    if (uses.startsWith('actions/upload-pages-artifact@'))
      assert.equal(readFileSync(join(inputs.path, 'index.html'), 'utf8'), readFileSync(join(project.cwd, 'source.js'), 'utf8'))
    return { page_url: 'https://example.invalid/docs/' }
  })
  assert.equal(deployed.status, 0, deployed.logs)
  assert.equal(existsSync(join(project.cwd, 'package.json')), false)
})

test('check failures block success and publication requires full checks', () => {
  const steps = workflow('check').jobs.check.steps
  assert.equal(steps.findLast(step => step.uses === '$/actions/check-source').if, undefined)
  for (const step of steps) assert.ok(!step['continue-on-error'])
  for (const item of Object.values(workflow('publish').jobs)) {
    for (const value of Object.values(item.with || {})) assert.doesNotMatch(value, /full-code-check-required|detect-changes/)
  }
})
