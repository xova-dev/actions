import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, readFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fixture } from './support/helpers.ts'
import { composite } from './support/run-composite.ts'

function policy(t: TestContext) {
  const project = fixture(t)
  const sha = project.git('rev-parse', 'HEAD')
  const tag = 'widget@0.2.0'
  const selected = `repos/fixture/project/releases/tags/${encodeURIComponent(tag)}`
  const latest = 'repos/fixture/project/releases/latest'
  const commit = `repos/fixture/project/commits/${encodeURIComponent(`refs/tags/${tag}`)}`
  project.write('bin/gh.cjs', `#!${process.execPath}\n${[
    'const fs = require(\'node:fs\');',
    'const path = process.argv.at(-1);',
    'fs.appendFileSync(process.env.API_CALLS, path + \'\\n\');',
    'const response = JSON.parse(fs.readFileSync(process.env.API_RESPONSES))[path];',
    'if (!response) { console.error(\'Unexpected API request: \' + path); process.exit(99); }',
    'if (response.error) { console.error(response.error); process.exit(17); }',
    'console.log(JSON.stringify(response));',
  ].join('\n')}`)
  chmodSync(join(project.cwd, 'bin/gh.cjs'), 0o755)
  symlinkSync('gh.cjs', join(project.cwd, 'bin/gh'))
  const run = (overrides = {}, inputs: NodeJS.ProcessEnv = {}, env: NodeJS.ProcessEnv = {}) => {
    project.write('responses.json', {
      [selected]: { tag_name: tag, prerelease: false, draft: false },
      [latest]: { tag_name: tag, prerelease: false, draft: false },
      [commit]: { sha },
      'repos/fixture/project/git/ref/heads/main': {
        object: { sha },
      },
      ...overrides,
    })
    project.write('calls', '')
    return composite('cli', project.cwd, { command: 'check-deployment-eligibility' }, {
      RELEASE_TAG: tag,
      EXPECTED_SHA: sha,
      DEPLOYMENT_POLICY: 'latest-stable',
      ...inputs,
      GITHUB_SHA: sha,
      GITHUB_EVENT_NAME: 'push',
      GITHUB_REF: 'refs/heads/main',
      ...env,
      PATH: `${join(project.cwd, 'bin')}:${process.env.PATH}`,
      API_CALLS: join(project.cwd, 'calls'),
      API_RESPONSES: join(project.cwd, 'responses.json'),
    })
  }
  return {
    run,
    selected,
    latest,
    commit,
    calls: () => readFileSync(join(project.cwd, 'calls'), 'utf8').trim().split('\n'),
  }
}

test('production eligibility selects the release, branch head or untagged always rule', (t) => {
  const api = policy(t)
  const check = (inputs: NodeJS.ProcessEnv, overrides: object = {}, env: NodeJS.ProcessEnv = {}) => api.run(overrides, {
    BRANCH: 'main',
    RELEASE_TAG: '',
    DEPLOYMENT_POLICY: 'latest-stable',
    ...inputs,
  }, env)
  assert.equal(check({ RELEASE_TAG: 'widget@0.2.0' }).outputs.eligible, 'true')
  assert.deepEqual(api.calls(), [api.selected, api.latest, api.commit])
  assert.equal(check({ RELEASE_TAG: 'widget@0.2.0', DEPLOYMENT_POLICY: 'always' }).outputs.eligible, 'true')
  assert.deepEqual(api.calls(), [api.selected, api.commit])
  const head = 'repos/fixture/project/git/ref/heads/main'
  for (const event of ['push', 'workflow_dispatch', 'schedule']) {
    assert.equal(check({}, {}, { GITHUB_EVENT_NAME: event }).outputs.eligible, 'true')
    assert.deepEqual(api.calls(), [head])
  }
  assert.equal(check({}, {
    [head]: {
      object: {
        sha: 'f'.repeat(40),
      },
    },
  }).outputs.eligible, 'false')
  assert.deepEqual(api.calls(), [head])
  for (const env of [
    { GITHUB_REF: 'refs/heads/topic' },
    {
      GITHUB_SHA: 'f'.repeat(40),
    },
  ]) {
    const result = check({}, {}, env)
    assert.notEqual(result.status, 0)
    assert.match(result.logs, /native event SHA on the configured branch/)
  }
  assert.equal(check({ BRANCH: '', DEPLOYMENT_POLICY: 'always' }).outputs.eligible, 'true')
  assert.notEqual(check({ BRANCH: '' }).status, 0)
})

test('a first prerelease or draft skips stable docs without querying a missing latest release', (t) => {
  const api = policy(t)
  for (const release of [
    { prerelease: true, draft: false },
    { prerelease: false, draft: true },
  ]) {
    const result = api.run({
      [api.selected]: { tag_name: 'widget@0.2.0', ...release },
      [api.latest]: { error: 'HTTP 404: Not Found' },
    })
    assert.equal(result.status, 0, result.logs)
    assert.equal(result.outputs.eligible, 'false')
    assert.deepEqual(api.calls(), [api.selected])
  }
})

test('stable policy accepts the exact latest tag, skips older releases and rejects moved tags', (t) => {
  const api = policy(t)
  const current = api.run()
  assert.equal(current.status, 0, current.logs)
  assert.equal(current.outputs.eligible, 'true')
  assert.deepEqual(api.calls(), [api.selected, api.latest, api.commit])
  const old = api.run({
    [api.latest]: { tag_name: 'widget@0.3.0', prerelease: false, draft: false },
  })
  assert.equal(old.status, 0, old.logs)
  assert.equal(old.outputs.eligible, 'false')
  const moved = api.run({
    [api.commit]: {
      sha: 'b'.repeat(40),
    },
  })
  assert.notEqual(moved.status, 0)
  assert.match(moved.logs, /source SHA/)
})

test('API failures at each stable release check stop deployment', (t) => {
  const api = policy(t)
  for (const [endpoint, error] of [
    [api.selected, 'HTTP 404: Not Found'],
    [api.latest, 'HTTP 403: Forbidden'],
    [api.commit, 'network timeout'],
  ]) {
    const result = api.run({
      [endpoint]: { error },
    })
    assert.notEqual(result.status, 0, endpoint)
    assert.deepEqual(result.outputs, {})
  }
})

test('tagged always policy accepts an older published stable release but never missing, draft or moved releases', (t) => {
  const api = policy(t)
  const run = (overrides: object) => api.run(overrides, { DEPLOYMENT_POLICY: 'always' })
  assert.equal(run({
    [api.latest]: { error: 'not needed' },
  }).outputs.eligible, 'true')
  assert.deepEqual(api.calls(), [api.selected, api.commit])
  assert.equal(run({
    [api.selected]: { tag_name: 'widget@0.2.0', draft: true, prerelease: false },
  }).outputs.eligible, 'false')
  assert.notEqual(run({
    [api.selected]: { error: '404' },
  }).status, 0)
  assert.notEqual(run({
    [api.commit]: {
      sha: 'b'.repeat(40),
    },
  }).status, 0)
})
