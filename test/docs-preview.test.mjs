import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { check } from './check.mjs'
import { composite } from './composite.mjs'
import { fixture, output, runStep, workflow } from './helpers.mjs'

const definition = workflow('docs-preview')
const { source, documentation, preview } = definition.jobs

test('manual previews select exact commits on same-repository branches and tags', t => {
  const project = fixture(t)
  project.git('checkout', '--detach')
  project.write('guide.md', 'tagged draft')
  const tagged = project.commit('docs: tagged draft')
  project.git('tag', 'docs-snapshot', tagged)
  project.git('checkout', 'main')
  project.write('guide.md', 'first draft')
  const ancestor = project.commit('docs: draft')
  project.write('guide.md', 'later draft')
  const tip = project.commit('docs: update draft')
  project.git('update-ref', 'refs/remotes/origin/docs', tip)
  project.write('guide.md', 'fork-only changes')
  const fork = project.commit('docs: external changes')
  project.git('update-ref', 'refs/pull/1/head', fork)
  const select = source.steps.find(step => step.env?.SOURCE_SHA).run
  for (const sha of [tagged, ancestor, tip]) {
    const result = runStep(select, project.cwd, { SOURCE_SHA: sha })
    assert.equal(result.status, 0, output(result))
    assert.equal(project.git('rev-parse', 'HEAD'), sha)
  }
  for (const ref of [fork, 'v0.1.0', tip.slice(0, 7)])
    assert.notEqual(runStep(select, project.cwd, { SOURCE_SHA: ref }).status, 0, ref)
})

test('preview builds once or consumes a named artifact in the same manual run', () => {
  assert.equal(source.if, "github.event_name == 'workflow_dispatch' && vars.XOVA_DOCS_PREVIEW_WORKER != ''")
  assert.equal(documentation.needs, 'source')
  assert.equal(definition.concurrency, undefined)
  assert.equal(documentation.concurrency, undefined)
  assert.deepEqual(preview.concurrency, {
    group: 'docs-preview-${{ github.repository }}-${{ vars.XOVA_DOCS_PREVIEW_WORKER }}',
    queue: 'max',
  })
  assert.equal(documentation.uses, './.github/workflows/check.yml')
  assert.equal(documentation.with.kind, 'docs')
  assert.equal(documentation.with['source-sha'], '${{ inputs.source-sha }}')
  assert.equal(documentation.secrets, undefined)
  assert.equal(documentation.if, "inputs.checked-artifact == ''")
  assert.deepEqual(preview.needs, ['source', 'documentation'])
  const gate = Function('needs', 'inputs', 'cancelled', 'return (' +
    preview.if.replaceAll('.source-sha', "['source-sha']").replaceAll('.checked-artifact', "['checked-artifact']") + ')')
  const allowed = (sourceResult, buildResult, artifact, builtSha = 'selected', cancelled = false) =>
    gate({ source: { result: sourceResult }, documentation: { result: buildResult, outputs: { 'source-sha': builtSha } } },
      { 'source-sha': 'selected', 'checked-artifact': artifact }, () => cancelled)
  assert.equal(allowed('success', 'success', ''), true)
  assert.equal(allowed('success', 'skipped', 'checked-site'), true)
  for (const args of [
    ['skipped', 'skipped', 'checked-site'], ['failure', 'skipped', 'checked-site'],
    ['success', 'skipped', ''], ['success', 'failure', ''], ['success', 'success', '', 'other'],
    ['success', 'skipped', 'checked-site', '', true],
  ]) assert.equal(allowed(...args), false, args.join('/'))
  assert.equal(preview.environment.name, 'docs-preview')
  const deploy = preview.steps.find(step => step.id === 'wrangler')
  assert.equal(source.outputs['artifact-name'], '${{ inputs.checked-artifact || steps.site.outputs.artifact-name }}')
  assert.equal(documentation.with['artifact-name'], '${{ needs.source.outputs.artifact-name }}')
  assert.equal(deploy.with['artifact-name'], documentation.with['artifact-name'])
  assert.equal(deploy.with.target, 'preview')
  assert.equal(deploy.with['api-token'], '${{ secrets.CLOUDFLARE_PREVIEW_API_TOKEN }}')
  assert.equal(deploy.with['account-id'], '${{ secrets.CLOUDFLARE_PREVIEW_ACCOUNT_ID }}')
})

