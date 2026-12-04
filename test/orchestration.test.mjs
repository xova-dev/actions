import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { test } from 'node:test'
import { composite } from './composite.mjs'
import { fixture, output, runStep, workflow } from './helpers.mjs'

const e = value => '$' + '{{ ' + value + ' }}'
const eligible = "inputs.release-tag == '' || steps.policy.outputs.eligible == 'true'"

test('publication waits for successful source and documentation while supporting an npm-only flow', () => {
  const release = workflow('publish')
  assert.equal(release.on.workflow_call.inputs['build-deploy-artifact'].default, false)
  assert.equal(release.jobs['build-artifact'].if, 'inputs.build-deploy-artifact')
  assert.deepEqual(new Set(release.jobs.npm.needs), new Set(['source', 'build-artifact']))
  const expression = release.jobs.npm.if.slice(3, -2).replaceAll('inputs.build-deploy-artifact', 'inputs.required').replaceAll('needs.build-artifact', "needs['build-artifact']")
  // Only this status expression uses the same boolean/comparison operators in JS and Actions.
  const permitted = Function('needs', 'inputs', 'cancelled', 'fromJSON', 'return (' + expression + ')')
  const check = (source, documentation, required, cancelled = false) => permitted({ source: { result: source, outputs: { config: JSON.stringify({ npm: {} }) } }, 'build-artifact': { result: documentation } }, { required }, () => cancelled, JSON.parse)
  assert.equal(check('success', 'skipped', false), true)
  assert.equal(check('success', 'success', true), true)
  for (const args of [['failure', 'skipped', false], ['cancelled', 'success', true], ['success', 'failure', true], ['success', 'skipped', true], ['success', 'success', true, true]])
    assert.equal(check(...args), false, args.join('/'))
  assert.equal(release.jobs['build-artifact'].with['source-sha'], e('needs.source.outputs.source-sha'))
  assert.equal(release.jobs.npm.steps.find(step => step.uses?.startsWith('actions/checkout@')).with.ref, e('needs.source.outputs.source-sha'))
  assert.equal(release.jobs.npm.steps.find(step => step.id === 'publish').with['expected-sha'], e('needs.source.outputs.source-sha'))
  assert.ok(release.jobs['github-release'].needs.includes('npm'))
  assert.equal(release.jobs['github-release'].steps.find(step => step.uses === '$/actions/publish-github-release').with['expected-sha'], e('needs.source.outputs.source-sha'))
  assert.equal(release.jobs.source.outputs['source-sha'], e('steps.config.outputs.source-sha'))
  assert.equal(release.jobs.source.steps.find(step => step.uses === '$/actions/check-release-notes').with['expected-sha'], e('steps.config.outputs.source-sha'))
  assert.equal(release.jobs['github-release'].outputs.prerelease, e('steps.release.outputs.prerelease'))
  assert.equal(release.jobs['github-release'].steps.find(step => step.id === 'release').with['artifact-id'], e('inputs.release-artifact-id'))
})

test('standalone GitHub Release skips npm and respects required checks and cancellation', () => {
  const { jobs } = workflow('publish')
  function permits(job, npm, status, build = 'skipped', required = false, cancelled = false) {
    const expression = job.if.trim().slice(3, -2).replaceAll('inputs.build-deploy-artifact', 'inputs.required')
      .replaceAll('needs.build-artifact', "needs['build-artifact']")
    const evaluate = Function('needs', 'inputs', 'fromJSON', 'cancelled', 'return (' + expression + ')')
    return evaluate({ source: { result: 'success', outputs: { config: JSON.stringify({ npm }) } },
      npm: { result: status }, 'build-artifact': { result: build } }, { required }, JSON.parse, () => cancelled)
  }
  const publish = jobs['github-release']
  assert.equal(permits(jobs.npm, null, 'skipped'), false)
  assert.equal(permits(publish, null, 'skipped'), true)
  assert.equal(permits(publish, null, 'skipped', 'success', true), true)
  assert.equal(permits(publish, null, 'skipped', 'failure', true), false)
  assert.equal(permits(publish, null, 'skipped', 'skipped', false, true), false)
  for (const result of ['skipped', 'failure', 'cancelled']) assert.equal(permits(publish, {}, result), false)
  assert.equal(permits(publish, {}, 'success'), true)
})

