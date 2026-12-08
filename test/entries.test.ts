import type { TestContext } from 'node:test'
import type { Fields } from './support/helpers.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { evaluateExpression, resolveFields } from './support/expressions.ts'
import { exampleWorkflow, fixture, workflow } from './support/helpers.ts'
import { composite } from './support/run-composite.ts'

// Execute the entry's config step and job gates. Leaf workflows are tested separately.
function entry(t: TestContext, name: string, config: object, { event = 'push', ref = name === 'tag'
  ? 'refs/tags/v1.0.0'
  : 'refs/heads/main', results = {} }: { event?: string, ref?: string, results?: Record<string, { result: string, outputs?: Fields }> } = {}) {
  const project = fixture(t)
  const inputs = {
    'task': name,
    'source-sha': '',
    'require-reachable': false,
    'config-file': 'project.json',
    'detect-changes': true,
  }
  project.write(inputs['config-file'], { schemaVersion: 1, ...config })
  const sha = project.commit('ci: configure project')
  const github = {
    sha,
    token: '',
    ref,
    event_name: event,
    event: {
      pull_request: {
        base: { sha: '' },
      },
      before: '',
    },
  }
  const { jobs } = workflow(name)
  const planning = name === 'tag'
    ? workflow('prepare').jobs.plan
    : jobs.plan
  const step = planning.steps.find(item => item.uses === '$/actions/prepare')
  assert.ok(step)
  const selected = composite(step.uses.slice('$/actions/'.length), project.cwd, resolveFields(step.with, { github, inputs }), {
    ...resolveFields(step.env, { github, inputs }),
    GITHUB_SHA: sha,
    GITHUB_REF: ref,
    GITHUB_EVENT_NAME: event,
  })
  assert.equal(selected.status, 0, selected.logs)
  const completed: Record<string, { result: string, outputs?: Fields }> = {
    plan: { result: 'success', outputs: selected.outputs },
    verify: results.verify || {
      result: 'success',
      outputs: { 'source-sha': sha },
    },
  }
  const scheduled: string[] = name === 'tag'
    ? ['verify']
    : []
  for (const [id, job] of Object.entries(jobs)) {
    if (id === 'plan' || id === 'verify')
      continue
    const needs = Object.fromEntries([job.needs].flat().map(key => [key, completed[key]]))
    const allowed = evaluateExpression(job.if, {
      needs,
      github,
      cancelled: () => false,
    })
    completed[id] = { result: 'skipped', outputs: {} }
    if (allowed) {
      scheduled.push(id)
      completed[id] = results[id] || {
        result: 'success',
        outputs: { 'source-sha': sha, 'artifact-status': 'built', 'artifact-id': '42' },
      }
    }
  }
  return scheduled
}

const checks = { full: 'true' }
const site = {
  'provider': 'github-pages',
  'build-command': 'true',
  'check-command': 'true',
  'output-directory': 'site',
}
const branch = { ...site, 'deployment-branch': 'main' }
const files = { ...site, provider: 'none', kind: 'release-assets' }

test('CI selects code, downloads or branch deployment for the exact event', (t) => {
  assert.deepEqual(entry(t, 'ci', { checks }), ['check'])
  assert.deepEqual(entry(t, 'ci', { artifact: files }), ['build'])
  const selective = {
    checks,
    artifact: {
      ...branch,
      'build-paths': ['docs/**'],
    },
  }
  for (const required of ['true', 'false']) {
    const jobs = entry(t, 'ci', selective, {
      results: {
        history: {
          result: 'success',
          outputs: { required },
        },
      },
    })
    assert.deepEqual(jobs, required === 'true'
      ? ['check', 'history', 'build', 'deploy']
      : ['check', 'history'])
  }
  const config = { checks, artifact: branch }
  for (const event of ['push', 'schedule', 'workflow_dispatch'])
    assert.deepEqual(entry(t, 'ci', config, { event }), ['check', 'build', 'deploy'])
  for (const options of [
    { event: 'pull_request', ref: 'refs/pull/1/merge' },
    { event: 'pull_request_target' },
    { ref: 'refs/heads/topic' },
  ])
    assert.deepEqual(entry(t, 'ci', config, options), ['check', 'build'])
  assert.deepEqual(entry(t, 'ci', config, {
    results: {
      check: { result: 'failure', outputs: {} },
    },
  }), ['check'])
  assert.deepEqual(entry(t, 'ci', config, {
    results: {
      build: {
        result: 'success',
        outputs: { 'artifact-status': 'skipped' },
      },
    },
  }), ['check', 'build'])
})

