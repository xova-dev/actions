import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { test } from 'node:test'
import { composite } from './composite.mjs'
import { fixture, output, runStep, workflow } from './helpers.mjs'

const e = value => '$' + '{{ ' + value + ' }}'
const eligible = "inputs.release-tag == '' || steps.policy.outputs.eligible == 'true'"

test('publication waits for successful source and documentation while supporting an npm-only flow', () => {
  const release = workflow('release')
  assert.deepEqual(release.jobs.publish.needs, ['source', 'documentation'])
  const expression = release.jobs.publish.if.slice(3, -2).replaceAll('needs.source.outputs.docs-provider', 'inputs.provider')
  // Only this status expression uses the same boolean/comparison operators in JS and Actions.
  const permitted = Function('needs', 'inputs', 'cancelled', 'return (' + expression + ')')
  const check = (source, documentation, provider, cancelled = false) => permitted({ source: { result: source }, documentation: { result: documentation } }, { provider }, () => cancelled)
  assert.equal(check('success', 'skipped', 'none'), true)
  assert.equal(check('success', 'success', 'github-pages'), true)
  for (const args of [['failure', 'skipped', 'none'], ['cancelled', 'success', 'github-pages'], ['success', 'failure', 'github-pages'], ['success', 'skipped', 'github-pages'], ['success', 'success', 'github-pages', true]])
    assert.equal(check(...args), false, args.join('/'))
  assert.equal(release.jobs.documentation.with['source-sha'], e('needs.source.outputs.source-sha'))
  assert.equal(release.jobs.publish.steps.find(step => step.uses?.startsWith('actions/checkout@')).with.ref, e('needs.source.outputs.source-sha'))
  assert.equal(release.jobs.publish.steps.find(step => step.id === 'publish').with['expected-sha'], e('needs.source.outputs.source-sha'))
  assert.ok(release.jobs.announce.needs.includes('publish'))
  assert.match(release.jobs.announce.if, /needs.publish.result == 'success'/)
  assert.equal(release.jobs.announce.steps.find(step => step.uses === '$/actions/github-release').with['expected-sha'], e('needs.publish.outputs.source-sha'))
  assert.equal(release.jobs.source.outputs['source-sha'], e('steps.config.outputs.source-sha'))
  assert.equal(release.jobs.source.steps.find(step => step.uses === '$/actions/github-release').with['expected-sha'], e('steps.config.outputs.source-sha'))
  assert.equal(release.jobs.announce.outputs.prerelease, e('steps.announce.outputs.prerelease'))
  assert.equal(release.jobs.announce.steps.find(step => step.id === 'announce').with.mode, 'announce')
  assert.equal(release.on.workflow_call.outputs['docs-artifact-id'].value, e('jobs.documentation.outputs.artifact-id'))
  const expressionForDocs = release.on.workflow_call.outputs['docs-source-sha'].value.slice(3, -2).replaceAll('.source-sha', "['source-sha']")
  const docsSource = Function('jobs', 'return (' + expressionForDocs + ')')
  for (const [prerelease, docs, published, expected] of [
    ['false', 'same', 'same', 'same'], ['true', 'same', 'same', ''], ['', 'same', 'same', ''],
    ['false', '', 'same', ''], ['false', 'same', '', ''], ['false', 'different', 'same', ''],
  ]) {
    const jobs = { announce: { outputs: { prerelease } }, documentation: { outputs: { 'source-sha': docs } },
      publish: { outputs: { 'source-sha': published } } }
    assert.equal(docsSource(jobs), expected)
  }
})

test('deployment requires a tracked valid provider and a tag for stable policy before selecting a platform', t => {
  const run = workflow('docs-deploy').jobs.validate.steps.find(step => step.name === 'Require a release for stable deployment policy').run
  for (const [provider, policy, tag, accepted] of [
    ['github-pages', 'always', '', true], ['cloudflare-workers', 'latest-stable', 'v0.1.0', true],
    ['github-pages', 'latest-stable', '', false], ['none', 'always', '', false],
    ['typo', 'always', '', false], ['github-pages', 'typo', 'v0.1.0', false],
  ]) {
    const project = fixture(t)
    project.write('.github/xova.json', { schemaVersion: 1, docs: { provider, 'deployment-policy': policy, 'site-directory': 'site' } })
    const sha = project.commit('chore: deployment selection')
    const selected = composite('project-config', project.cwd, { task: 'deploy', 'expected-sha': sha })
    const result = selected.status === 0 ? runStep(run, project.cwd, { POLICY: policy, RELEASE_TAG: tag }) : selected
    assert.equal(result.status === 0, accepted, result.logs || output(result))
  }
})

test('each provider runs only its eligible adapter inside the environment and concurrency gate', () => {
  const deployment = workflow('docs-deploy')
  assert.deepEqual(deployment.jobs.cloudflare.permissions, { contents: 'read' })
  assert.equal(deployment.jobs.cloudflare.steps.some(step => step.uses === '$/actions/setup'), false)
  for (const [provider, jobId, name] of [
    ['github-pages', 'pages', 'docs-pages'],
    ['cloudflare-workers', 'cloudflare', 'docs-cloudflare'],
    ['cloudflare-pages', 'cloudflare', 'docs-cloudflare-pages'],
  ]) {
    const job = deployment.jobs[jobId]
    const selected = Function('provider', 'return ' + job.if.replaceAll('needs.validate.outputs.provider', 'provider'))
    assert.equal(selected(provider), true)
    assert.equal(selected(jobId === 'pages' ? 'cloudflare-pages' : 'github-pages'), false)
    assert.ok(job.environment)
    assert.equal(job.concurrency['cancel-in-progress'], false)
    assert.match(job.concurrency.group, /docs.concurrency-group/)
    const policy = job.steps.findIndex(step => step.id === 'policy')
    const adapter = job.steps.findIndex(step => step.uses === '$/actions/' + name)
    assert.ok(policy >= 0 && adapter > policy)
    assert.equal(job.steps[policy].if, "inputs.release-tag != ''")
    assert.equal(job.steps[policy].with['latest-only'], e("fromJSON(needs.validate.outputs.config).docs.deployment-policy == 'latest-stable'"))
    const condition = id => `needs.validate.outputs.provider == '${id}' && (${eligible})`
    assert.equal(job.steps[adapter].if, jobId === 'pages' ? eligible : condition(provider))
    if (jobId === 'cloudflare')
      assert.equal(job.steps.find(step => step.uses?.startsWith('actions/checkout@')).if, condition('cloudflare-workers'))
  }
})

test('standalone documentation builds one artifact and deploys its verified bytes without an npm package', t => {
  const project = fixture(t)
  project.git('rm', 'package.json')
  const sha = project.commit('docs: documentation-only source')
  project.write('site/index.html', '<h1>Documentation</h1>')
  let artifact
  const built = composite('docs-build', project.cwd, { 'expected-sha': sha, 'check-command': 'test -f site/index.html', 'build-command': 'true', 'site-directory': 'site' }, {}, (_, inputs) => { artifact = inputs.path; return {} })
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
    const result = composite('docs-pages', project.cwd, selection, { FIXTURE_CHECK_RUN_ID: id }, hosted)
    assert.equal(result.status, 0, result.logs)
  }
  assert.deepEqual(deployed, [...uploads])
  writeFileSync(artifact + '/site/index.html', 'tampered')
  assert.notEqual(composite('docs-pages', project.cwd, selection, {}, hosted).status, 0)
})
