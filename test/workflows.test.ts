import type { TestContext } from 'node:test'
import type { Fields, Fixture, Input, Workflow } from './support/helpers.ts'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { parse } from 'yaml'
import { workflowFiles } from '../scripts/workflow-files.ts'
import { action, actionStep, fixture, linkReleaseIt, output, root, runCliStep, workflow } from './support/helpers.ts'
import { check } from './support/run-check.ts'
import { composite } from './support/run-composite.ts'

function fields(cwd: string) {
  return Object.fromEntries(readFileSync(join(cwd, 'step-output'), 'utf8').trim().split('\n').filter(Boolean).map((line) => {
    const split = line.indexOf('=')
    return [
      line.slice(0, split),
      line.slice(split + 1),
    ]
  }))
}
function candidate(project: Fixture, env: NodeJS.ProcessEnv = {}) {
  return runCliStep(actionStep('publish-npm', 'candidate'), project.cwd, {
    RELEASE_TAG: 'v0.2.0',
    NPM_DIST_TAG: 'auto',
    VERIFY_COMMAND: 'npm test',
    GITHUB_SHA: project.git('rev-parse', 'HEAD'),
    GITHUB_REF: `refs/tags/${env.RELEASE_TAG || 'v0.2.0'}`,
    ...env,
  })
}
function releaseCandidate(t: TestContext, version = '0.2.0') {
  const project = fixture(t)
  const manifest = JSON.parse(readFileSync(join(project.cwd, 'package.json'), 'utf8'))
  project.write('package.json', { ...manifest, version })
  project.write(`docs/releases/${version}.md`, 'Release notes\n')
  project.write(`docs/migrations/${version}.md`, 'Migration\n')
  project.write('source.js', 'export const answer = 2\n')
  const sha = project.commit(`chore(release): v${version}`)
  project.git('tag', `v${version}`)
  return { ...project, sha }
}
function bundle(project: Fixture, env: NodeJS.ProcessEnv = {}) {
  return runCliStep(actionStep('artifact-pack', 'bundle'), project.cwd, {
    EXPECTED_SHA: project.git('rev-parse', 'HEAD'),
    OUTPUT_DIRECTORY: 'dist',
    ARTIFACT_KIND: 'static',
    COMPONENT: 'app',
    ...env,
  })
}
function artifact(project: Fixture) {
  project.write('dist/index.html', '<h1>Docs</h1>')
  const result = bundle(project)
  assert.equal(result.status, 0, output(result))
  return fields(project.cwd)['artifact-directory']
}

test('final tagged candidate accepts release notes, migrations and source changes together', (t) => {
  const project = releaseCandidate(t)
  const result = candidate(project)
  assert.equal(result.status, 0, output(result))
  assert.deepEqual(fields(project.cwd), { 'source-sha': project.sha, 'version': '0.2.0', 'dist-tag': 'latest' })
})

test('an annotated release tag on a merge candidate does not require a special commit shape', (t) => {
  const project = fixture(t)
  project.git('checkout', '-qb', 'release')
  const pkg = JSON.parse(readFileSync(join(project.cwd, 'package.json'), 'utf8'))
  project.write('package.json', { ...pkg, version: '0.2.0' })
  project.commit('chore: prepare version')
  project.git('checkout', '-q', 'main')
  project.write('README.md', 'release documentation')
  project.commit('docs: update guide')
  project.git('-c', 'commit.gpgsign=false', 'merge', '--no-ff', '-qm', 'Merge release', 'release')
  project.git('tag', '-a', 'v0.2.0', '-m', 'Release')
  assert.equal(candidate(project).status, 0)
})

test('tag mismatch, moved checkout and empty verification cannot bypass candidate checks', (t) => {
  const project = releaseCandidate(t)
  assert.notEqual(candidate(project, { RELEASE_TAG: 'v0.9.0' }).status, 0)
  assert.notEqual(candidate(project, { VERIFY_COMMAND: '  ' }).status, 0)
  assert.notEqual(candidate(project, {
    EXPECTED_SHA: 'b'.repeat(40),
  }).status, 0)
  project.write('source.js', 'export const answer = 3\n')
  project.commit('fix: newer code')
  assert.notEqual(candidate(project).status, 0)
})

