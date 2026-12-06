import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, readFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, test } from 'node:test'
import { parse } from 'yaml'
import { checkedCI } from '../lib/checked-ci.mjs'
import { check } from './check.mjs'
import { composite } from './composite.mjs'
import { evaluateExpression } from './expressions.mjs'
import { action, actionStep, fixture, linkReleaseIt, output, root, runStep, stubNpmPublication, workflow } from './helpers.mjs'

let log
beforeEach((t) => {
  log = t.mock.method(console, 'log', () => {})
})

const sha = 'a'.repeat(40)
const env = {
  EXPECTED_SHA: sha,
  GITHUB_SHA: sha,
  GITHUB_REPOSITORY: 'fixture/project',
  GITHUB_RUN_ID: '99',
  CI_WORKFLOW: '.github/workflows/ci.yml',
  CONFIG_FILE: '.github/xova.json',
  CI_WAIT_SECONDS: '0',
}
const base = 'repos/fixture/project/actions/'
const runsPath = `${base}workflows/ci.yml/runs?head_sha=${sha}&per_page=100`
const runPath = `${base}runs/42`
const jobsPath = `${runPath}/attempts/1/jobs?per_page=100`
function passedRun() {
  return {
    id: 42,
    run_attempt: 1,
    head_sha: sha,
    path: '.github/workflows/ci.yml',
    repository: { full_name: 'fixture/project' },
    head_repository: { full_name: 'fixture/project' },
    event: 'push',
    status: 'completed',
    conclusion: 'success',
  }
}
function passedJob() {
  return {
    run_id: 42,
    run_attempt: 1,
    head_sha: sha,
    status: 'completed',
    conclusion: 'success',
    steps: [
      { name: `Full code checks (.github/xova.json) at ${sha}`, status: 'completed', conclusion: 'success' },
    ],
  }
}
const fresh = { 'source-sha': '', 'run-id': '' }

function responses(overrides = {}) {
  const calls = []
  const values = {
    [runsPath]: [
      {
        workflow_runs: [
          passedRun(),
        ],
      },
    ],
    [runPath]: passedRun(),
    [jobsPath]: [
      {
        jobs: [
          passedJob(),
        ],
      },
    ],
    ...overrides,
  }
  const api = (path, paginated = false) => {
    calls.push({ path, paginated })
    assert.ok(path in values, `Unexpected CI API request: ${path}`)
    const value = values[path]
    if (value instanceof Error)
      throw value
    return structuredClone(typeof value === 'function'
      ? value()
      : value)
  }
  return { api, calls }
}

test('complete CI reuses only an exact native source and the successful final code guard', async () => {
  const source = responses()
  assert.deepEqual(await checkedCI(env, source), { 'source-sha': sha, 'run-id': '42' })
  assert.deepEqual(source.calls, [
    { path: runsPath, paginated: true },
    { path: runPath, paginated: false },
    { path: jobsPath, paginated: true },
    { path: runPath, paginated: false },
  ])
  const manual = passedRun()
  manual.event = 'workflow_dispatch'
  assert.deepEqual(await checkedCI(env, responses({
    [runsPath]: [
      {
        workflow_runs: [manual],
      },
    ],
    [runPath]: manual,
  })), { 'source-sha': sha, 'run-id': '42' })
})

test('pagination includes all CI jobs and does not hide a failed product matrix', async () => {
  const runs = [
    { workflow_runs: [] },
    {
      workflow_runs: [
        passedRun(),
      ],
    },
  ]
  const jobs = [
    {
      jobs: [
        {
          ...passedJob(),
          steps: [],
        },
      ],
    },
    {
      jobs: [
        passedJob(),
      ],
    },
  ]
  assert.equal((await checkedCI(env, responses({ [runsPath]: runs, [jobsPath]: jobs })))['source-sha'], sha)
  jobs.push({
    jobs: [
      {
        ...passedJob(),
        conclusion: 'failure',
        steps: [],
      },
    ],
  })
  assert.deepEqual(await checkedCI(env, responses({ [runsPath]: runs, [jobsPath]: jobs })), fresh)
})

