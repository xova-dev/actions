import type { Fields } from './support/helpers.ts'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { parse } from 'yaml'
import { fixture, root, runStep, workflow } from './support/helpers.ts'
import { check } from './support/run-check.ts'
import { composite } from './support/run-composite.ts'

const deploy = workflow('deploy')
const preview = deploy.jobs.preview
const manual = parse(readFileSync(join(root, 'test/fixtures/preview/docs-preview.yml'), 'utf8'))

test('manual previews check reachability before executing commands for a selected SHA', (t) => {
  const project = fixture(t)
  project.write('.github/xova.json', {
    schemaVersion: 1,
    setup: { 'install-command': 'touch installed' },
    artifact: { 'check-command': ':', 'build-command': 'mkdir -p out && echo ok > out/index.html', 'output-directory': 'out' },
  })
  project.commit('test: configure preview build')
  project.git('checkout', '--detach')
  project.write('guide.md', 'tagged draft')
  const tagged = project.commit('test: tagged source')
  project.git('tag', 'docs-snapshot', tagged)
  project.git('checkout', 'main')
  project.write('guide.md', 'first draft')
  const ancestor = project.commit('docs: draft')
  project.write('guide.md', 'later draft')
  const tip = project.commit('docs: update draft')
  project.git('update-ref', 'refs/remotes/origin/docs', tip)
  project.write('guide.md', 'external changes')
  const fork = project.commit('docs: external changes')
  project.git('update-ref', 'refs/pull/1/head', fork)
  const build = manual.jobs.prepare
  assert.equal(build.with['source-sha'], '${{ inputs.source-sha }}')
  const run = (sha: string) => check(project, { 'task': 'artifact', ...build.with, 'source-sha': sha })
  const rejected = run(fork)
  assert.notEqual(rejected.status, 0)
  assert.match(rejected.logs, /reachable/)
  assert.equal(existsSync(join(project.cwd, 'installed')), false)
  for (const sha of [tagged, ancestor, tip]) {
    project.git('checkout', '--detach', sha)
    const checked = run(sha)
    assert.equal(checked.status, 0, checked.logs)
    assert.equal(checked.outputs['source-sha'], sha)
  }
})

test('manual preview builds once and deploy consumes the selected same-run artifact', () => {
  const { build, preview: call } = manual.jobs
  assert.equal(manual.jobs.prepare.if, 'vars.XOVA_DOCS_PREVIEW_WORKER != \'\'')
  assert.equal(build.uses, 'xova-dev/actions/.github/workflows/artifact.yml@XOVA_ACTIONS_SHA')
  assert.equal(build.with.task, undefined)
  assert.equal(build.secrets, undefined)
  assert.deepEqual(call.needs, ['prepare', 'build'])
  assert.equal(call.secrets, undefined)
  assert.equal(call.uses, 'xova-dev/actions/.github/workflows/deploy.yml@XOVA_ACTIONS_SHA')
  assert.deepEqual(call.with, { 'target': 'preview', 'ctx': '${{ needs.prepare.outputs.ctx }}', 'artifact-id': '${{ needs.build.outputs.artifact-id }}' })
  assert.equal(preview.needs, 'validate')
  assert.equal(preview.if, 'inputs.target == \'preview\'')
  const validate = deploy.jobs.validate.steps.find(step => step.id === 'config')
  assert.ok(validate)
  assert.equal(validate.with['require-reachable'], '${{ inputs.target == \'preview\' }}')
  assert.ok(typeof preview.environment === 'object')
  assert.equal(preview.environment.name, 'docs-preview')
  assert.deepEqual(preview.concurrency, { group: 'docs-preview-${{ github.repository }}-${{ vars.XOVA_DOCS_PREVIEW_WORKER }}', queue: 'max' })
  assert.deepEqual(preview.permissions, { contents: 'read' })
  const worker = preview.steps.find(step => step.id === 'wrangler')
  assert.ok(worker)
  assert.equal(worker.with.target, 'preview')
  for (const key of ['artifact-id', 'artifact-name']) assert.equal(worker.with[key], `\${{ inputs.${key} }}`)
  assert.equal(worker.with['api-token'], '${{ secrets.CLOUDFLARE_PREVIEW_API_TOKEN }}')
  assert.equal(worker.with['account-id'], '${{ secrets.CLOUDFLARE_PREVIEW_ACCOUNT_ID }}')
  assert.equal(preview.outputs.url, '${{ steps.wrangler.outputs.url }}')
  assert.match(deploy.on.workflow_call.outputs.url.value, /jobs.preview.outputs.url/)
})

test('preview accepts only static Workers and rejects a production release tag or unknown target', (t) => {
  const { cwd } = fixture(t)
  const guard = deploy.jobs.validate.steps.find(step => step.env?.TARGET)
  assert.ok(guard)
  assert.equal(guard.env.PREVIEW_WORKER, '${{ vars.XOVA_DOCS_PREVIEW_WORKER }}')
  const env = {
    TARGET: 'preview',
    PREVIEW_WORKER: 'preview-worker',
    PROVIDER: 'cloudflare-workers',
    KIND: 'static',
    POLICY: 'latest-stable',
    RELEASE_TAG: '',
  }
  assert.equal(runStep(guard.run, cwd, env).status, 0)
  for (const name of ['', ' \t']) {
    const rejected = runStep(guard.run, cwd, { ...env, PREVIEW_WORKER: name })
    assert.notEqual(rejected.status, 0)
    assert.match(rejected.stdout, /XOVA_DOCS_PREVIEW_WORKER/)
  }
  for (const fields of [
    { PROVIDER: 'github-pages' },
    { PROVIDER: 'cloudflare-pages' },
    { KIND: 'bundle' },
    { RELEASE_TAG: 'v1' },
    { TARGET: 'typo' },
  ]) {
    assert.notEqual(runStep(guard.run, cwd, {
      ...env,
      ...fields,
    }).status, 0)
  }
})

