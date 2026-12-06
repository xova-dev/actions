import assert from 'node:assert/strict'
import { test } from 'node:test'
import { composite } from './composite.mjs'
import { evaluateExpression, resolveFields } from './expressions.mjs'
import { exampleWorkflow, fixture, workflow } from './helpers.mjs'

// Execute the entry's config step and job gates. Leaf workflows are tested separately.
function entry(t, name, config, { event = 'push', ref = name === 'tag'
  ? 'refs/tags/v1.0.0'
  : 'refs/heads/main', results = {} } = {}) {
  const project = fixture(t)
  const inputs = { 'config-file': 'project.json' }
  project.write(inputs['config-file'], { schemaVersion: 1, ...config })
  const sha = project.commit('ci: configure project')
  const github = { sha, ref, event_name: event }
  const { jobs } = workflow(name)
  const step = jobs.plan.steps.at(-1)
  const selected = composite(step.uses.slice('$/actions/'.length), project.cwd, resolveFields(step.with, { github, inputs }), {
    GITHUB_SHA: sha,
    GITHUB_REF: ref,
    GITHUB_EVENT_NAME: event,
  })
  assert.equal(selected.status, 0, selected.logs)
  const completed = {
    plan: {
      result: 'success',
      outputs: resolveFields(jobs.plan.outputs, {
        steps: { [step.id]: selected },
      }),
    },
  }
  const scheduled = []
  for (const [id, job] of Object.entries(jobs)) {
    if (id === 'plan')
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

const code = { 'check-command': 'true' }
const site = {
  'provider': 'github-pages',
  'build-command': 'true',
  'check-command': 'true',
  'output-directory': 'site',
}
const branch = { ...site, 'deployment-branch': 'main' }
const files = { ...site, provider: 'none', kind: 'release-assets' }

test('CI selects code, downloads or branch deployment for the exact event', (t) => {
  assert.deepEqual(entry(t, 'ci', { code }), ['check'])
  assert.deepEqual(entry(t, 'ci', { artifact: files }), ['build'])
  const config = { code, artifact: branch }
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
    const policy = (number, runId) => resolveFields(definition.concurrency, {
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
  function start(concurrency, run, context) {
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
        tasks: JSON.stringify({ code: true, build: true, deploy: true }),
      },
    },
  }
  const scope = run => ({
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
  assert.deepEqual(entry(t, 'tag', { code }), ['verify'])
  assert.deepEqual(entry(t, 'tag', { artifact: files }), ['build'])
  assert.deepEqual(entry(t, 'tag', { 'github-release': {} }), ['publish'])
  const npm = { 'verify-command': 'true' }
  assert.deepEqual(entry(t, 'tag', { code, npm, artifact: branch }), ['verify', 'publish'])
  const release = {
    'github-release': {
      assets: ['app.zip'],
    },
    'artifact': files,
  }
  assert.deepEqual(entry(t, 'tag', release), ['assets', 'publish'])
  assert.deepEqual(entry(t, 'tag', release, {
    results: {
      assets: { result: 'failure', outputs: {} },
    },
  }), ['assets'])
  const config = { code, npm, artifact: site }
  assert.deepEqual(entry(t, 'tag', config), ['verify', 'publish', 'build', 'deploy'])
  for (const job of ['publish', 'build']) {
    assert.deepEqual(entry(t, 'tag', config, {
      results: {
        [job]: { result: 'failure', outputs: {} },
      },
    }), ['verify', 'publish', 'build'])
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
