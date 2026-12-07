import type { Mock } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, readFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, test } from 'node:test'
import { checkedCI } from '../src/checked-ci.ts'
import { env, jobsPath, passedJob, passedRun, responses, runPath, runsPath, sha } from './fixtures/ci-evidence.ts'
import { action, fixture } from './support/helpers.ts'
import { check } from './support/run-check.ts'
import { composite } from './support/run-composite.ts'

let log: Mock<typeof console.log>
beforeEach((t) => {
  assert.ok('mock' in t)
  log = t.mock.method(console, 'log', () => {})
})

const fresh = { 'source-sha': '', 'run-id': '' }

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
      { name: 'Check source' },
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
    assert.deepEqual(await checkedCI(env, source), fresh, String(conclusion))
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
  const waits: number[] = []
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
    sleep: async (milliseconds: number) => {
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
    assert.match(log.mock.calls.at(-1)!.arguments[0], /^::warning::/)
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
  assert.match(log.mock.calls.at(-1)!.arguments[0], /^::warning::/)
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
    checks: {
      full: 'node --check source.js',
      docs: ':',
    },
    docs: {
      paths: ['docs/**'],
    },
  })
  const base = project.commit('chore: configure')
  project.write('docs/guide.md', 'Only documentation changed.')
  const source = project.commit('chore(release): candidate with documentation')
  const complete = check(project)
  assert.equal(complete.status, 0, complete.logs)
  assert.equal(complete.steps.at(-1)?.name, `Full code checks (.github/xova.json) at ${source}`)
  const reduced = check(project, { 'detect-changes': true }, undefined, {
    event_name: 'push',
    ref: 'refs/heads/main',
    event: { before: base },
  })
  assert.equal(reduced.status, 0, reduced.logs)
  assert.equal(reduced.outputs['check-mode'], 'docs')
  assert.equal(reduced.outputs['source-sha'], source)
  assert.equal(reduced.steps.at(-1)?.name, 'Check source')
  project.write('source.js', 'invalid javascript {')
  project.commit('test: failing source')
  assert.notEqual(check(project).status, 0)
  assert.equal(action('check').runs.steps.find(step => step.id === 'checked')!.with.command, 'source')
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
  const result = composite('cli', project.cwd, { command: 'checked-ci' }, {
    ...env,
    GITHUB_SHA: sha,
    GITHUB_RUN_ID: '99',
    PATH: `${join(project.cwd, 'bin')}:${process.env.PATH}`,
    API_CALLS: join(project.cwd, 'calls'),
    API_RESPONSES: join(project.cwd, 'api-responses.json'),
  })
  assert.equal(result.status, 0, result.logs)
  assert.deepEqual(result.outputs, { 'source-sha': sha, 'run-id': '42' })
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