test('parent commits, other workflows, forks, PRs and the calling run cannot supply CI evidence', async () => {
  for (const change of [
    {
      head_sha: 'b'.repeat(40),
    },
    { path: '.github/workflows/other.yml' },
    {
      repository: { full_name: 'other/project' },
    },
    {
      head_repository: { full_name: 'fork/project' },
    },
    { event: 'pull_request' },
    { event: 'pull_request_target' },
    { event: 'workflow_run' },
    { id: 99 },
  ]) {
    const source = responses({
      [runsPath]: [
        {
          workflow_runs: [
            {
              ...passedRun(),
              ...change,
            },
          ],
        },
      ],
    })
    assert.deepEqual(await checkedCI(env, source), fresh, JSON.stringify(change))
    assert.equal(source.calls.length, 1)
  }
})

test('green docs-only runs, skipped checks and mismatched configurations require complete checks', async () => {
  for (const job of [
    {
      ...passedJob(),
      steps: [],
    },
    {
      ...passedJob(),
      conclusion: 'skipped',
    },
    {
      ...passedJob(),
      status: 'in_progress',
    },
    {
      ...passedJob(),
      head_sha: 'b'.repeat(40),
    },
    {
      ...passedJob(),
      run_id: 41,
    },
    {
      ...passedJob(),
      run_attempt: 2,
    },
    ...[
      { name: 'Confirm checked source' },
      { name: `Full code checks (other.json) at ${sha}` },
      { name: `Full code checks (.github/xova.json) at ${'b'.repeat(40)}` },
      { status: 'in_progress' },
      { conclusion: 'skipped' },
      { conclusion: 'failure' },
    ].map(change => ({
      ...passedJob(),
      steps: [
        {
          ...passedJob().steps[0],
          ...change,
        },
      ],
    })),
  ]) {
    assert.deepEqual(await checkedCI(env, responses({
      [jobsPath]: [
        {
          jobs: [job],
        },
      ],
    })), fresh, JSON.stringify(job))
  }
})

test('the newest matching CI run must succeed; old successful attempts do not override failures', async () => {
  for (const conclusion of [
    'failure',
    'cancelled',
    'timed_out',
    'action_required',
    'skipped',
    null,
  ]) {
    const source = responses({
      [runsPath]: [
        {
          workflow_runs: [
            {
              ...passedRun(),
              id: 41,
            },
            passedRun(),
          ],
        },
      ],
      [runPath]: {
        ...passedRun(),
        conclusion,
      },
    })
    assert.deepEqual(await checkedCI(env, source), fresh, conclusion)
    assert.equal(source.calls.some(call => call.path.includes('/jobs')), false)
  }
})

test('a late CI run gets one brief discovery retry within the existing wait budget', async () => {
  for (const [seconds, appears, expectedWait, expectedReads] of [
    [2, true, 2000, 2],
    [60, false, 5000, 2],
    [0, false, 0, 1],
  ]) {
    let elapsed = 0
    let reads = 0
    const source = responses({
      [runsPath]: () => [
        {
          workflow_runs: ++reads === 2 && appears
            ? [
                passedRun(),
              ]
            : [],
        },
      ],
    })
    const result = await checkedCI({
      ...env,
      CI_WAIT_SECONDS: String(seconds),
    }, {
      ...source,
      now: () => elapsed,
      sleep: async (delay) => { elapsed += delay },
    })
    assert.deepEqual(result, appears
      ? { 'source-sha': sha, 'run-id': '42' }
      : fresh)
    assert.equal(elapsed, expectedWait)
    assert.equal(reads, expectedReads)
  }
})