test('release asset selection explains mismatched configuration before publication', t => {
  const project = fixture(t)
  const step = workflow('publish').jobs.source.steps.find(step => step.env?.ASSETS && step.env?.ARTIFACT_ID)
  for (const [assets, id, error] of [
    [null, '', null], [[], '', null], [['app.apk'], '123', null],
    [['app.apk'], '', /requires a positive numeric release-artifact-id/],
    [['app.apk'], '1,2', /requires a positive numeric release-artifact-id/],
    [[], '123', /List the files to publish in github-release\.assets/],
    [null, '123', /List the files to publish in github-release\.assets/],
  ]) {
    const result = runStep(step.run, project.cwd, { ASSETS: JSON.stringify(assets), ARTIFACT_ID: id })
    if (error) {
      assert.notEqual(result.status, 0)
      assert.match(output(result), error)
    } else {
      assert.equal(result.status, 0, output(result))
    }
  }
})

test('release exposes the verified artifact ID and permits deployment only after a stable announcement', t => {
  const project = fixture(t)
  const release = workflow('publish')
  const publish = release.jobs.npm
  const verify = publish.steps.find(step => step.env?.ARTIFACT_ID)
  assert.ok(publish.steps.indexOf(verify) < publish.steps.findIndex(step => step.id === 'publish'))
  const sha = project.git('rev-parse', 'HEAD')
  const env = { SOURCE_SHA: sha, ARTIFACT_SHA: sha, ARTIFACT_ID: '101' }
  for (const changes of [{ ARTIFACT_ID: '' }, { ARTIFACT_ID: '1,2' }, { ARTIFACT_SHA: 'a'.repeat(40) }])
    assert.notEqual(runStep(verify.run, project.cwd, { ...env, ...changes }).status, 0)
  assert.equal(runStep(verify.run, project.cwd, env).status, 0)
  assert.equal(verify.env.ARTIFACT_ID, e('needs.build-artifact.outputs.artifact-id'))
  const outputs = release.on.workflow_call.outputs
  assert.equal(outputs['deploy-artifact-id'].value, e('jobs.build-artifact.outputs.artifact-id'))
  const expr = outputs.deployable.value.slice(3, -2).replace('.github-release', "['github-release']").replace('.build-artifact', "['build-artifact']").replace('.artifact-id', "['artifact-id']")
  const deployable = Function('jobs', 'fromJSON', 'return (' + expr + ')')
  for (const [provider, prerelease, id, expected] of [
    ['cloudflare-workers', 'false', '101', 'true'], ['none', 'false', '101', 'false'],
    ['cloudflare-workers', 'true', '101', 'false'], ['cloudflare-workers', 'false', '', 'false'],
    ['cloudflare-workers', '', '101', 'false'],
  ]) {
    const jobs = {
      source: { outputs: { config: JSON.stringify({ artifact: { provider } }) } },
      'github-release': { outputs: { prerelease } },
      'build-artifact': { outputs: { 'artifact-id': id } },
    }
    assert.equal(deployable(jobs, JSON.parse), expected)
  }
})