test('publication rejects event SHA or ref mismatches before exporting the candidate', (t) => {
  const project = fixture(t, '0.2.0')
  const sha = project.git('rev-parse', 'HEAD')
  const env = {
    RELEASE_TAG: 'v0.2.0',
    NPM_DIST_TAG: 'auto',
    VERIFY_COMMAND: 'pnpm check',
    EXPECTED_SHA: sha,
    GITHUB_SHA: sha,
    GITHUB_REF: 'refs/tags/v0.2.0',
  }
  const validate = actionStep('publish-npm', 'candidate')
  for (const event of ['release', 'workflow_dispatch']) {
    const result = runCliStep(validate, project.cwd, { ...env, GITHUB_EVENT_NAME: event })
    assert.equal(result.status, 0, output(result))
  }
  for (const mismatch of [
    {
      GITHUB_SHA: 'b'.repeat(40),
      GITHUB_REF: 'refs/heads/main',
    },
    {
      GITHUB_SHA: 'b'.repeat(40),
    },
    { GITHUB_REF: 'refs/heads/main' },
    { GITHUB_REF: 'refs/tags/v0.1.0' },
    { GITHUB_SHA: '' },
    { GITHUB_REF: '' },
  ]) {
    project.write('step-output', '')
    const result = runCliStep(validate, project.cwd, {
      ...env,
      GITHUB_EVENT_NAME: 'workflow_dispatch',
      ...mismatch,
    })
    assert.notEqual(result.status, 0, `Publication accepted a mismatched event: ${JSON.stringify(mismatch)}`)
    assert.equal(readFileSync(join(project.cwd, 'step-output'), 'utf8'), '')
  }
})

test('prereleases select next or an explicit channel and cannot use latest', (t) => {
  const project = releaseCandidate(t, '0.2.0-beta.1')
  const env = { RELEASE_TAG: 'v0.2.0-beta.1' }
  assert.equal(candidate(project, env).status, 0)
  assert.match(readFileSync(join(project.cwd, 'step-output'), 'utf8'), /dist-tag=next/)
  assert.equal(candidate(project, { ...env, NPM_DIST_TAG: 'beta' }).status, 0)
  assert.notEqual(candidate(project, { ...env, NPM_DIST_TAG: 'latest' }).status, 0)
})

test('canonical build metadata is preserved without making a stable version a prerelease', (t) => {
  for (const [version, tag] of [
    ['0.2.0+build-1', 'latest'],
    ['0.2.0-beta.1+build.7', 'next'],
  ]) {
    const project = releaseCandidate(t, version)
    const result = candidate(project, { RELEASE_TAG: `v${version}` })
    assert.equal(result.status, 0, output(result))
    assert.deepEqual(fields(project.cwd), { 'source-sha': project.sha, version, 'dist-tag': tag })
  }
})

test('a failing consumer check stops the composite before packing or publication', (t) => {
  const project = fixture(t, '0.2.0')
  linkReleaseIt(project.cwd)
  const result = composite('publish-npm', project.cwd, { 'release-tag': 'v0.2.0', 'verify-command': 'exit 23' }, {
    GITHUB_SHA: project.git('rev-parse', 'HEAD'),
    GITHUB_REF: 'refs/tags/v0.2.0',
  })
  assert.notEqual(result.status, 0)
  assert.match(result.logs, /exited with code 23/)
  assert.equal(readdirSync(join(project.cwd, 'runner'), { recursive: true, encoding: 'utf8' }).some(name => name.endsWith('.tgz')), false)
})

test('documentation artifacts reject changed sources, unsafe paths, empty sites and symlinks', (t) => {
  const project = fixture(t)
  const directory = artifact(project)
  const metadata = JSON.parse(readFileSync(join(directory, 'source.json'), 'utf8'))
  assert.equal(metadata.schemaVersion, 3)
  assert.equal(metadata.sha, project.git('rev-parse', 'HEAD'))
  assert.equal(bundle(project, { OUTPUT_DIRECTORY: '.' }).status === 0, false)
  assert.notEqual(bundle(project, {
    EXPECTED_SHA: 'a'.repeat(40),
  }).status, 0)
  mkdirSync(join(project.cwd, 'empty'))
  assert.notEqual(bundle(project, { OUTPUT_DIRECTORY: 'empty' }).status, 0)
  const outside = fixture(t)
  outside.write('secret', 'keep')
  symlinkSync(join(outside.cwd, 'secret'), join(project.cwd, 'dist/link'))
  assert.notEqual(bundle(project).status, 0)
})