test('run-attempt evidence is checked again before reuse and cannot survive a concurrent rerun', async () => {
  const attempt2 = {
    ...passedRun(),
    run_attempt: 2,
  }
  const source = responses({
    [runPath]: attempt2,
    [`${runPath}/attempts/2/jobs?per_page=100`]: [
      {
        jobs: [
          {
            ...passedJob(),
            steps: [],
          },
        ],
      },
    ],
  })
  assert.deepEqual(await checkedCI(env, source), fresh)
  assert.equal(source.calls.some(call => call.path === jobsPath), false)
  const secondAttemptJobs = `${runPath}/attempts/2/jobs?per_page=100`
  assert.equal((await checkedCI(env, responses({
    [runPath]: attempt2,
    [secondAttemptJobs]: [
      {
        jobs: [
          {
            ...passedJob(),
            run_attempt: 2,
          },
        ],
      },
    ],
  })))['source-sha'], sha)
  assert.deepEqual(await checkedCI(env, responses({
    [runPath]: attempt2,
    [secondAttemptJobs]: [
      {
        jobs: [
          passedJob(),
        ],
      },
    ],
  })), fresh)
  for (const change of [
    { run_attempt: 2 },
    { status: 'queued', conclusion: null },
    { conclusion: 'failure' },
    {
      head_sha: 'b'.repeat(40),
    },
    { id: 43 },
  ]) {
    let reads = 0
    assert.deepEqual(await checkedCI(env, responses({
      [runPath]: () => ++reads === 1
        ? passedRun()
        : {
            ...passedRun(),
            ...change,
          },
    })), fresh)
  }
})

test('pending CI is awaited within a bounded clock and otherwise falls back to fresh checks', async () => {
  let time = 0
  const waits = []
  const pending = {
    ...passedRun(),
    status: 'in_progress',
    conclusion: null,
  }
  const source = responses({
    [runPath]: () => time === 0
      ? pending
      : passedRun(),
  })
  const clock = {
    now: () => time,
    sleep: async (milliseconds) => {
      waits.push(milliseconds)
      time += milliseconds
    },
  }
  assert.equal((await checkedCI({ ...env, CI_WAIT_SECONDS: '20' }, {
    ...source,
    ...clock,
  }))['source-sha'], sha)
  assert.deepEqual(waits, [15000])
  for (const status of [
    'queued',
    'in_progress',
    'waiting',
    'requested',
    'pending',
    'unknown',
  ]) {
    time = 0
    waits.length = 0
    const source = responses({
      [runPath]: { ...pending, status },
    })
    assert.deepEqual(await checkedCI({ ...env, CI_WAIT_SECONDS: '2' }, {
      ...source,
      ...clock,
    }), fresh)
    assert.match(log.mock.calls.at(-1).arguments[0], /^::warning::/)
    assert.ok(time <= 2000)
    assert.deepEqual(await checkedCI(env, {
      ...source,
      ...clock,
      sleep: () => assert.fail('Zero wait slept'),
    }), fresh)
  }
})

test('API permission, transport and incomplete-response errors never grant reuse', async () => {
  for (const path of [runsPath, runPath, jobsPath]) {
    for (const value of [
      new Error('HTTP 403'),
      new Error('HTTP 404'),
      new Error('timeout'),
      null,
      {},
    ])
      assert.deepEqual(await checkedCI(env, responses({ [path]: value })), fresh)
  }
  await checkedCI(env, responses({
    [runsPath]: new Error('HTTP 403'),
  }))
  assert.match(log.mock.calls.at(-1).arguments[0], /^::warning::/)
  for (const pages of [
    [],
    [
      { jobs: [] },
    ],
    [
      {
        jobs: [
          passedJob(),
        ],
      },
      {},
    ],
  ])
    assert.deepEqual(await checkedCI(env, responses({ [jobsPath]: pages })), fresh)
})

test('invalid native sources and selectors stop before any CI API calls', async () => {
  for (const change of [
    { EXPECTED_SHA: '' },
    {
      GITHUB_SHA: 'b'.repeat(40),
    },
    { GITHUB_REPOSITORY: '../other' },
    { CI_WORKFLOW: 'ci.yml' },
    { CI_WORKFLOW: '.github/workflows/../ci.yml' },
    { CONFIG_FILE: '' },
    { CONFIG_FILE: '../config.json' },
    { CONFIG_FILE: 'config\n.json' },
    { CI_WAIT_SECONDS: '-1' },
    { CI_WAIT_SECONDS: '1.5' },
    { CI_WAIT_SECONDS: '1801' },
  ]) {
    await assert.rejects(checkedCI({
      ...env,
      ...change,
    }, {
      api: () => assert.fail('Invalid input called GitHub'),
    }), { code: 'INVALID_CI_INPUT' })
  }
})

