import type { HostedAction, Job } from './support/helpers.ts'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { test } from 'node:test'
import { evaluateExpression } from './support/expressions.ts'
import { fixture, output, runStep, workflow } from './support/helpers.ts'
import { composite } from './support/run-composite.ts'

const e = (value: string) => `$` + `{{ ${value} }}`
const eligible = 'steps.policy.outputs.eligible == \'true\''

test('npm and GitHub Release use the verified source SHA', () => {
  const release = workflow('publish')
  assert.equal(release.jobs.npm.needs, 'source')
  assert.equal(release.jobs.npm.steps.find(step => step.uses?.startsWith('actions/checkout@'))!.with.ref, e('needs.source.outputs.source-sha'))
  assert.equal(release.jobs.npm.steps.find(step => step.id === 'publish')!.with['expected-sha'], e('needs.source.outputs.source-sha'))
  assert.ok(release.jobs['github-release'].needs.includes('npm'))
  assert.equal(release.jobs['github-release'].steps.find(step => step.uses === '$/actions/publish-github-release')!.with['expected-sha'], e('needs.source.outputs.source-sha'))
  assert.equal(release.jobs.source.outputs['source-sha'], e('steps.config.outputs.source-sha'))
  assert.equal(release.jobs.source.steps.find(step => step.with?.command === 'check-release-notes')!.env.EXPECTED_SHA, e('steps.config.outputs.source-sha'))
})

test('standalone GitHub Release skips npm and respects required checks and cancellation', () => {
  const { jobs } = workflow('publish')
  function permits(job: Job, npm: object | null, status: string, source = 'success', cancelled = false) {
    return evaluateExpression(job.if, {
      needs: {
        source: {
          result: source,
          outputs: {
            config: JSON.stringify({ npm }),
          },
        },
        npm: { result: status },
      },
      cancelled: () => cancelled,
    })
  }
  const publish = jobs['github-release']
  assert.equal(jobs.npm.if, 'fromJSON(needs.source.outputs.config).npm != null')
  assert.equal(permits(publish, null, 'skipped'), true)
  assert.equal(permits(publish, null, 'skipped', 'failure'), false)
  assert.equal(permits(publish, null, 'skipped', 'success', true), false)
  for (const result of ['skipped', 'failure', 'cancelled']) assert.equal(permits(publish, {}, result), false)
  assert.equal(permits(publish, {}, 'success'), true)
})

test('release asset selection explains mismatched configuration before publication', (t) => {
  const project = fixture(t)
  const step = workflow('publish').jobs.source.steps.find(step => step.env?.ASSETS && step.env?.ARTIFACT_ID)
  assert.ok(step)
  for (const [assets, id, error] of [
    [null, '', null],
    [[], '', null],
    [
      ['app.apk'],
      '123',
      null,
    ],
    [
      ['app.apk'],
      '',
      /requires a positive numeric release-artifact-id/,
    ],
    [
      ['app.apk'],
      '1,2',
      /requires a positive numeric release-artifact-id/,
    ],
    [[], '123', /List the files to publish in github-release\.assets/],
    [null, '123', /List the files to publish in github-release\.assets/],
  ] satisfies [string[] | null, string, RegExp | null][]) {
    const result = runStep(step.run, project.cwd, {
      ASSETS: JSON.stringify(assets),
      ARTIFACT_ID: id,
    })
    if (error) {
      assert.notEqual(result.status, 0)
      assert.match(output(result), error)
    }
    else {
      assert.equal(result.status, 0, output(result))
    }
  }
})

test('deployment requires a tracked valid provider and a tag for stable policy before selecting a platform', (t) => {
  const run = workflow('deploy').jobs.validate.steps.find(step => step.name === 'Validate deployment target')!.run
  const branch = runStep(run, fixture(t).cwd, {
    TARGET: 'production',
    BRANCH: 'main',
    POLICY: 'latest-stable',
    GITHUB_EVENT_NAME: 'workflow_dispatch',
  })
  assert.equal(branch.status, 0, output(branch))
  for (const [provider, policy, tag, accepted] of [
    ['github-pages', 'always', '', true],
    [
      'cloudflare-workers',
      'latest-stable',
      'v0.1.0',
      true,
    ],
    [
      'github-pages',
      'latest-stable',
      '',
      false,
    ],
    ['none', 'always', '', false],
    ['typo', 'always', '', false],
    [
      'github-pages',
      'typo',
      'v0.1.0',
      false,
    ],
  ] satisfies [string, string, string, boolean][]) {
    const project = fixture(t)
    project.write('.github/xova.json', {
      schemaVersion: 1,
      artifact: { provider, 'deployment-policy': policy, 'output-directory': 'site' },
    })
    const sha = project.commit('chore: deployment selection')
    const selected = composite('prepare', project.cwd, { 'task': 'deploy', 'expected-sha': sha })
    const result = selected.status === 0
      ? runStep(run, project.cwd, { TARGET: 'production', POLICY: policy, RELEASE_TAG: tag })
      : selected
    assert.equal(result.status === 0, accepted, 'logs' in result
      ? result.logs
      : output(result))
  }
})

