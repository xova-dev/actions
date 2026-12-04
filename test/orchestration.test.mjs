import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { test } from 'node:test'
import { composite } from './composite.mjs'
import { fixture, output, runStep, workflow } from './helpers.mjs'

const e = value => '$' + '{{ ' + value + ' }}'
const eligible = "needs.validate.outputs.release-tag == '' || steps.policy.outputs.eligible == 'true'"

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
})

test('a release passes a checked docs target, an explicit skip, or no deployable result', t => {
  const project = fixture(t)
  const source = project.git('rev-parse', 'HEAD')
  const release = workflow('release')
  const publish = release.jobs.publish
  const select = publish.steps.find(step => step.id === 'docs')
  assert.ok(publish.steps.indexOf(select) < publish.steps.findIndex(step => step.id === 'publish'))
  const env = { SOURCE_SHA: source, DOCS_SHA: source, ARTIFACT_ID: '101', CONFIG_FILE: '.github/site with spaces.json', RELEASE_TAG: 'widget@1.0.0' }
  for (const invalid of [{ ARTIFACT_ID: '' }, { DOCS_SHA: 'a'.repeat(40) }])
    assert.notEqual(runStep(select.run, project.cwd, { ...env, ...invalid }).status, 0)
  const result = runStep(select.run, project.cwd, env)
  assert.equal(result.status, 0, output(result))
  const target = readFileSync(project.cwd + '/step-output', 'utf8').trim().slice('target='.length)
  const expression = release.on.workflow_call.outputs['release-docs'].value.slice(3, -2).replace(/\.(docs-provider|docs-target)/g, "['$1']")
  const handoff = Function('jobs', 'return (' + expression + ')')
  for (const [prerelease, provider, expected] of [
    ['false', 'github-pages', target], ['true', 'github-pages', 'skip'], ['false', 'none', 'skip'], ['', 'github-pages', ''],
  ]) {
    assert.equal(handoff({ announce: { outputs: { prerelease } }, source: { outputs: { 'docs-provider': provider } },
      publish: { outputs: { 'docs-target': target } } }), expected)
  }

  const deployment = workflow('docs-deploy')
  const validate = deployment.jobs.validate
  const defaults = Object.fromEntries(Object.entries(deployment.on.workflow_call.inputs).map(([key, input]) => [key, input.default ?? '']))
  const shouldValidate = Function('inputs', 'return (' + validate.if.replace(/inputs\.([\w-]+)/g, 'inputs["$1"]') + ')')
  const resolve = overrides => {
    const inputs = { ...defaults, ...overrides }
    if (!shouldValidate(inputs)) return 'skip'
    writeFileSync(project.cwd + '/step-output', '')
    const result = runStep(validate.steps[0].run, project.cwd, { DEPLOY_INPUTS: JSON.stringify(inputs) })
    if (result.status !== 0) return 'error'
    return JSON.parse(readFileSync(project.cwd + '/step-output', 'utf8').trim().slice('target='.length))
  }
  assert.deepEqual(resolve({ 'release-docs': target }), { sha: source, id: '101', tag: env.RELEASE_TAG, config: env.CONFIG_FILE })
  assert.equal(resolve({ 'release-docs': 'skip' }), 'skip')
  for (const invalid of ['', 'broken', '{}', JSON.stringify({ ...JSON.parse(target), tag: '' })])
    assert.equal(resolve({ 'release-docs': invalid }), 'error')
  for (const mixed of [target, 'skip']) assert.equal(resolve({ 'release-docs': mixed, 'expected-sha': source }), 'error')
  for (const selector of [{ 'artifact-id': '105' }, { 'artifact-name': 'docs-api' }]) {
    assert.deepEqual(resolve({ 'expected-sha': source, ...selector }), { sha: source, id: selector['artifact-id'] || '', tag: '', config: '.github/xova.json' })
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
    ['github-pages', 'pages', 'docs-github-pages'],
    ['cloudflare-workers', 'cloudflare', 'docs-cloudflare-workers'],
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
    assert.equal(job.steps[policy].if, "needs.validate.outputs.release-tag != ''")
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
    const result = composite('docs-github-pages', project.cwd, selection, { FIXTURE_CHECK_RUN_ID: id }, hosted)
    assert.equal(result.status, 0, result.logs)
  }
  assert.deepEqual(deployed, [...uploads])
  writeFileSync(artifact + '/site/index.html', 'tampered')
  assert.notEqual(composite('docs-github-pages', project.cwd, selection, {}, hosted).status, 0)
})