test('closed PRs merged into the same branch keep separate cancellation groups', () => {
  for (const definition of [
    workflow('ci'),
    workflow('internal-ci'),
    exampleWorkflow('monorepo', 'ci'),
  ]) {
    const policy = (number: number, runId: number) => resolveFields(definition.concurrency, {
      github: {
        workflow: 'CI',
        event_name: 'pull_request',
        event: {
          action: 'closed',
          number,
          pull_request: { number, merged: true },
        },
        ref: 'refs/heads/main',
        run_id: runId,
      },
      inputs: { 'config-file': '.github/xova.json' },
    })
    const first = policy(21, 101)
    assert.equal(first['cancel-in-progress'], 'true')
    assert.deepEqual(policy(21, 102), first)
    assert.notEqual(policy(22, 103).group, first.group)
  }
})

test('an older main push finishing plan last cannot displace the newer check or build', () => {
  const ci = workflow('ci')
  const toolkit = workflow('internal-ci')
  const inputs = { 'config-file': '.github/xova.json' }
  const active = new Map()
  function start(concurrency: Fields, run: number, context: object) {
    if (!concurrency)
      return
    const policy = resolveFields(concurrency, context)
    // An independent run must neither cancel an active job nor replace a pending one.
    assert.ok(!active.has(policy.group), `Run ${run} shared ${policy.group} with run ${active.get(policy.group)}`)
    active.set(policy.group, run)
  }
  const needs = {
    plan: {
      outputs: {
        ctx: JSON.stringify({
          plan: {
            check: { mode: 'full' },
            artifact: { required: true },
            deploy: true,
          },
        }),
      },
    },
  }
  const scope = (run: number) => ({
    github: {
      workflow: 'CI',
      event_name: 'push',
      ref: 'refs/heads/main',
      run_id: run,
    },
    needs,
    inputs,
  })
  for (const run of [1, 2]) {
    const context = scope(run)
    for (const job of [
      toolkit,
      toolkit.jobs.code,
      toolkit.jobs.docs,
      toolkit.jobs.verify,
      toolkit.jobs.toolkit,
      toolkit.jobs.manual,
      ci,
      ci.jobs.plan,
    ])
      start(job.concurrency, run, context)
  }
  for (const job of [ci.jobs.check, ci.jobs.build]) {
    for (const run of [2, 1])
      start(job.concurrency, run, scope(run))
  }
})

test('tag publication selects notes, npm or same-run assets, and only release-driven sites deploy', (t) => {
  assert.deepEqual(entry(t, 'tag', { checks }), ['verify'])
  assert.deepEqual(entry(t, 'tag', { artifact: files }), ['verify', 'build'])
  assert.deepEqual(entry(t, 'tag', { 'github-release': {} }), ['verify', 'publish'])
  const npm = { 'verify-command': 'true' }
  assert.deepEqual(entry(t, 'tag', { checks, npm, artifact: branch }), ['verify', 'publish'])
  const release = {
    'github-release': {
      assets: ['app.zip'],
    },
    'artifact': files,
  }
  assert.deepEqual(entry(t, 'tag', release), ['verify', 'build', 'publish'])
  assert.deepEqual(entry(t, 'tag', release, {
    results: {
      build: { result: 'failure', outputs: {} },
    },
  }), ['verify', 'build'])
  const config = { checks, npm, artifact: site }
  assert.deepEqual(entry(t, 'tag', config), ['verify', 'build', 'publish', 'deploy'])
  for (const outputs of [
    { 'source-sha': 'other', 'artifact-id': '42' },
    { 'source-sha': '', 'artifact-id': '' },
  ]) {
    assert.deepEqual(entry(t, 'tag', config, {
      results: {
        build: { result: 'success', outputs },
      },
    }), ['verify', 'build'])
  }
  for (const job of ['publish', 'build']) {
    assert.deepEqual(entry(t, 'tag', config, {
      results: {
        [job]: { result: 'failure', outputs: {} },
      },
    }), job === 'build'
      ? ['verify', 'build']
      : ['verify', 'build', 'publish'])
  }
  assert.deepEqual(entry(t, 'tag', config, {
    results: {
      verify: {
        result: 'success',
        outputs: { 'source-sha': '' },
      },
    },
  }), ['verify'])
  assert.throws(() => entry(t, 'tag', config, { ref: 'refs/heads/main' }), /native tag ref/)
  assert.throws(() => entry(t, 'tag', { ...release, artifact: site }), /release-assets/)
})
