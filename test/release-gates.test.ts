import type { Fields, Job } from './support/helpers.ts'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { parse } from 'yaml'
import { checkedCI } from '../src/checked-ci.ts'
import { env, jobsPath, passedJob, passedRun, responses, runPath, runsPath, sha } from './fixtures/ci-evidence.ts'
import { evaluateExpression } from './support/expressions.ts'
import { action, fixture, linkReleaseIt, root, runCliStep, runStep, stubNpmPublication, workflow } from './support/helpers.ts'
import { check, plannedCheck, runJob } from './support/run-check.ts'
import { composite } from './support/run-composite.ts'

const shared = workflow('verify')
const defaultInputs = Object.fromEntries(Object.entries(shared.on.workflow_call.inputs).map(([key, input]) => [key, input.default]))

// Evaluate the shipped gates with only their direct dependencies. GitHub owns scheduling.
function evaluate(value: string, { needs = {}, jobs = {}, source = sha, inputs = defaultInputs, steps = {}, status = 'success', cancelled = false } = {}) {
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

function jobAllowed(job: Job, results: Record<string, { result: string, outputs: object }>, context = {}) {
  const needs = Object.fromEntries([job.needs || []].flat().map(id => [id, results[id]]))
  if (!job.if?.includes('cancelled()') && Object.values(needs).some(job => job.result !== 'success'))
    return false
  return evaluate(job.if || 'true', { ...context, needs })
}

function jobResult(result: string, source = '') {
  return {
    result,
    outputs: { 'source-sha': source },
  }
}
const step = (id: string) => shared.jobs.verify.steps.find(item => item.id === id)!
const ciStep = step('ci')
const selectStep = step('lookup')
const resultStep = shared.jobs.result.steps.at(-1)!

function runGate(script: string, cwd: string, env: Fields) {
  const outputPath = join(cwd, 'step-output')
  writeFileSync(outputPath, '')
  const { status, stderr } = runStep(script, cwd, env)
  return {
    status,
    stderr,
    output: readFileSync(outputPath, 'utf8').trim(),
  }
}

function select(cwd: string, outcome: string, evidence: Fields, lookupOnly = false, native = sha) {
  return runGate(selectStep.run, cwd, {
    OUTCOME: outcome,
    INPUT_ERROR: evidence['input-error'] || '',
    SOURCE_SHA: evidence['source-sha'] || '',
    LOOKUP_ONLY: String(lookupOnly),
    GITHUB_SHA: native,
  })
}
function confirm(cwd: string, hit: boolean, checked: Fields, native = sha) {
  return runGate(resultStep.run, cwd, {
    HIT: String(hit),
    FALLBACK: 'success',
    CHECK_MODE: checked['check-mode'] || '',
    CHECKED_SHA: checked['source-sha'] || '',
    GITHUB_SHA: native,
  })
}

test('standard publication requires verification while custom matrices keep their own fallback', () => {
  const { verify, publish } = workflow('tag').jobs
  assert.equal(verify.uses, './.github/workflows/verify.yml')
  assert.deepEqual(verify.permissions, { contents: 'read', actions: 'read' })
  assert.equal(verify.with['lookup-only'], undefined)
  assert.equal(publish.with['expected-sha'], '${{ github.sha }}')
  for (const result of [
    'success',
    'failure',
    'cancelled',
    'skipped',
  ]) {
    assert.equal(jobAllowed(publish, {
      verify: {
        result,
        outputs: {
          'source-sha': sha,
          'ctx': JSON.stringify({
            plan: {
              check: { mode: 'full' },
              publish: true,
            },
          }),
        },
      },
      build: jobResult('skipped'),
    }), result === 'success')
  }

  const matrix = parse(readFileSync(join(root, 'test/fixtures/matrix/publish.yml'), 'utf8')).jobs
  assert.equal(matrix.ci.with['lookup-only'], true)
  assert.equal(shared.on.workflow_call.inputs['lookup-only'].default, false)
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

test('a tag lookup miss accepts only successful full checks at the native SHA', (t) => {
  const project = fixture(t)
  for (const mode of ['full', 'docs', '']) {
    for (const checked of [
      sha,
      'b'.repeat(40),
    ]) {
      const result = confirm(project.cwd, false, { 'source-sha': checked, 'check-mode': mode })
      assert.equal(result.status === 0, mode === 'full' && checked === sha, result.stderr)
    }
  }
  assert.equal(shared.jobs.fallback.uses, workflow('ci').jobs.check.uses)
  assert.equal(shared.jobs.result.outputs['source-sha'], '${{ steps.result.outputs.source-sha }}')
})

test('custom and planned tag verification return the same full evidence on a miss', (t) => {
  const project = fixture(t)
  project.write('.github/xova.json', {
    schemaVersion: 1,
    setup: { 'install-command': ':' },
    checks: {
      matrix: {
        command: 'test ! -f "fail-$XOVA_MATRIX_PROFILE" && touch verified',
        include: [
          { 'os': 'ubuntu-latest', 'node-version': '24.x', 'profile': 'full' },
          { 'os': 'windows-latest', 'node-version': '24.x', 'profile': 'platform' },
        ],
      },
    },
  })
  const source = project.commit('test: release candidate')
  project.write('bin/gh', '#!/bin/sh\nexit 1\n')
  chmodSync(join(project.cwd, 'bin/gh'), 0o755)
  function verify(planTag: boolean, lookupOnly: boolean): ReturnType<typeof runJob> {
    const environment = {
      GITHUB_SHA: source,
      GITHUB_REF: 'refs/tags/v1',
      GITHUB_EVENT_NAME: 'push',
      GITHUB_REPOSITORY: 'fixture/project',
      PATH: `${join(project.cwd, 'bin')}:${process.env.PATH}`,
    }
    const run = runJob(shared.jobs.verify, project, {
      inputs: {
        ...defaultInputs,
        'plan-tag': planTag,
        'lookup-only': lookupOnly,
        'wait-seconds': 0,
      },
      github: { sha: source, token: '' },
    }, environment, () => ({}))
    assert.equal(run.status, 0, run.logs)
    const needs = {
      verify: { result: 'success', outputs: run.outputs },
      fallback: { result: 'skipped', outputs: {} },
    }
    if (evaluate(shared.jobs.fallback.if, { needs })) {
      const checked = plannedCheck(project, String(evaluate(shared.jobs.fallback.with.ctx, { needs })), false, environment, () => ({}))
      needs.fallback = {
        result: checked.status === 0
          ? 'success'
          : 'failure',
        outputs: { 'source-sha': '', 'check-mode': '', ...checked.outputs },
      }
    }
    const result = evaluate(shared.jobs.result.if, { needs })
      ? runJob(shared.jobs.result, project, { needs }, environment, () => ({}))
      : {
          status: 0,
          outputs: { 'source-sha': '' },
          logs: '',
          steps: [],
        }
    return {
      ...run,
      ...result,
      steps: [
        ...run.steps,
        ...result.steps,
      ],
      outputs: {
        ...run.outputs,
        ...result.outputs,
      },
    }
  }
  const lookup = verify(false, true)
  assert.equal(lookup.status, 0, lookup.logs)
  assert.equal(lookup.outputs['source-sha'], '')
  assert.equal(lookup.outputs['run-id'], '')
  assert.equal(existsSync(join(project.cwd, 'verified')), false)
  for (const planned of [false, true]) {
    const run = verify(planned, false)
    assert.equal(run.status, 0, run.logs)
    assert.equal(run.outputs['source-sha'], source)
    assert.equal(run.outputs['run-id'], '')
    assert.equal(existsSync(join(project.cwd, 'verified')), true)
    assert.equal(run.steps.filter(step => ['project', 'prepare'].includes(step.name)).length, 1)
    if (planned)
      assert.equal(JSON.parse(run.outputs.ctx).source.sha, source)
  }
  project.write('fail-platform', '')
  const failed = verify(true, false)
  assert.notEqual(failed.status, 0)
  assert.ok(!failed.outputs['source-sha'])
})

test('the shared verifier reuses an exact SHA or requires a successful full fallback', (t) => {
  const project = fixture(t)
  assert.equal(ciStep.with.command, 'checked-ci')
  assert.equal(ciStep['continue-on-error'], true)
  assert.equal(shared.jobs.fallback.if, 'needs.verify.outputs.fallback == \'true\'')
  assert.equal(workflow('tag').jobs.verify.with['plan-tag'], true)
  for (const state of ['success', 'failure', 'skipped']) {
    for (const candidate of [
      sha,
      'b'.repeat(40),
      '',
    ]) {
      for (const only of [true, false]) {
        const selected = select(project.cwd, state, { 'source-sha': candidate }, only)
        assert.equal(selected.status, 0, selected.stderr)
        const hit = state === 'success' && candidate === sha
        assert.equal(selected.output, hit
          ? 'hit=true'
          : only ? '' : 'check=true')
        const result = confirm(project.cwd, hit, {})
        assert.equal(result.status === 0, hit, result.stderr)
        if (hit)
          assert.equal(result.output, `source-sha=${sha}`)
      }
    }
  }
})

test('fatal lookup inputs block the caller while ordinary misses need no reporting job', (t) => {
  const project = fixture(t)
  const result = runCliStep(ciStep, project.cwd, {
    ...env,
    EXPECTED_SHA: 'b'.repeat(40),
  })
  assert.notEqual(result.status, 0)
  const outputs = Object.fromEntries(readFileSync(join(project.cwd, 'step-output'), 'utf8').trim().split('\n').map(line => line.split('=')))
  assert.deepEqual(outputs, { 'input-error': 'true' })
  for (const only of [true, false]) assert.notEqual(select(project.cwd, 'failure', outputs, only).status, 0)
})

test('failed and timed-out lookup steps require full fallback despite implicit status gates', (t) => {
  for (const timeout of [false, true]) {
    const project = fixture(t)
    project.write('.github/xova.json', {
      schemaVersion: 1,
      setup: { 'install-command': ':' },
      checks: { full: 'node --check source.js && touch fallback-ran' },
    })
    const source = project.commit('test: complete fallback')
    // Replace the external Node runtime to exercise failure before the lookup CLI
    // can produce outputs. Spawn it directly so a timeout leaves no orphan.
    project.write('bin/node', `#!/bin/bash\nprintf started > "$LOOKUP_STARTED"\n${timeout ? 'while :; do :; done\n' : 'exit 17\n'}`)
    chmodSync(join(project.cwd, 'bin/node'), 0o755)
    const outputPath = join(project.cwd, 'lookup-output')
    const failed = spawnSync(join(project.cwd, 'bin/node'), [
      join(root, 'actions/cli', action('cli').runs.main),
    ], {
      cwd: project.cwd,
      encoding: 'utf8',
      timeout: 1000,
      killSignal: 'SIGKILL',
      env: {
        ...process.env,
        'PATH': join(project.cwd, 'bin'),
        'GITHUB_OUTPUT': outputPath,
        'INPUT_COMMAND': ciStep.with.command,
        'INPUT_WORKING-DIRECTORY': '.',
        'LOOKUP_STARTED': join(project.cwd, 'lookup-started'),
      },
    })
    assert.equal(existsSync(join(project.cwd, 'lookup-started')), true)
    if (timeout)
      assert.equal((failed.error as NodeJS.ErrnoException | undefined)?.code, 'ETIMEDOUT')
    else assert.equal(failed.status, 17)
    assert.equal(existsSync(outputPath), false, 'An infrastructure failure fabricated CI evidence')
    const selected = select(project.cwd, 'failure', {}, false, source)
    assert.equal(selected.status, 0, selected.stderr)
    assert.equal(selected.output, 'check=true')
    const fallback = check(project)
    assert.equal(fallback.status, 0, fallback.logs)
    assert.equal(existsSync(join(project.cwd, 'fallback-ran')), true)
    const confirmed = confirm(project.cwd, false, fallback.outputs, source)
    assert.equal(confirmed.status, 0, confirmed.stderr)
    assert.equal(confirmed.output, `source-sha=${source}`)
  }
})

test('a reused CI result feeds the candidate SHA to publication of the verified tarball', async (t) => {
  const publisher = workflow('publish').jobs.npm.steps.find(step => step.id === 'publish')
  assert.ok(publisher)
  assert.equal(publisher.uses, '$/actions/publish-npm')
  assert.match(publisher.with['tarball-verify-command'], /npm.tarball-verify-command/)
  const configFile = '.github/package.json'
  const project = fixture(t)
  project.write(configFile, {
    schemaVersion: 1,
    setup: { 'install-command': ':' },
    checks: { full: 'node --check source.js' },
  })
  const source = project.commit('chore(release): final candidate')
  project.git('tag', '-f', 'v0.1.0')
  const context = {
    source,
    inputs: { 'config-file': configFile },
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
  const selector = evaluate(ciStep.env.CONFIG_FILE, context)
  assert.ok(selector)
  const ci = await checkedCI({
    ...env,
    CONFIG_FILE: String(selector),
    EXPECTED_SHA: source,
    GITHUB_SHA: source,
  }, responses({
    [runsPath.replace(sha, source)]: [
      {
        workflow_runs: [run],
      },
    ],
    [jobsPath]: [
      {
        jobs: [job],
      },
    ],
    [runPath]: run,
  }))
  const selected = select(project.cwd, 'success', ci, false, source)
  assert.equal(selected.status, 0, selected.stderr)
  const hit = selected.output === 'hit=true'
  const runID = evaluate(shared.jobs.verify.outputs['run-id'], {
    steps: {
      lookup: {
        outputs: {
          hit: String(hit),
        },
      },
      ci: { outputs: ci },
    },
  })
  assert.equal(evaluate(shared.on.workflow_call.outputs['run-id'].value, {
    jobs: {
      verify: {
        outputs: { 'run-id': runID },
      },
    },
  }), String(run.id))
  const confirmed = confirm(project.cwd, hit, {}, source)
  assert.equal(confirmed.status, 0, confirmed.stderr)
  const expected = confirmed.output.slice('source-sha='.length)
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
  assert.equal(JSON.parse(readFileSync(join(project.cwd, 'publication.json'), 'utf8')).digest, digest)
  assert.equal(published.outputs['tarball-sha256'], digest)
})