test('the shipped final guard distinguishes real complete checks from docs-only checks and failed checks', (t) => {
  const project = fixture(t)
  project.write('.github/xova.json', {
    schemaVersion: 1,
    setup: { 'install-command': ':' },
    code: {
      'check-command': 'node --check source.js',
      'docs-only-command': ':',
      'docs-only-paths': ['docs/**'],
    },
  })
  const base = project.commit('chore: configure')
  project.write('docs/guide.md', 'Only documentation changed.')
  const source = project.commit('chore(release): candidate with documentation')
  const complete = check(project)
  assert.equal(complete.status, 0, complete.logs)
  assert.equal(complete.steps.at(-1).name, `Full code checks (.github/xova.json) at ${source}`)
  const reduced = check(project, { 'detect-changes': true }, undefined, {
    event_name: 'push',
    ref: 'refs/heads/main',
    event: { before: base },
  })
  assert.equal(reduced.status, 0, reduced.logs)
  assert.equal(reduced.outputs['full-code-check-required'], 'false')
  assert.equal(reduced.steps.at(-1).name, 'Confirm checked source')
  project.write('source.js', 'invalid javascript {')
  project.commit('test: failing source')
  assert.notEqual(check(project).status, 0)
  assert.equal(workflow('check').jobs.check.steps.at(-1).uses, '$/actions/check-source')
})