test('deployment requires a tracked valid provider and a tag for stable policy before selecting a platform', t => {
  const run = workflow('deploy').jobs.validate.steps.find(step => step.name === 'Validate deployment target').run
  for (const [provider, policy, tag, accepted] of [
    ['github-pages', 'always', '', true], ['cloudflare-workers', 'latest-stable', 'v0.1.0', true],
    ['github-pages', 'latest-stable', '', false], ['none', 'always', '', false],
    ['typo', 'always', '', false], ['github-pages', 'typo', 'v0.1.0', false],
  ]) {
    const project = fixture(t)
    project.write('.github/xova.json', { schemaVersion: 1, artifact: { provider, 'deployment-policy': policy, 'output-directory': 'site' } })
    const sha = project.commit('chore: deployment selection')
    const selected = composite('project-config', project.cwd, { task: 'deploy', 'expected-sha': sha })
    const result = selected.status === 0 ? runStep(run, project.cwd, { TARGET: 'production', POLICY: policy, RELEASE_TAG: tag }) : selected
    assert.equal(result.status === 0, accepted, result.logs || output(result))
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
    const selected = Function('provider', 'target', 'return ' + job.if.replaceAll('needs.validate.outputs.provider', 'provider').replaceAll('inputs.target', 'target'))
    assert.equal(selected(provider, 'production'), true)
    assert.equal(selected(jobId === 'pages' ? 'cloudflare-pages' : 'github-pages', 'production'), false)
    assert.equal(selected(provider, 'preview'), false)
    assert.ok(job.environment)
    assert.equal(job.concurrency['cancel-in-progress'], false)
    assert.match(job.concurrency.group, /artifact.concurrency-group/)
    const policy = job.steps.findIndex(step => step.id === 'policy')
    const adapter = job.steps.findIndex(step => step.uses === '$/actions/' + name)
    assert.ok(policy >= 0 && adapter > policy)
    assert.equal(job.steps[policy].if, "inputs.release-tag != ''")
    assert.equal(job.steps[policy].with['latest-only'], e("fromJSON(needs.validate.outputs.config).artifact.deployment-policy == 'latest-stable'"))
    const condition = id => `needs.validate.outputs.provider == '${id}' && (${eligible})`
    assert.equal(job.steps[adapter].if, jobId === 'pages' ? eligible : condition(provider))
    if (jobId === 'cloudflare')
      assert.equal(job.steps.find(step => step.uses?.startsWith('actions/checkout@')).if, "fromJSON(needs.validate.outputs.config).artifact.kind == 'static' && " + condition('cloudflare-workers'))
  }
})

test('standalone documentation builds one artifact and deploys its verified bytes without an npm package', t => {
  const project = fixture(t)
  project.git('rm', 'package.json')
  const sha = project.commit('docs: documentation-only source')
  project.write('site/index.html', '<h1>Documentation</h1>')
  let artifact
  const built = composite('artifact-pack', project.cwd, { 'expected-sha': sha, 'output-directory': 'site' }, {}, (_, inputs) => { artifact = inputs.path; return {} })
  assert.equal(built.status, 0, built.logs)
  const selection = { 'expected-sha': sha, 'artifact-id': built.outputs['artifact-id'] }
  const uploads = new Set()
  const deployed = []
  const hosted = (uses, inputs) => {
    if (uses.startsWith('actions/download-artifact@')) {
      assert.equal(inputs['artifact-ids'], selection['artifact-id'])
      assert.equal(inputs.name, '')
      return { 'download-path': artifact }
    }
    if (uses.startsWith('actions/upload-pages-artifact@')) {
      assert.ok(!uploads.has(inputs.name))
      uploads.add(inputs.name)
    }
    if (uses.startsWith('actions/deploy-pages@')) deployed.push(inputs.artifact_name)
    if (uses.startsWith('actions/upload-pages-artifact@')) assert.equal(readFileSync(inputs.path + '/index.html', 'utf8'), '<h1>Documentation</h1>')
    return { page_url: 'https://example.invalid/docs' }
  }
  for (const id of [101, 102]) {
    const result = composite('deploy-github-pages', project.cwd, selection, { FIXTURE_CHECK_RUN_ID: id }, hosted)
    assert.equal(result.status, 0, result.logs)
  }
  assert.deepEqual(deployed, [...uploads])
  writeFileSync(artifact + '/payload/index.html', 'tampered')
  assert.notEqual(composite('deploy-github-pages', project.cwd, selection, {}, hosted).status, 0)
})