test('each provider runs only its eligible adapter inside the environment and concurrency gate', () => {
  const deployment = workflow('deploy')
  assert.deepEqual(deployment.jobs.cloudflare.permissions, { contents: 'read' })
  assert.equal(deployment.jobs.cloudflare.steps.some(step => step.uses === '$/actions/setup'), false)
  for (const [provider, jobId, name] of [
    ['github-pages', 'pages', 'deploy-github-pages'],
    ['cloudflare-workers', 'cloudflare', 'deploy-cloudflare-worker'],
    ['cloudflare-pages', 'cloudflare', 'deploy-cloudflare-pages'],
  ]) {
    const job = deployment.jobs[jobId]
    const selected = (provider: string, target: string) => evaluateExpression(job.if, {
      needs: {
        validate: {
          outputs: { provider },
        },
      },
      inputs: { target },
    })
    assert.equal(selected(provider, 'production'), true)
    assert.equal(selected(jobId === 'pages'
      ? 'cloudflare-pages'
      : 'github-pages', 'production'), false)
    assert.equal(selected(provider, 'preview'), false)
    assert.ok(job.environment)
    assert.equal(job.concurrency.queue, 'max')
    assert.match(job.concurrency.group, /artifact.concurrency-group/)
    const policy = job.steps.findIndex(step => step.id === 'policy')
    const adapter = job.steps.findIndex(step => step.uses === `$/actions/${name}`)
    assert.equal(job.steps[adapter].name, `Deploy ${e('fromJSON(inputs.ctx).source.file')} to ${provider} at ${e('fromJSON(inputs.ctx).source.sha')}`)
    assert.ok(policy >= 0 && adapter > policy)
    assert.equal(job.steps[policy].with.command, 'check-deployment-eligibility')
    assert.equal(job.steps[policy].if, undefined)
    assert.deepEqual(job.steps[policy].env, {
      GH_TOKEN: e('github.token'),
      DEPLOYMENT_POLICY: e('fromJSON(needs.validate.outputs.config).artifact.deployment-policy'),
      BRANCH: e('needs.validate.outputs.branch'),
      RELEASE_TAG: e('inputs.release-tag'),
      EXPECTED_SHA: e('fromJSON(inputs.ctx).source.sha'),
    })
    const condition = (id: string) => `needs.validate.outputs.provider == '${id}' && ${eligible}`
    assert.equal(job.steps[adapter].if, jobId === 'pages'
      ? eligible
      : condition(provider))
    for (const allowed of [true, false]) {
      const runAdapter = evaluateExpression(job.steps[adapter].if, {
        needs: {
          validate: {
            outputs: { provider, branch: 'main' },
          },
        },
        inputs: { 'release-tag': '' },
        steps: {
          policy: {
            outputs: {
              eligible: String(allowed),
            },
          },
        },
      })
      assert.equal(runAdapter, allowed)
    }
    if (jobId === 'cloudflare')
      assert.equal(job.steps.find(step => step.uses?.startsWith('actions/checkout@'))!.if, `fromJSON(needs.validate.outputs.config).artifact.kind == 'static' && ${condition('cloudflare-workers')}`)
  }
})

test('standalone documentation builds one artifact and deploys its verified bytes without an npm package', (t) => {
  const project = fixture(t)
  project.git('rm', 'package.json')
  const sha = project.commit('docs: documentation-only source')
  project.write('site/index.html', '<h1>Documentation</h1>')
  let artifact: string | undefined
  const built = composite('artifact-pack', project.cwd, { 'expected-sha': sha, 'output-directory': 'site' }, {}, (_, inputs) => {
    artifact = inputs.path
    return {}
  })
  assert.equal(built.status, 0, built.logs)
  const selection = { 'expected-sha': sha, 'artifact-id': built.outputs['artifact-id'] }
  const uploads = new Set()
  const deployed: string[] = []
  const hosted: HostedAction = (uses, inputs) => {
    if (uses.startsWith('actions/download-artifact@')) {
      assert.equal(inputs['artifact-ids'], selection['artifact-id'])
      assert.equal(inputs.name, '')
      return { 'download-path': artifact }
    }
    if (uses.startsWith('actions/upload-pages-artifact@')) {
      assert.ok(!uploads.has(inputs.name))
      uploads.add(inputs.name)
    }
    if (uses.startsWith('actions/deploy-pages@'))
      deployed.push(inputs.artifact_name)
    if (uses.startsWith('actions/upload-pages-artifact@'))
      assert.equal(readFileSync(`${inputs.path}/index.html`, 'utf8'), '<h1>Documentation</h1>')
    return { page_url: 'https://example.invalid/docs' }
  }
  for (const id of [101, 102]) {
    const result = composite('deploy-github-pages', project.cwd, selection, {
      FIXTURE_CHECK_RUN_ID: String(id),
    }, hosted)
    assert.equal(result.status, 0, result.logs)
  }
  assert.deepEqual(deployed, [...uploads])
  assert.ok(artifact)
  writeFileSync(`${artifact}/payload/index.html`, 'tampered')
  assert.notEqual(composite('deploy-github-pages', project.cwd, selection, {}, hosted).status, 0)
})