test('deployment adapters validate schema, repository, SHA and content without release or npm state', (t) => {
  const project = fixture(t)
  const directory = artifact(project)
  const metadata = JSON.parse(readFileSync(join(directory, 'source.json'), 'utf8'))
  const validate = actionStep('artifact-restore', 'verify')
  const env = {
    ARTIFACT_DIRECTORY: directory,
    EXPECTED_SHA: metadata.sha,
    ARTIFACT_KIND: 'static',
    COMPONENT: 'app',
  }
  assert.equal(runCliStep(validate, project.cwd, env).status, 0)
  for (const mutation of [
    { schemaVersion: 1 },
    { repository: 'other/project' },
    {
      sha: 'b'.repeat(40),
    },
    { component: 'other' },
    { digest: 'bad' },
  ]) {
    writeFileSync(join(directory, 'source.json'), JSON.stringify({
      ...metadata,
      ...mutation,
    }))
    assert.notEqual(runCliStep(validate, project.cwd, env).status, 0)
  }
  writeFileSync(join(directory, 'source.json'), JSON.stringify(metadata))
  writeFileSync(join(directory, 'payload/index.html'), 'tampered')
  assert.notEqual(runCliStep(validate, project.cwd, env).status, 0)
})

test('Cloudflare prepares the tracked static configuration and matching artifact in isolation', (t) => {
  const project = fixture(t)
  const config = '\uFEFF{ // static site\n "assets": {"directory": "./public", "not_found_handling": "404-page", "html_handling": "auto-trailing-slash"},\n}\n'
  project.write('wrangler.jsonc', config)
  for (const [name, fields] of Object.entries({
    root: {
      assets: { directory: '.' },
    },
    outside: {
      assets: { directory: '../escape' },
    },
    absolute: {
      assets: { directory: '/tmp/site' },
    },
    build: {
      build: { command: 'exit 1' },
    },
    worker: { main: 'index.js' },
  })) {
    project.write(`${name}.jsonc`, {
      assets: { directory: 'dist' },
      ...fields,
    })
  }
  project.write('missing.jsonc', '{}')
  project.write('invalid.jsonc', '{"assets":{"directory":"dist"} garbage}')
  const sha = project.commit('docs: static configurations')
  const directory = artifact(project)
  project.write('public/stale.html', 'stale')
  project.write('untracked.jsonc', config)
  const restore = actionStep('deploy-cloudflare-worker', 'prepare')
  const env = {
    PAYLOAD_DIRECTORY: join(directory, 'payload'),
    EXPECTED_SHA: sha,
    ARTIFACT_KIND: 'static',
    WRANGLER_CONFIG: 'wrangler.jsonc',
    DEPLOY_TARGET: 'production',
  }
  const result = runCliStep(restore, project.cwd, env)
  assert.equal(result.status, 0, output(result))
  const staged = join(fields(project.cwd)['deploy-directory'], 'site')
  assert.equal(readFileSync(join(staged, 'wrangler.jsonc'), 'utf8'), config)
  assert.equal(readFileSync(join(staged, 'public/index.html'), 'utf8'), '<h1>Docs</h1>')
  assert.equal(existsSync(join(staged, 'public/stale.html')), false)
  assert.equal(existsSync(join(project.cwd, 'public/stale.html')), true)
  for (const name of [
    'root',
    'outside',
    'absolute',
    'missing',
    'build',
    'worker',
    'invalid',
    'untracked',
  ])
    assert.notEqual(runCliStep(restore, project.cwd, { ...env, WRANGLER_CONFIG: `${name}.jsonc` }).status, 0, name)
  assert.notEqual(runCliStep(restore, project.cwd, {
    ...env,
    PAYLOAD_DIRECTORY: join(project.cwd, 'absent'),
  }).status, 0)
  assert.notEqual(runCliStep(restore, project.cwd, {
    ...env,
    EXPECTED_SHA: 'a'.repeat(40),
  }).status, 0)
  project.write('source.js', 'changed deployment checkout')
  assert.notEqual(runCliStep(restore, project.cwd, env).status, 0)
})

test('documentation check failures stop builds and artifact uploads', (t) => {
  const project = fixture(t)
  project.write('.github/xova.json', {
    schemaVersion: 1,
    setup: { 'install-command': ':' },
    artifact: { 'check-command': 'exit 29', 'build-command': 'touch build-ran', 'output-directory': 'dist' },
  })
  project.commit('test: configure failing check')
  const result = check(project, { task: 'artifact' }, (uses) => {
    assert.doesNotMatch(uses, /upload-artifact/)
    return {}
  })
  assert.equal(result.status, 29)
  assert.equal(existsSync(join(project.cwd, 'build-ran')), false)
})

test('packing existing output rejects changes to tracked source or index before upload', (t) => {
  for (const staged of [false, true]) {
    const project = fixture(t)
    project.write('dist/index.html', 'existing output')
    project.write('source.js', 'uncommitted source')
    if (staged)
      project.git('add', 'source.js')
    const result = composite('artifact-pack', project.cwd, {
      'expected-sha': project.git('rev-parse', 'HEAD'),
      'output-directory': 'dist',
    }, {}, () => { assert.fail('Dirty source reached artifact upload') })
    assert.notEqual(result.status, 0, result.logs)
  }
})

