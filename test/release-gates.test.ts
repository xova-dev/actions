import type { Fields, Fixture, Job } from './support/helpers.ts'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { parse } from 'yaml'
import { checkedCI } from '../src/checked-ci.ts'
import { env, jobsPath, passedJob, passedRun, responses, runPath, runsPath, sha } from './fixtures/ci-evidence.ts'
import { evaluateExpression, resolveFields } from './support/expressions.ts'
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

function verifyPrepared(project: Fixture, ctx: string, environment: NodeJS.ProcessEnv, lookupOnly = false) {
  const run = runJob(shared.jobs.verify, project, {
    inputs: {
      ...defaultInputs,
      ctx,
      'lookup-only': lookupOnly,
      'wait-seconds': 0,
    },
    github: { sha: environment.GITHUB_SHA, token: '' },
  }, environment, () => ({}))
  assert.equal(run.status, 0, run.logs)
  const needs = {
    verify: { result: 'success', outputs: run.outputs },
    fallback: {
      result: 'skipped',
      outputs: { 'source-sha': '', 'check-mode': '' },
    },
  }
  if (evaluate(shared.jobs.fallback.if, { needs })) {
    const inputs = resolveFields(shared.jobs.fallback.with, {
      needs,
      inputs: { ctx },
    })
    const checked = plannedCheck(project, inputs, environment, () => ({}))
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

test('standard publication requires verification while custom matrices keep their own fallback', () => {
  const { verify, publish } = workflow('tag').jobs
  assert.equal(verify.uses, './.github/workflows/verify.yml')
  assert.deepEqual(verify.permissions, { contents: 'read', actions: 'read' })
  assert.equal(verify.with['lookup-only'], undefined)
  assert.equal(publish.with.ctx, '${{ needs.plan.outputs.ctx }}')
  for (const result of [
    'success',
    'failure',
    'cancelled',
    'skipped',
  ]) {
    assert.equal(jobAllowed(publish, {
      verify: jobResult(result, sha),
      plan: {
        result: 'success',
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
    const prepared = composite('prepare', project.cwd, {
      'task': planTag ? 'tag' : 'code',
      'expected-sha': source,
    }, environment)
    assert.equal(prepared.status, 0, prepared.logs)
    return verifyPrepared(project, prepared.outputs.ctx, environment, lookupOnly)
  }
  const lookup = verify(false, true)
  assert.equal(lookup.status, 0, lookup.logs)
  assert.equal(lookup.outputs['source-sha'], '')
  assert.equal(lookup.outputs['run-id'], '')
  const summary = () => readFileSync(join(project.cwd, 'step-summary'), 'utf8')
  assert.match(summary(), /Lookup only: no reusable CI evidence found/)
  assert.doesNotMatch(summary(), /Fallback full checks passed/)
  assert.equal(existsSync(join(project.cwd, 'verified')), false)
  for (const planned of [false, true]) {
    const run = verify(planned, false)
    assert.equal(run.status, 0, run.logs)
    assert.equal(run.outputs['source-sha'], source)
    assert.equal(run.outputs['run-id'], '')
    assert.ok(summary().includes(`Fallback full checks passed.\n\nSource SHA: ${source}`))
    assert.equal(existsSync(join(project.cwd, 'verified')), true)
    assert.equal(run.steps.filter(step => ['project', 'prepare'].includes(step.name)).length, 0)
  }
  project.write('fail-platform', '')
  writeFileSync(join(project.cwd, 'step-summary'), '')
  const failed = verify(true, false)
  assert.notEqual(failed.status, 0)
  assert.ok(!failed.outputs['source-sha'])
  assert.doesNotMatch(summary(), /Fallback full checks passed/)
})

test('a verification miss runs complete checks from a docs-only CI plan', (t) => {
  for (const baseCommand of [true, false]) {
    const project = fixture(t)
    project.write('.github/xova.json', {
      schemaVersion: 1,
      setup: { 'install-command': ':' },
      docs: {
        paths: ['README.md'],
      },
      checks: {
        full: baseCommand ? 'echo base >> checked' : undefined,
        docs: 'exit 1',
        matrix: {
          command: 'echo "$XOVA_MATRIX_PROFILE" >> checked',
          include: [
            { 'os': 'ubuntu-latest', 'node-version': '24.x', 'profile': 'platform' },
          ],
        },
      },
    })
    const base = project.commit('test: configure docs and full checks')
    project.write('README.md', 'Updated documentation')
    const source = project.commit('docs: update readme')
    project.write('bin/gh', '#!/bin/sh\nexit 1\n')
    chmodSync(join(project.cwd, 'bin/gh'), 0o755)
    const environment = {
      GITHUB_SHA: source,
      GITHUB_REF: 'refs/heads/main',
      GITHUB_EVENT_NAME: 'push',
      PATH: `${join(project.cwd, 'bin')}:${process.env.PATH}`,
    }
    const prepared = composite('prepare', project.cwd, {
      'task': 'ci',
      'expected-sha': source,
      'detect-changes': true,
      'base-sha': base,
    }, environment)
    assert.equal(prepared.status, 0, prepared.logs)
    assert.equal(JSON.parse(prepared.outputs.ctx).plan.check.mode, 'docs')
    const result = verifyPrepared(project, prepared.outputs.ctx, environment)
    assert.equal(result.status, 0, result.logs)
    assert.equal(result.outputs['source-sha'], source)
    assert.equal(result.outputs['run-id'], '')
    assert.equal(readFileSync(join(project.cwd, 'checked'), 'utf8'), baseCommand ? 'base\nplatform\n' : 'platform\n')
  }
})

test('lookup-only queries reusable evidence when checks belong to the caller', (t) => {
  const project = fixture(t)
  project.write('.github/xova.json', { 'schemaVersion': 1, 'github-release': {} })
  const source = project.commit('test: configure a caller-managed release')
  const environment = {
    GITHUB_SHA: source,
    GITHUB_REF: 'refs/tags/v1',
    GITHUB_EVENT_NAME: 'push',
    GITHUB_SERVER_URL: 'https://github.example.invalid',
    PATH: `${join(project.cwd, 'bin')}:${process.env.PATH}`,
  }
  const prepared = composite('prepare', project.cwd, { 'task': 'tag', 'expected-sha': source }, environment)
  assert.equal(prepared.status, 0, prepared.logs)
  assert.equal(JSON.parse(prepared.outputs.ctx).plan.check, null)
  const run = {
    ...passedRun(),
    head_sha: source,
  }
  const job = passedJob()
  job.head_sha = source
  job.steps[0].name = `Full code checks (.github/xova.json) at ${source}`
  project.write('runs.json', [
    {
      workflow_runs: [run],
    },
  ])
  project.write('run.json', run)
  project.write('jobs.json', [
    {
      jobs: [job],
    },
  ])
  project.write('bin/gh', `#!/bin/sh
echo "$2" >> calls
case "$2" in
  */workflows/ci.yml/runs\\?*) cat runs.json ;;
  */runs/42) cat run.json ;;
  */runs/42/attempts/1/jobs\\?*) cat jobs.json ;;
  *) exit 1 ;;
esac
`)
  chmodSync(join(project.cwd, 'bin/gh'), 0o755)
  const verify = (only: boolean) => verifyPrepared(project, prepared.outputs.ctx, environment, only)
  const skipped = verify(false)
  assert.equal(skipped.outputs['source-sha'], '')
  assert.equal(existsSync(join(project.cwd, 'calls')), false)
  const hit = verify(true)
  assert.equal(hit.outputs['source-sha'], source)
  assert.equal(hit.outputs['run-id'], '42')
  assert.ok(readFileSync(join(project.cwd, 'step-summary'), 'utf8').includes(`Reused [CI run 42](https://github.example.invalid/fixture/project/actions/runs/42).\n\nSource SHA: ${source}`))
  project.write('runs.json', [
    { workflow_runs: [] },
  ])
  const miss = verify(true)
  assert.equal(miss.status, 0, miss.logs)
  assert.equal(miss.outputs['source-sha'], '')
  assert.equal(miss.outputs['run-id'], '')
  assert.equal(miss.outputs.fallback, '')
})

test('the shared verifier reuses an exact SHA or requires a successful full fallback', (t) => {
  const project = fixture(t)
  assert.equal(ciStep.with.command, 'checked-ci')
  assert.equal(ciStep['continue-on-error'], true)
  assert.equal(shared.jobs.fallback.if, 'needs.verify.outputs.fallback == \'true\'')
  assert.equal(workflow('tag').jobs.verify.with.ctx, '${{ needs.plan.outputs.ctx }}')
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
    inputs: {
      ctx: JSON.stringify({
        source: { file: configFile },
      }),
    },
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