test('the public action awaits the CLI result without toolkit dependencies or remote writes', (t) => {
  const project = fixture(t)
  project.write('api-responses.json', {
    [runsPath]: [
      {
        workflow_runs: [
          passedRun(),
        ],
      },
    ],
    [runPath]: passedRun(),
    [jobsPath]: [
      {
        jobs: [
          passedJob(),
        ],
      },
    ],
  })
  project.write('bin/gh.cjs', `#!${process.execPath}\n${[
    'const fs = require(\'node:fs\');',
    'const args = process.argv.slice(2);',
    'if (args[0] !== \'api\') process.exit(90);',
    'fs.appendFileSync(process.env.API_CALLS, JSON.stringify(args) + \'\\n\');',
    'const data = JSON.parse(fs.readFileSync(process.env.API_RESPONSES))[args[1]];',
    'if (!data) process.exit(91);',
    'console.log(JSON.stringify(data));',
  ].join('\n')}`)
  chmodSync(join(project.cwd, 'bin/gh.cjs'), 0o755)
  symlinkSync('gh.cjs', join(project.cwd, 'bin/gh'))
  const result = composite('check-ci-run', project.cwd, { 'expected-sha': sha, 'wait-seconds': '0' }, {
    GITHUB_SHA: sha,
    GITHUB_RUN_ID: '99',
    PATH: `${join(project.cwd, 'bin')}:${process.env.PATH}`,
    API_CALLS: join(project.cwd, 'calls'),
    API_RESPONSES: join(project.cwd, 'api-responses.json'),
  })
  assert.equal(result.status, 0, result.logs)
  assert.deepEqual(result.outputs, { 'source-sha': sha, 'run-id': '42', 'input-error': 'false' })
  const calls = readFileSync(join(project.cwd, 'calls'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(calls[0], [
    'api',
    runsPath,
    '--paginate',
    '--slurp',
  ])
  assert.deepEqual(calls[2], [
    'api',
    jobsPath,
    '--paginate',
    '--slurp',
  ])
})

const shared = workflow('check-ci')
const defaultInputs = Object.fromEntries(Object.entries(shared.on.workflow_call.inputs).map(([key, input]) => [key, input.default]))

// Evaluate the shipped gates with only their direct dependencies. GitHub owns scheduling.
function evaluate(value, { needs = {}, jobs = {}, source = sha, inputs = defaultInputs, steps = {}, status = 'success', cancelled = false } = {}) {
  return evaluateExpression(value, {
    needs,
    jobs,
    github: { sha: source },
    inputs,
    steps,
    job: { status },
    cancelled: () => cancelled,
  })
}

function jobAllowed(job, results, context = {}) {
  const needs = Object.fromEntries([job.needs || []].flat().map(id => [id, results[id]]))
  if (!job.if?.includes('cancelled()') && Object.values(needs).some(job => job.result !== 'success'))
    return false
  return evaluate(job.if || 'true', { ...context, needs })
}

const standard = {
  inputs: { 'run-check-on-miss': true },
}
function jobResult(result, source = '') {
  return {
    result,
    outputs: { 'source-sha': source },
  }
}
const sourceOutput = shared.on.workflow_call.outputs['source-sha'].value

function lookupOutput(status, outputs, outcome = 'success', source = sha) {
  return evaluate(shared.jobs.lookup.outputs['source-sha'], {
    status,
    source,
    steps: {
      ci: { outcome, outputs },
    },
  })
}

test('standard publication requires verification while custom matrices keep their own fallback', () => {
  const { verify, publish } = workflow('tag').jobs
  assert.equal(verify.uses, './.github/workflows/check-ci.yml')
  assert.deepEqual(verify.permissions, { contents: 'read', actions: 'read' })
  assert.equal(verify.with['run-check-on-miss'], true)
  assert.equal(publish.with['expected-sha'], '${{ github.sha }}')
  for (const result of [
    'success',
    'failure',
    'cancelled',
    'skipped',
  ]) {
    assert.equal(jobAllowed(publish, {
      plan: {
        result: 'success',
        outputs: {
          tasks: JSON.stringify({ code: true, publish: true }),
        },
      },
      verify: jobResult(result, sha),
      assets: jobResult('skipped'),
    }), result === 'success')
  }

  const matrix = parse(readFileSync(join(root, 'test/fixtures/matrix/publish.yml'), 'utf8')).jobs
  assert.equal(matrix.ci.with?.['run-check-on-miss'], undefined)
  assert.equal(shared.on.workflow_call.inputs['run-check-on-miss'].default, false)
  assert.ok(matrix.checks.strategy.matrix.os.length > 1)
  for (const ci of [
    jobResult('success', sha),
    jobResult('success'),
    jobResult('failure'),
    jobResult('skipped'),
    jobResult('cancelled'),
  ]) {
    const reuse = ci.result === 'success' && ci.outputs['source-sha'] === sha
    const fallback = ci.result === 'success' && !reuse
    assert.equal(jobAllowed(matrix.checks, { ci }), fallback)
    for (const checks of [
      jobResult('skipped'),
      jobResult('success', sha),
      jobResult('success'),
      jobResult('failure', sha),
    ]) {
      assert.equal(jobAllowed(matrix.publish, { ci, checks }), ci.result === 'success'
      && ((reuse && checks.result === 'skipped') || (checks.result === 'success' && checks.outputs['source-sha'] === sha)))
    }
  }
})

test('the shared verifier reuses an exact SHA or requires a successful full fallback', () => {
  const { lookup, check, reject } = shared.jobs
  assert.equal(lookup['continue-on-error'], true)
  assert.equal(check.uses, './.github/workflows/check.yml')
  assert.deepEqual(check.permissions, { contents: 'read' })
  assert.equal(check.with['detect-changes'], undefined)
  assert.equal(workflow('check').on.workflow_call.inputs['detect-changes'].default, false)
  const step = lookup.steps.at(-1)
  assert.equal(step.uses, '$/actions/check-ci-run')
  assert.equal(step.with['expected-sha'], '${{ github.sha }}')
  for (const key of ['config-file', 'workflow-file', 'wait-seconds']) assert.equal(step.with[key], `\${{ inputs.${key} }}`)
  for (const outcome of ['failure', 'cancelled', 'skipped']) assert.equal(lookupOutput('success', { 'source-sha': sha }, outcome), '')
  assert.equal(lookupOutput('success', {
    'source-sha': 'b'.repeat(40),
  }), '')

  for (const lookup of [
    jobResult('success', sha),
    jobResult('success'),
    jobResult('failure'),
  ]) {
    const hit = lookup.outputs['source-sha'] === sha
    assert.equal(jobAllowed(check, { lookup }), false)
    assert.equal(jobAllowed(check, { lookup }, standard), !hit)
    assert.equal(jobAllowed(check, { lookup }, { ...standard, cancelled: true }), false)
    const jobs = {
      lookup,
      check: jobResult('skipped'),
    }
    assert.equal(jobAllowed(reject, jobs), false)
    assert.equal(evaluate(sourceOutput, { jobs }), hit ? sha : '')
    for (const checked of [
      jobResult('skipped'),
      jobResult('cancelled', sha),
      jobResult('failure', sha),
      jobResult('success'),
      jobResult('success', 'b'.repeat(40)),
      jobResult('success', sha),
    ]) {
      if (hit && checked.result !== 'skipped')
        continue
      jobs.check = checked
      const verified = hit || (checked.result === 'success' && checked.outputs['source-sha'] === sha)
      assert.equal(jobAllowed(reject, jobs, standard), !verified && checked.result !== 'failure')
      if (verified)
        assert.equal(evaluate(sourceOutput, { jobs }), sha)
    }
  }
})

test('fatal lookup inputs block the caller while ordinary misses need no reporting job', (t) => {
  const project = fixture(t)
  const result = runStep(actionStep('check-ci-run', 'ci').run, project.cwd, {
    ...env,
    EXPECTED_SHA: 'b'.repeat(40),
    XOVA_ACTION_PATH: join(root, 'actions/check-ci-run'),
  })
  assert.notEqual(result.status, 0, output(result))
  const outputs = Object.fromEntries(readFileSync(join(project.cwd, 'step-output'), 'utf8').trim().split('\n').map(line => line.split('=')))
  assert.deepEqual(outputs, { 'input-error': 'true' })
  assert.match(action('check-ci-run').outputs['input-error'].value, /steps.ci.outputs.input-error/)
  const { check, reject, lookup } = shared.jobs
  assert.equal(evaluate(lookup.outputs['input-error'], {
    steps: {
      ci: { outputs },
    },
  }), 'true')
  const reported = runStep(reject.steps[0].run, project.cwd)
  assert.notEqual(reported.status, 0)
  assert.match(output(reported), /::error::/)
  for (const invalid of [
    { result: 'failure', outputs },
    { result: 'success', outputs },
    jobResult('skipped'),
  ]) {
    const jobs = {
      lookup: invalid,
      check: jobResult('skipped'),
    }
    for (const context of [{}, standard]) {
      assert.equal(jobAllowed(check, jobs, context), false)
      assert.equal(jobAllowed(reject, jobs, context), true)
    }
  }
})

test('failed and timed-out lookup steps require full fallback despite implicit status gates', (t) => {
  for (const timeout of [false, true]) {
    const project = fixture(t)
    project.write('.github/xova.json', {
      schemaVersion: 1,
      setup: { 'install-command': ':' },
      code: { 'check-command': 'node --check source.js && touch fallback-ran' },
    })
    const source = project.commit('test: complete fallback')
    // Replace the external Node runtime to exercise failure before the lookup CLI
    // can produce outputs. exec ensures timeout kills the process without orphans.
    project.write('bin/node', `#!/bin/bash\nprintf started > "$LOOKUP_STARTED"\n${timeout ? 'while :; do :; done\n' : 'exit 17\n'}`)
    chmodSync(join(project.cwd, 'bin/node'), 0o755)
    const outputPath = join(project.cwd, 'lookup-output')
    const failed = spawnSync('/bin/bash', [
      '-e',
      '-o',
      'pipefail',
      '-c',
      `exec ${actionStep('check-ci-run', 'ci').run}`,
    ], {
      cwd: project.cwd,
      encoding: 'utf8',
      timeout: 1000,
      killSignal: 'SIGKILL',
      env: {
        ...process.env,
        PATH: join(project.cwd, 'bin'),
        GITHUB_OUTPUT: outputPath,
        XOVA_ACTION_PATH: join(root, 'actions/check-ci-run'),
        LOOKUP_STARTED: join(project.cwd, 'lookup-started'),
      },
    })
    assert.equal(existsSync(join(project.cwd, 'lookup-started')), true)
    if (timeout)
      assert.equal(failed.error?.code, 'ETIMEDOUT')
    else assert.equal(failed.status, 17)
    assert.equal(existsSync(outputPath), false, 'An infrastructure failure fabricated CI evidence')
    const lookup = jobResult('failure', lookupOutput('failure', { 'source-sha': source }, 'success', source))
    assert.equal(lookup.outputs['source-sha'], '')
    assert.equal(jobAllowed(shared.jobs.check, { lookup }, { ...standard, source }), true)
    const fallback = check(project)
    assert.equal(fallback.status, 0, fallback.logs)
    assert.equal(existsSync(join(project.cwd, 'fallback-ran')), true)
    const jobs = {
      lookup,
      check: { result: 'success', outputs: fallback.outputs },
    }
    assert.equal(evaluate(sourceOutput, { jobs, source }), source)
  }
})

test('a reused CI result feeds the candidate SHA to publication of the verified tarball', async (t) => {
  const publisher = workflow('publish').jobs.npm.steps.find(step => step.id === 'publish')
  assert.equal(publisher.uses, '$/actions/publish-npm')
  assert.match(publisher.with['tarball-verify-command'], /npm.tarball-verify-command/)
  const configFile = '.github/package.json'
  const project = fixture(t)
  project.write(configFile, {
    schemaVersion: 1,
    setup: { 'install-command': ':' },
    code: { 'check-command': 'node --check source.js' },
  })
  const source = project.commit('chore(release): final candidate')
  project.git('tag', '-f', 'v0.1.0')
  const context = {
    source,
    inputs: { ...standard.inputs, 'config-file': configFile },
  }
  const checked = check(project, { 'config-file': configFile })
  assert.equal(checked.status, 0, checked.logs)
  const run = {
    ...passedRun(),
    head_sha: source,
  }
  const job = {
    ...passedJob(),
    head_sha: source,
    steps: checked.steps,
  }
  const selector = evaluate(shared.jobs.lookup.steps.at(-1).with['config-file'], context)
  const ci = await checkedCI({
    ...env,
    CONFIG_FILE: selector,
    EXPECTED_SHA: source,
    GITHUB_SHA: source,
  }, {
    api: (path) => {
      if (path.includes('/workflows/')) {
        return [
          {
            workflow_runs: [run],
          },
        ]
      }
      if (path.includes('/jobs?')) {
        return [
          {
            jobs: [job],
          },
        ]
      }
      return run
    },
  })
  const jobs = {
    lookup: jobResult('success', lookupOutput('success', ci, 'success', source)),
    check: jobResult('skipped'),
  }
  const expected = evaluate(sourceOutput, { ...context, jobs })
  assert.equal(expected, source)
  linkReleaseIt(project.cwd)
  const published = composite('publish-npm', project.cwd, {
    'release-tag': 'v0.1.0',
    'expected-sha': expected,
    'verify-command': 'mkdir -p dist && cp source.js dist/index.js',
    'tarball-verify-command': 'cp "$TARBALL" checked.tgz',
  }, {
    ...stubNpmPublication(project),
    GITHUB_SHA: source,
    GITHUB_REF: 'refs/tags/v0.1.0',
  })
  assert.equal(published.status, 0, published.logs)
  const digest = createHash('sha256').update(readFileSync(join(project.cwd, 'checked.tgz'))).digest('hex')
  assert.equal(JSON.parse(readFileSync(join(project.cwd, 'publication.json'))).digest, digest)
  assert.equal(published.outputs['tarball-sha256'], digest)
})