test('artifact directory allocation failures stop before provider download', (t) => {
  const project = fixture(t)
  project.write('not-a-directory', 'keep')
  project.write('step-output', '')
  const result = runCliStep(actionStep('artifact-restore', 'directory'), project.cwd, {
    ARTIFACT_ID: '123',
    RUNNER_TEMP: join(project.cwd, 'not-a-directory'),
  })
  assert.match(output(result), /EEXIST|ENOTDIR/)
  assert.notEqual(result.status, 0, output(result))
  assert.equal(readFileSync(join(project.cwd, 'step-output'), 'utf8'), '')
})

test('artifact-restore rejects missing, ambiguous and malformed selectors before download', (t) => {
  const project = fixture(t)
  for (const inputs of [
    {},
    { 'artifact-id': '42', 'artifact-name': 'api' },
    ...['0', '-1', '1,2', '1x', 'abc'].map(id => ({ 'artifact-id': id })),
  ]) {
    const result = composite('artifact-restore', project.cwd, inputs, {}, () => assert.fail('Invalid selector reached download'))
    assert.notEqual(result.status, 0)
    assert.match(result.logs, /Supply one artifact/)
  }
})

test('recipes select node or mise explicitly and reject unknown toolchains', (t) => {
  const project = fixture(t)
  for (const job of [workflow('publish').jobs.npm, action('check').runs])
    assert.ok(job.steps.some(item => item.uses === '$/actions/setup'))
  for (const [toolchain, expected] of [
    [
      'node',
      ['actions/setup-node'],
    ],
    [
      'mise',
      ['jdx/mise-action'],
    ],
    ['unknown', []],
  ] satisfies [string, string[]][]) {
    const selected: string[] = []
    const result = composite('setup', project.cwd, { toolchain, 'install-command': ':' }, {}, (uses) => {
      selected.push(uses.split('@')[0])
      return {}
    })
    assert.equal(result.status === 0, toolchain !== 'unknown', result.logs)
    assert.deepEqual(selected, expected)
  }
})

function checkInputs(contract: { inputs: Record<string, Input>, secrets?: Record<string, { required?: boolean }> }, call: { with: Fields, secrets?: Fields | string }, location: string) {
  for (const [key, value] of Object.entries(contract.inputs || {})) {
    if (value.required)
      assert.ok(key in (call.with || {}), `${location}: missing ${key}`)
  }
  for (const key of Object.keys(call.with || {})) assert.ok(key in contract.inputs, `${location}: unknown ${key}`)
  for (const [key, value] of Object.entries(contract.secrets || {})) {
    if (value.required)
      assert.ok(typeof call.secrets === 'object' && key in call.secrets, `${location}: missing secret ${key}`)
  }
}

test('all consumer and same-commit recipe calls satisfy actual action/workflow contracts', () => {
  for (const name of readdirSync(join(root, 'actions'))) {
    for (const item of action(name).runs.steps || []) {
      if (item.uses?.startsWith('$/actions/'))
        checkInputs(action(item.uses.slice('$/actions/'.length)), item, name)
    }
  }
  const files = workflowFiles(root)
  for (const example of ['downloads', 'monorepo']) {
    for (const name of ['ci', 'tag'])
      assert.ok(files.includes(`examples/${example}/.github/workflows/${name}.yml`), `Missing ${example}/${name} workflow`)
  }
  for (const relative of files) {
    const file = join(root, relative)
    const document: Workflow = parse(readFileSync(file, 'utf8'))
    for (const job of Object.values(document.jobs)) {
      if (job.uses?.startsWith('xova-dev/actions/')) {
        const name = job.uses.match(/\/([^/]+)\.yml@/)![1]
        checkInputs(workflow(name).on.workflow_call, job, file)
      }
      if (job.uses?.startsWith('./.github/workflows/')) {
        const name = job.uses.split('/').at(-1)!
        const target = file.includes('/examples/')
          ? join(file, '..', name)
          : join(root, '.github/workflows', name)
        checkInputs(parse(readFileSync(target, 'utf8')).on.workflow_call, job, file)
      }
      for (const item of job.steps || []) {
        const match = item.uses?.match(/^(?:\$\/|\.\/|xova-dev\/actions\/)actions\/([a-z-]+)(?:@.*)?$/)
        if (match)
          checkInputs(action(match[1]), item, file)
      }
      for (const dependency of [job.needs || []].flat()) assert.ok(dependency in document.jobs, `${file}: unknown dependency ${dependency}`)
    }
  }
})
