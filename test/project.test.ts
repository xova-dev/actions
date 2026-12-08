import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, readFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { action, fixture, linkReleaseIt, output, root, runCliStep, runStep, stubNpmPublication, workflow } from './support/helpers.ts'
import { check } from './support/run-check.ts'
import { composite } from './support/run-composite.ts'

function settings(): { schemaVersion: number, setup: Record<string, unknown>, checks?: Record<string, string>, docs: { paths: string[] }, npm?: Record<string, string>, artifact: Record<string, unknown> } {
  return {
    schemaVersion: 1,
    setup: { 'install-command': ':' },
    checks: {
      full: 'node --check source.js',
      docs: 'true',
    },
    docs: {
      paths: ['docs/**', 'README.md'],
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
function configured(t: TestContext, config: object = settings()) {
  const project = fixture(t)
  project.write('.github/xova.json', config)
  const sha = project.commit('chore: configure project')
  const read = (task = 'code', inputs = {}, env = {}) => composite('prepare', project.cwd, {
    task,
    'expected-sha': project.git('rev-parse', 'HEAD'),
    ...inputs,
  }, env)
  return { ...project, sha, read }
}

test('project configuration supplies shared defaults and remains independent of toolkit dependencies', (t) => {
  const project = configured(t)
  const toolkit = join(project.cwd, 'downloaded-toolkit')
  cpSync(join(root, 'actions/prepare'), join(toolkit, 'actions/prepare'), { recursive: true })
  cpSync(join(root, 'dist/prepare.mjs'), join(toolkit, 'dist/prepare.mjs'))
  const result = runStep('node "$ACTION_MAIN"', project.cwd, {
    'ACTION_MAIN': join(toolkit, 'actions/prepare', action('prepare').runs.main),
    'INPUT_CONFIG-FILE': '.github/xova.json',
    'INPUT_EXPECTED-SHA': project.sha,
    'INPUT_TASK': 'code',
  })
  assert.equal(result.status, 0, output(result))
  assert.equal(existsSync(join(toolkit, 'node_modules')), false)
  const parsed = project.read()
  assert.equal(parsed.status, 0, parsed.logs)
  const config = JSON.parse(parsed.outputs.ctx).config
  assert.equal(config.setup.toolchain, 'node')
  assert.equal(config.artifact['install-command'], ':')
  assert.equal(config.artifact['working-directory'], config.setup['working-directory'])
  assert.equal(JSON.parse(parsed.outputs.ctx).source.sha, project.sha)
})

test('source guards run without configuration readers or unrelated runtime bundles', (t) => {
  const project = configured(t)
  const toolkit = 'source-toolkit'
  for (const name of ['cli.mjs', 'git.mjs', 'env.mjs'])
    project.write(`${toolkit}/dist/${name}`, readFileSync(join(root, 'dist', name), 'utf8'))
  project.write(`${toolkit}/actions/cli/action.yml`, readFileSync(join(root, 'actions/cli/action.yml'), 'utf8'))
  const checked = runCliStep(action('check').runs.steps.find(step => step.id === 'checked')!, project.cwd, {
    EXPECTED_SHA: project.sha,
  }, join(project.cwd, toolkit))
  assert.equal(checked.status, 0, output(checked))
  assert.equal(readFileSync(join(project.cwd, 'step-output'), 'utf8'), `source-sha=${project.sha}\n`)
})

test('prepare reports the rejected field and exports no outputs', (t) => {
  const config = settings()
  config.setup.toolchain = 'unknown'
  const result = configured(t, config).read()
  assert.notEqual(result.status, 0)
  assert.match(result.logs, /Invalid project configuration at \/setup\/toolchain/)
  assert.deepEqual(result.outputs, {})
})

test('manual code checks omit deployment from the summary while a standalone deploy lists it', (t) => {
  const config = settings()
  config.artifact['deployment-branch'] = 'main'
  const project = configured(t, config)
  const env = { GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main' }
  const summary = join(project.cwd, '.git', 'fixture-job-summary')
  const code = project.read('code', {}, env)
  assert.equal(code.status, 0, code.logs)
  const codeSummary = readFileSync(summary, 'utf8')
  assert.match(codeSummary, /Planned check jobs: base/)
  assert.doesNotMatch(codeSummary, /Planned delivery stages:.*deploy/)

  const deploy = project.read('deploy', {}, env)
  assert.equal(deploy.status, 0, deploy.logs)
  assert.match(readFileSync(summary, 'utf8'), /^Planned delivery stages: deploy$/m)
})

test('delivery stages reject a different checkout, repository or modified prepared configuration', (t) => {
  const project = configured(t)
  const prepared = project.read('tag', {}, { GITHUB_REF: 'refs/tags/v1' })
  assert.equal(prepared.status, 0, prepared.logs)
  for (const task of ['publish', 'deploy']) {
    const validate = (ctx: string) => composite('validate-context', project.cwd, { ctx, task }, { GITHUB_SHA: project.sha })
    const accepted = validate(prepared.outputs.ctx)
    assert.equal(accepted.status, 0, accepted.logs)
    assert.equal(accepted.outputs['source-sha'], project.sha)
    for (const field of ['repository', 'sha', 'config']) {
      const ctx = JSON.parse(prepared.outputs.ctx)
      if (field === 'config') {
        ctx.config.setup['install-command'] = 'unexpected command'
      }
      else {
        ctx.source[field] = field === 'sha'
          ? 'a'.repeat(40)
          : 'other/project'
      }
      const rejected = validate(JSON.stringify(ctx))
      assert.notEqual(rejected.status, 0, field)
      assert.deepEqual(rejected.outputs, {})
    }
  }
})

test('tags prepare full checks and validate only the artifact they will build', (t) => {
  const tagged = { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/tags/v1' }
  const project = configured(t)
  project.write('README.md', 'docs only')
  project.commit('docs: edit readme')
  const prepared = project.read('tag', { 'detect-changes': true, 'base-sha': project.sha }, tagged)
  assert.equal(prepared.status, 0, prepared.logs)
  const { plan } = JSON.parse(prepared.outputs.ctx)
  assert.equal(plan.check.mode, 'full')
  assert.equal(plan.artifact.required, true)

  const config = settings()
  delete config.artifact['build-command']
  const invalid = configured(t, config).read('tag', {}, tagged)
  assert.notEqual(invalid.status, 0)
  assert.match(invalid.logs, /artifact.build-command/)
  config.artifact['deployment-branch'] = 'main'
  const unused = configured(t, config).read('tag', {}, tagged)
  assert.equal(unused.status, 0, unused.logs)
  assert.equal(JSON.parse(unused.outputs.ctx).plan.artifact, null)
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
    assert.equal(String(JSON.parse(ordinary.outputs.ctx).plan.check.mode === 'full'), changed, file)
    const release = project.read('publish', inputs)
    assert.equal(release.status, 0, release.logs)
    assert.equal(JSON.parse(release.outputs.ctx).plan.publish, true)
  }
  const renamed = configured(t)
  renamed.write('docs/README.md', 'documentation')
  renamed.git('mv', 'source.js', 'docs/source.js')
  renamed.commit('docs: move source')
  assert.equal(JSON.parse(renamed.read('code', { 'detect-changes': 'true', 'base-sha': renamed.sha }, { GITHUB_EVENT_NAME: 'push' }).outputs.ctx).plan.check.mode, 'full')
  const tagged = configured(t)
  tagged.write('docs/guide.md', 'documentation')
  tagged.commit('docs: tagged candidate')
  for (const env of [
    { GITHUB_EVENT_NAME: 'release' },
    { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/tags/v0.1.0' },
    { GITHUB_EVENT_NAME: 'workflow_dispatch' },
  ])
    assert.equal(JSON.parse(tagged.read('code', { 'detect-changes': 'true', 'base-sha': tagged.sha }, env).outputs.ctx).plan.check.mode, 'full')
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
    assert.equal(JSON.parse(result.outputs.ctx).plan.check.mode, 'full')
  }
  const invalid = project.read('typo')
  assert.notEqual(invalid.status, 0)
})

test('artifact selection matches changed site inputs across push and PR diffs', (t) => {
  const config = JSON.parse(readFileSync(join(root, '.github/xova.json'), 'utf8'))
  const project = configured(t, config)
  project.write('.git/info/exclude', '/runner/\n')
  const select = (base: string, event = 'push') => String(JSON.parse(project.read('artifact', {
    'detect-changes': 'true',
    'base-sha': base,
  }, {
    GITHUB_EVENT_NAME: event,
    GITHUB_REF: event === 'pull_request'
      ? 'refs/pull/1/merge'
      : 'refs/heads/topic',
  }).outputs.ctx).plan.artifact.required)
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
  project.write('src/npm.ts', '// change')
  const code = project.commit('fix: unrelated package logic')
  assert.equal(select(project.sha), 'false')
  project.write('examples/monorepo/.github/workflows/tag.yml', 'name: example')
  const docs = project.commit('docs: update embedded example')
  assert.equal(select(project.sha), 'true')
  project.git('mv', 'examples/monorepo/.github/workflows/tag.yml', 'sample.yml')
  project.commit('docs: remove embedded example')
  assert.equal(select(docs), 'true')
  project.git('checkout', '-qb', 'feature', code)
  project.write('test/package.test.ts', '// unrelated test')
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
  assert.equal(JSON.parse(result.outputs.ctx).plan.artifact.required, true)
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
  const { npm } = JSON.parse(resolved.outputs.ctx).config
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
  const record = JSON.parse(readFileSync(join(project.cwd, 'publication.json'), 'utf8'))
  assert.equal(record.digest, published.outputs['tarball-sha256'])
  assert.equal(published.outputs['source-sha'], project.sha)
})

test('independent docs checks and delivery share configuration without an npm package or release', (t) => {
  const config = settings()
  delete config.npm
  delete config.checks
  config.artifact['deployment-policy'] = 'always'
  const project = configured(t, config)
  project.git('rm', 'package.json')
  const sha = project.commit('docs: standalone site')
  const checked = project.read('artifact')
  assert.equal(checked.status, 0, checked.logs)
  const { artifact: docs } = JSON.parse(checked.outputs.ctx).config
  let artifact: string
  const built = check(project, { task: 'artifact' }, (uses, inputs) => {
    if (uses.startsWith('actions/upload-artifact@'))
      artifact = inputs.path
    return {}
  })
  assert.equal(built.status, 0, built.logs)
  const selected = project.read('deploy')
  assert.equal(selected.status, 0, selected.logs)
  assert.deepEqual(JSON.parse(selected.outputs.ctx).config.artifact, docs)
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
  const steps = action('check').runs.steps
  assert.equal(steps.findLast(step => step.with?.command === 'source')!.if, undefined)
  for (const step of steps) assert.ok(!step['continue-on-error'])
  for (const item of Object.values(workflow('publish').jobs)) {
    for (const value of Object.values(item.with || {})) assert.doesNotMatch(value, /check-mode|detect-changes/)
  }
})

test('toolkit CI plans light checks and a real site build together, then upgrades a mixed diff to full', (t) => {
  const project = configured(t, JSON.parse(readFileSync(join(root, '.github/xova.json'), 'utf8')))
  project.write('.git/info/exclude', '/runner/\n')
  project.write('README.md', 'New documentation')
  project.write('docs/public/logo.svg', '<svg/>')
  const docs = project.commit('docs: update README and logo')
  const plan = () => {
    const result = project.read('ci', { 'detect-changes': 'true', 'base-sha': project.sha }, { GITHUB_EVENT_NAME: 'pull_request', GITHUB_REF: 'refs/pull/1/merge' })
    assert.equal(result.status, 0, result.logs)
    return JSON.parse(result.outputs.ctx)
  }
  const light = plan()
  assert.equal(light.source.sha, docs)
  assert.equal(light.previous.deployment.status, 'unused')
  assert.equal(light.plan.check.mode, 'docs')
  assert.equal(light.plan.artifact.required, true)
  project.write('source.js', 'export const answer = 2')
  project.commit('fix: change code as well')
  const mixed = plan()
  assert.equal(mixed.plan.check.mode, 'full')
  assert.equal(mixed.plan.artifact.required, true)
})