test('preview deploys verified bytes to the dedicated Worker and reports the immutable URL', t => {
  const project = fixture(t)
  const artifacts = new Map()
  for (const site of ['handbook', 'api']) {
    project.write(site + '.md', site)
    project.write(site + '.json', {
      schemaVersion: 1, setup: { 'install-command': ':' },
      docs: {
        provider: 'cloudflare', 'site-id': site, 'site-directory': 'dist',
        'check-command': `test -s ${site}.md`, 'build-command': `mkdir -p dist/zh-CN && cp ${site}.md dist/zh-CN/index.html`,
      },
    })
  }
  project.write('wrangler.jsonc', {
    name: 'live', account_id: 'production', routes: ['example.invalid/*'],
    compatibility_date: '2026-07-29', previews: { vars: { inherited: true } },
    assets: { directory: './public', base_path: '/guide/', html_handling: 'auto-trailing-slash', not_found_handling: '404-page' },
  })
  const sha = project.commit('docs: configure static site')
  const names = new Map()
  const select = source.steps.find(step => step.id === 'site')
  for (const site of ['handbook', 'api']) {
    const outputPath = join(project.cwd, site + '.out')
    const selected = runStep(select.run, project.cwd, { PROVIDER: 'cloudflare', SITE_ID: site, GITHUB_OUTPUT: outputPath })
    assert.equal(selected.status, 0, output(selected))
    const [, name] = readFileSync(outputPath, 'utf8').trim().match(/^artifact-name=(.+)$/)
    names.set(site, name)
    const build = check(project, { kind: 'docs', 'config-file': site + '.json', 'artifact-name': name }, (uses, options) => {
      if (uses.startsWith('actions/upload-artifact@')) {
        assert.ok(!artifacts.has(options.name), 'Duplicate artifact name in this run: ' + options.name)
        artifacts.set(options.name, options.path)
      }
      return {}
    })
    assert.equal(build.status, 0, build.logs)
  }
  const inputs = { 'expected-sha': sha, 'site-id': 'handbook', 'artifact-name': names.get('handbook'), target: 'preview', 'preview-worker': 'docs-test' }
  const download = options => {
    assert.equal(options['run-id'], undefined)
    return { 'download-path': artifacts.get(options.name) ?? options.path }
  }
  for (const [site, name] of names) {
    const deploymentUrl = `https://${site}-deployment.example.invalid/`
    const siteUrl = deploymentUrl + 'guide/'
    const deployed = composite('docs-cloudflare', project.cwd, { ...inputs, 'site-id': site, 'artifact-name': name }, { GITHUB_SHA: 'a'.repeat(40) }, (uses, options) => {
      if (uses.startsWith('actions/download-artifact@')) return download(options)
      assert.match(uses, /^cloudflare\/wrangler-action@/)
      assert.equal(options.command, `preview --config site/wrangler.jsonc --name manual --ignore-base-config --tag ${sha}`)
      const staged = join(options.workingDirectory, 'site')
      assert.deepEqual(JSON.parse(readFileSync(join(staged, 'wrangler.jsonc'))), {
        name: 'docs-test', compatibility_date: '2026-07-29', previews: {},
        assets: { directory: './public', base_path: '/guide/', html_handling: 'auto-trailing-slash', not_found_handling: '404-page' },
      })
      assert.equal(readFileSync(join(staged, 'public/zh-CN/index.html'), 'utf8'), site)
      return { 'preview-url': 'https://stable.example.invalid', 'preview-deployment-url': deploymentUrl }
    })
    assert.equal(deployed.status, 0, deployed.logs)
    assert.equal(deployed.outputs['preview-url'], siteUrl)
    const report = preview.steps.at(-1).run
    assert.equal(runStep(report, project.cwd, { PREVIEW_URL: deployed.outputs['preview-url'], SOURCE_SHA: sha }).status, 0)
    const summary = readFileSync(join(project.cwd, 'step-summary'), 'utf8')
    assert.ok(summary.includes(sha) && summary.includes(siteUrl))
  }
  const missingUrl = composite('docs-cloudflare', project.cwd, inputs, {}, (uses, options) =>
    uses.startsWith('actions/download-artifact@') ? download(options) : { 'preview-url': 'https://stable.example.invalid' })
  assert.notEqual(missingUrl.status, 0)
  for (const change of [
    { 'artifact-name': names.get('api') }, { 'artifact-name': 'absent' }, { 'preview-worker': '' }, { target: 'typo' },
  ]) {
    const rejected = composite('docs-cloudflare', project.cwd, { ...inputs, ...change }, {}, (uses, options) => {
      assert.match(uses, /^actions\/download-artifact@/, 'Invalid preview reached Wrangler')
      return download(options)
    })
    assert.notEqual(rejected.status, 0)
    if (change['artifact-name'] === names.get('api')) assert.match(rejected.logs, /site ID does not match/)
  }
})