test('preview deploys verified bytes to the dedicated Worker and reports the immutable URL', (t) => {
  const project = fixture(t)
  const artifacts = new Map()
  for (const site of ['handbook', 'api']) {
    project.write(`${site}.md`, site)
    project.write(`${site}.json`, {
      schemaVersion: 1,
      setup: { 'install-command': ':' },
      artifact: {
        'provider': 'cloudflare-workers',
        'component': site,
        'output-directory': 'dist',
        'check-command': `test -s ${site}.md`,
        'build-command': `mkdir -p dist/zh-CN && cp ${site}.md dist/zh-CN/index.html`,
      },
    })
  }
  project.write('wrangler.jsonc', {
    name: 'live',
    account_id: 'production',
    routes: ['example.invalid/*'],
    compatibility_date: '2026-07-29',
    previews: {
      vars: { inherited: true },
    },
    assets: {
      directory: './public',
      base_path: '/guide/',
      html_handling: 'auto-trailing-slash',
      not_found_handling: '404-page',
    },
  })
  const sha = project.commit('docs: configure static site')
  const ids = new Map()
  for (const site of ['handbook', 'api']) {
    const checkRunId = 100 + ids.size
    const build = check(project, { 'task': 'artifact', 'config-file': `${site}.json` }, (uses, options) => {
      if (uses.startsWith('actions/upload-artifact@')) {
        assert.equal(options.name, `artifact-${checkRunId}`)
        const id = String(artifacts.size + 1)
        artifacts.set(id, options.path)
        return { 'artifact-id': id }
      }
      return {}
    }, { check_run_id: checkRunId })
    assert.equal(build.status, 0, build.logs)
    ids.set(site, build.outputs['artifact-id'])
  }
  const inputs = {
    'expected-sha': sha,
    'component': 'handbook',
    'artifact-id': ids.get('handbook'),
    'target': 'preview',
    'preview-worker': 'docs-test',
  }
  const download = (options: Fields) => {
    assert.equal(options['run-id'], undefined)
    assert.equal(options.name, '')
    return { 'download-path': artifacts.get(options['artifact-ids']) ?? options.path }
  }
  for (const [site, id] of ids) {
    const deploymentUrl = `https://${site}-deployment.example.invalid/`
    const siteUrl = `${deploymentUrl}guide/`
    const deployed = composite('deploy-cloudflare-worker', project.cwd, { ...inputs, 'component': site, 'artifact-id': id }, {
      GITHUB_SHA: 'a'.repeat(40),
    }, (uses, options) => {
      if (uses.startsWith('actions/download-artifact@'))
        return download(options)
      assert.match(uses, /^cloudflare\/wrangler-action@/)
      assert.equal(options.command, `preview --config site/wrangler.jsonc --name manual --ignore-base-config --tag ${sha}`)
      const staged = join(options.workingDirectory, 'site')
      assert.deepEqual(JSON.parse(readFileSync(join(staged, 'wrangler.jsonc'), 'utf8')), {
        name: 'docs-test',
        compatibility_date: '2026-07-29',
        previews: {},
        assets: {
          directory: './public',
          base_path: '/guide/',
          html_handling: 'auto-trailing-slash',
          not_found_handling: '404-page',
        },
      })
      assert.equal(readFileSync(join(staged, 'public/zh-CN/index.html'), 'utf8'), site)
      return { 'preview-url': 'https://stable.example.invalid', 'preview-deployment-url': deploymentUrl }
    })
    assert.equal(deployed.status, 0, deployed.logs)
    assert.equal(deployed.outputs.url, siteUrl)
    const report = preview.steps.at(-1)!.run
    assert.equal(runStep(report, project.cwd, {
      TARGET: 'preview',
      STATUS: 'success',
      DEPLOYMENT_URL: deployed.outputs.url,
      SOURCE_SHA: sha,
    }).status, 0)
    const summary = readFileSync(join(project.cwd, 'step-summary'), 'utf8')
    assert.ok(summary.includes(`Deployment target: **preview**\n\nResult: **deployed**\n\nSource SHA: ${sha}\n\nURL: ${siteUrl}`))
  }
  const missingUrl = composite('deploy-cloudflare-worker', project.cwd, inputs, {}, (uses, options) =>
    uses.startsWith('actions/download-artifact@')
      ? download(options)
      : { 'preview-url': 'https://stable.example.invalid' })
  assert.notEqual(missingUrl.status, 0)
  for (const change of [
    {
      'artifact-id': ids.get('api'),
    },
    { 'artifact-id': '987' },
    { 'preview-worker': '' },
    { target: 'typo' },
  ]) {
    const rejected = composite('deploy-cloudflare-worker', project.cwd, {
      ...inputs,
      ...change,
    }, {}, (uses, options) => {
      assert.match(uses, /^actions\/download-artifact@/, 'Invalid preview reached Wrangler')
      return download(options)
    })
    assert.notEqual(rejected.status, 0)
    if (change['artifact-id'] === ids.get('api'))
      assert.match(rejected.logs, /component does not match/)
  }
})
