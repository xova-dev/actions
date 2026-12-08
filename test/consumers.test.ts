import type { Fields, Inputs, Job } from './support/helpers.ts'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parse } from 'yaml'
import { parseProjectConfig } from '../dist/project-config.mjs'
import { githubRelease } from '../src/github-release.ts'
import { evaluateExpression, resolveFields } from './support/expressions.ts'
import { action, actionStep, copyExample, exampleWorkflow, fixture, linkReleaseIt, output, root, runCliStep, runStep, stubNpmPublication, workflow, wranglerVersion } from './support/helpers.ts'
import { remoteRelease } from './support/remote-release.ts'
import { check, runJob } from './support/run-check.ts'
import { composite } from './support/run-composite.ts'

const scenario = (directory: string, file: string) => parse(readFileSync(join(root, 'test/fixtures', directory, file), 'utf8'))

async function publishRelease(cwd: string, sha: string, tag: string, inputs: Inputs, restore: object) {
  const release = actionStep('publish-github-release', 'release')
  const env = {
    GITHUB_SHA: sha,
    GITHUB_REF: `refs/tags/${tag}`,
    GITHUB_REPOSITORY: 'fixture/project',
    GH_TOKEN: 'fixture-only',
    ...resolveFields(release.env, {
      github: {
        action_path: join(root, 'actions/publish-github-release'),
      },
      inputs,
      steps: { restore },
    }),
  }
  const { request, state } = remoteRelease(env)
  const original = process.cwd()
  try {
    process.chdir(cwd)
    await githubRelease(env, request)
  }
  finally {
    process.chdir(original)
  }
  assert.ok(state.release)
  assert.equal(state.release.draft, false)
  return { ...state, release: state.release }
}

test('standalone consumer hands the verified release files to the publisher by ID', async (t) => {
  const project = fixture(t)
  project.git('rm', 'package.json')
  copyExample('downloads', project.cwd)
  const input = JSON.parse(readFileSync(join(project.cwd, '.github/xova.json'), 'utf8'))
  input.artifact.component = 'downloads'
  project.write('.github/xova.json', input)
  const sha = project.commit('release: source downloads')
  project.git('tag', 'v1.0.0')
  const entry = workflow('tag')
  assert.equal(entry.jobs.verify.with['lookup-only'], undefined)
  const checkedCode = check(project)
  assert.equal(checkedCode.status, 0, checkedCode.logs)
  const inputs = { 'config-file': '.github/xova.json' }
  const tagPlan = composite('prepare', project.cwd, { 'task': 'tag', 'expected-sha': sha }, { GITHUB_REF: 'refs/tags/v1.0.0' })
  assert.equal(tagPlan.status, 0, tagPlan.logs)
  const uploaded = new Map()
  const packed = runJob(entry.jobs.build, project, {
    needs: { plan: tagPlan },
    github: { sha },
  }, { GITHUB_SHA: sha }, (uses, fields) => {
    if (uses.startsWith('actions/upload-artifact@')) {
      const id = String(uploaded.size + 1)
      uploaded.set(id, fields.path)
      return { 'artifact-id': id }
    }
    return {}
  })
  assert.equal(packed.status, 0, packed.logs)
  const publishInputs = resolveFields(entry.jobs.publish.with, {
    inputs,
    github: { sha },
    needs: {
      build: packed,
      plan: tagPlan,
    },
  })
  const config = composite('validate-context', project.cwd, { task: 'publish', ctx: publishInputs.ctx }, { GITHUB_SHA: sha })
  assert.equal(config.status, 0, config.logs)
  const settings = JSON.parse(config.outputs.config)
  assert.equal(settings.npm, null)
  const tag = 'v1.0.0'
  const checked = composite('cli', project.cwd, { command: 'check-release-notes' }, {
    EXPECTED_SHA: sha,
    RELEASE_TAG: tag,
    TAG_PREFIX: 'v',
    GITHUB_SHA: sha,
    GITHUB_REF: `refs/tags/${tag}`,
  })
  assert.equal(checked.status, 0, checked.logs)
  const release = workflow('publish').jobs['github-release'].steps.find(step => step.uses === '$/actions/publish-github-release')
  assert.ok(release)
  const releaseInputs = resolveFields(release.with, {
    inputs: { ...publishInputs, 'release-tag': tag },
    needs: {
      source: {
        outputs: resolveFields(workflow('publish').jobs.source.outputs, {
          steps: { config },
        }),
      },
    },
  })
  const restore = actionStep('publish-github-release', 'restore')
  const releaseContext = { inputs: releaseInputs }
  assert.ok(evaluateExpression(restore.if, releaseContext), 'Expected restore to run for the uploaded release artifact')
  function download(uses: string, fields: Fields) {
    assert.ok(uses.startsWith('actions/download-artifact@'))
    const directory = uploaded.get(fields['artifact-ids'])
    assert.ok(directory, `Unknown uploaded artifact ID: ${fields['artifact-ids']}`)
    cpSync(directory, fields.path, { recursive: true })
    return { 'download-path': fields.path }
  }
  const restored = composite(restore.uses.slice('$/actions/'.length), project.cwd, resolveFields(restore.with, releaseContext), {}, download)
  assert.equal(restored.status, 0, restored.logs)
  const state = await publishRelease(project.cwd, sha, tag, releaseInputs, restored)
  assert.deepEqual(state.assets.map(({ name, digest }) => [name, digest]), settings['github-release'].assets.map((file: string) =>
    [file, `sha256:${createHash('sha256').update(readFileSync(join(project.cwd, 'dist', file))).digest('hex')}`]))

  // With npm enabled, the same files are also restored before any registry write.
  const preflight = workflow('publish').jobs.source.steps.find(step => step.id === 'assets')
  assert.ok(preflight)
  const npmConfig = parseProjectConfig({
    ...input,
    npm: { 'verify-command': 'npm test' },
  }, 'publish')
  const context = {
    inputs: publishInputs,
    steps: {
      config: {
        outputs: {
          'config': JSON.stringify(npmConfig),
          'source-sha': sha,
        },
      },
    },
  }
  assert.ok(evaluateExpression(preflight.if, context))
  const verified = composite(preflight.uses.slice('$/actions/'.length), project.cwd, resolveFields(preflight.with, context), {}, download)
  assert.equal(verified.status, 0, verified.logs)
})

test('Downloads CI supersedes only earlier runs of the same PR', () => {
  const { concurrency } = workflow('ci')
  const policy = (event: string, ref: string, id: number, number?: number) => resolveFields(concurrency, {
    github: {
      workflow: 'CI',
      event_name: event,
      event: { number },
      ref,
      run_id: id,
    },
    inputs: { 'config-file': '.github/xova.json' },
  })
  const pr = policy('pull_request', 'refs/pull/1/merge', 1, 1)
  assert.equal(pr['cancel-in-progress'], 'true')
  assert.deepEqual(pr, policy('pull_request', 'refs/pull/1/merge', 2, 1))
  assert.notEqual(pr.group, policy('pull_request', 'refs/pull/2/merge', 3, 2).group)
  for (const event of ['push', 'schedule']) {
    const first = policy(event, 'refs/heads/main', 4)
    assert.equal(first['cancel-in-progress'], 'false')
    assert.notEqual(first.group, policy(event, 'refs/heads/main', 5).group)
  }
})

test('download-only CI needs contents read and only the history lookup inherits optional grants in the check workflow', () => {
  const downloads = exampleWorkflow('downloads', 'ci')
  const pages = exampleWorkflow('monorepo', 'ci')
  const ci = workflow('ci')
  const read = { contents: 'read' }
  assert.deepEqual(downloads.permissions, read)
  assert.deepEqual(Object.keys(downloads.jobs), ['ci'])
  // GitHub validates every nested permission request, even for skipped jobs.
  function validate(job: Job, inherited: Fields) {
    const grant = job.permissions ?? inherited
    for (const [scope, access] of Object.entries(grant))
      assert.ok(inherited[scope] === 'write' || inherited[scope] === access, `Unavailable permission ${scope}: ${access}`)
    const nested = job.uses?.match(/\.github\/workflows\/([\w-]+)\.yml/)
    if (nested) {
      const definition = workflow(nested[1])
      for (const child of Object.values(definition.jobs))
        validate(child, definition.permissions ?? grant)
    }
  }
  validate(downloads.jobs.ci, downloads.permissions)
  assert.equal(pages.jobs.ci.permissions.pages, 'write')
  assert.deepEqual(Object.keys(pages.jobs), ['ci'])
  assert.equal(pages.jobs.ci.permissions.actions, 'read')
  assert.equal(pages.jobs.ci.permissions.deployments, 'read')
  assert.deepEqual(ci.jobs.plan.permissions, read)
  assert.deepEqual(ci.jobs.build.permissions, read)
  for (const planner of [ci.jobs.history, workflow('prepare').jobs.plan]) {
    assert.equal(planner.permissions, undefined)
    assert.deepEqual(planner.steps.flatMap(step => step.uses || []), [
      'actions/checkout@v7',
      planner === ci.jobs.history
        ? '$/actions/cli'
        : '$/actions/prepare',
    ])
    assert.equal(planner.steps.find(step => step.uses?.startsWith('actions/checkout@'))!.with['persist-credentials'], false)
  }
  assert.deepEqual(workflow('artifact').jobs.artifact.permissions, read)
})

test('production uploads queue independently of tag publication', () => {
  assert.equal(workflow('ci').jobs.deploy.concurrency, undefined)
  for (const id of ['pages', 'cloudflare'])
    assert.equal(workflow('deploy').jobs[id].concurrency.queue, 'max')
  assert.equal(workflow('tag').concurrency, undefined)
  for (const id of ['npm', 'github-release'])
    assert.equal(workflow('publish').jobs[id].concurrency['cancel-in-progress'], false)
})

test('monorepo separates tag publication and the two Pages deployment channels', () => {
  const ci = exampleWorkflow('monorepo', 'ci')
  const release = exampleWorkflow('monorepo', 'tag')
  assert.deepEqual(release.on, {
    push: {
      tags: ['widget@*'],
    },
  })
  assert.deepEqual(ci.on, {
    pull_request: null,
    push: {
      branches: ['main'],
    },
  })
  for (const name of ['ci', 'tag']) {
    for (const example of ['monorepo', 'downloads']) {
      assert.equal(exampleWorkflow(example, name).jobs[name].uses, `xova-dev/actions/.github/workflows/${name}.yml@XOVA_ACTIONS_SHA`)
    }
    const { deploy } = workflow(name).jobs
    const build = {
      id: '1234',
      sha: 'a'.repeat(40),
    }
    const scope = {
      needs: {
        build: {
          outputs: {
            'artifact-id': build.id,
            'source-sha': build.sha,
          },
        },
      },
    }
    assert.equal(evaluateExpression(deploy.with['artifact-id'], scope), build.id)
    assert.equal(deploy.with.ctx, '${{ needs.plan.outputs.ctx }}')
  }
  assert.equal(workflow('tag').jobs.deploy.with['release-tag'], '${{ github.ref_name }}')
  assert.equal(workflow('ci').jobs.deploy.with['release-tag'], undefined)
  const tagDefault = workflow('publish').on.workflow_call.inputs['release-tag'].default
  assert.ok(typeof tagDefault === 'string')
  const selectTag = (github: { ref_type: string, ref_name: string }) => evaluateExpression(tagDefault, { github })
  assert.equal(selectTag({ ref_type: 'tag', ref_name: 'widget@1.2.0' }), 'widget@1.2.0')
  assert.equal(selectTag({ ref_type: 'branch', ref_name: 'main' }), '')
})

test('a downloaded toolkit verifies and publishes with bundled semver and no toolkit node_modules', (t) => {
  const project = fixture(t, '0.2.0')
  const toolkit = join(project.cwd, 'downloaded-toolkit')
  for (const directory of ['actions', 'config', 'dist'])
    cpSync(join(root, directory), join(toolkit, directory), { recursive: true })
  linkReleaseIt(project.cwd)
  const env = {
    ...stubNpmPublication(project),
    XOVA_ACTION_PATH: join(toolkit, 'actions/publish-npm'),
    RELEASE_TAG: 'v0.2.0',
    NPM_DIST_TAG: 'auto',
    VERIFY_COMMAND: 'mkdir dist && cp source.js dist/index.js',
    GITHUB_SHA: project.git('rev-parse', 'HEAD'),
    GITHUB_REF: 'refs/tags/v0.2.0',
  }
  const candidate = runCliStep(actionStep('publish-npm', 'candidate'), project.cwd, env, toolkit)
  assert.equal(candidate.status, 0, output(candidate))
  const result = runStep(actionStep('publish-npm', 'publish').run, project.cwd, {
    ...env,
    NPM_DIST_TAG: 'latest',
    EXPECTED_SHA: env.GITHUB_SHA,
    EXPECTED_VERSION: '0.2.0',
  })
  assert.equal(result.status, 0, output(result))
  assert.equal(existsSync(join(toolkit, 'node_modules')), false)
  assert.equal(existsSync(join(project.cwd, 'publication.json')), true)
})

test('monorepo checks its workspace, publishes the tested tarball and release notes, and deploys the verified site', async (t) => {
  const project = fixture(t)
  copyExample('monorepo', project.cwd)
  const sha = project.commit('feat: independent workspace')
  const tag = 'widget@1.2.0'
  project.git('tag', tag)
  const code = check(project)
  assert.equal(code.status, 0, code.logs)
  const resolved = composite('prepare', project.cwd, { 'task': 'publish', 'expected-sha': code.outputs['source-sha'] })
  assert.equal(resolved.status, 0, resolved.logs)
  const config = JSON.parse(resolved.outputs.ctx).config
  const inputs = Object.fromEntries(Object.entries(config.npm).filter(([key]) => key in action('publish-npm').inputs))
  const result = composite('publish-npm', project.cwd, { ...inputs, 'working-directory': config.setup['working-directory'], 'release-tag': tag }, {
    ...stubNpmPublication(project),
    GITHUB_SHA: sha,
    GITHUB_REF: `refs/tags/${tag}`,
    GITHUB_REPOSITORY: 'example/project',
  })
  assert.equal(result.status, 0, result.logs)
  assert.equal(result.outputs['source-sha'], sha)
  const publication = JSON.parse(readFileSync(join(project.cwd, 'publication.json'), 'utf8'))
  assert.equal(publication.digest, result.outputs['tarball-sha256'])
  assert.ok(publication.args.includes('--provenance'))
  const manifest = JSON.parse(execFileSync('tar', ['-xOf', publication.args[1], 'package/package.json'], { encoding: 'utf8' }))
  assert.equal(manifest.name, '@example/widget')
  assert.equal(manifest.repository.directory, 'packages/widget')
  const { release } = await publishRelease(join(project.cwd, config.setup['working-directory']), sha, tag, {
    'expected-sha': sha,
    'release-tag': tag,
    'tag-prefix': config['github-release']['tag-prefix'],
    'assets': JSON.stringify(config['github-release'].assets),
  }, {
    outputs: { 'payload-directory': '' },
  })
  assert.equal(release.tag_name, tag)
  assert.equal(release.body, 'Export the widget with its bundled core implementation.')
  let directory: string
  const site = check(project, { 'task': 'artifact', 'source-sha': sha }, (uses, fields) => {
    if (uses.startsWith('actions/upload-artifact@'))
      directory = fields.path
    return {}
  })
  assert.equal(site.status, 0, site.logs)
  const deployed = composite('deploy-github-pages', project.cwd, { 'expected-sha': site.outputs['source-sha'], 'artifact-id': site.outputs['artifact-id'] }, {}, (uses, fields) => {
    if (uses.startsWith('actions/download-artifact@')) {
      assert.equal(fields['artifact-ids'], site.outputs['artifact-id'])
      return { 'download-path': directory }
    }
    if (uses.startsWith('actions/upload-pages-artifact@'))
      assert.match(readFileSync(join(fields.path, 'index.html'), 'utf8'), /<h1>Documentation<\/h1>/)
    return { page_url: 'https://example.invalid/' }
  })
  assert.equal(deployed.status, 0, deployed.logs)
  assert.equal(deployed.outputs.url, 'https://example.invalid/')
})

test('a docs-only consumer builds and reaches Pages without package.json, npm publication or a GitHub Release', (t) => {
  const project = fixture(t)
  rmSync(join(project.cwd, 'package.json'))
  cpSync(join(root, 'test/fixtures/docs-only'), project.cwd, { recursive: true })
  const sha = project.commit('docs: independent documentation')
  const document = scenario('docs-only', 'docs.yml')
  const resolved = composite('prepare', project.cwd, { 'task': 'artifact', 'expected-sha': sha })
  assert.equal(resolved.status, 0, resolved.logs)
  const docs = JSON.parse(resolved.outputs.ctx).config.artifact
  assert.equal(docs['deployment-policy'], 'always')
  assert.equal(docs.environment, 'documentation-live')
  assert.equal(document.jobs.build.uses, 'xova-dev/actions/.github/workflows/artifact.yml@XOVA_ACTIONS_SHA')
  assert.equal(document.jobs.deploy.uses, 'xova-dev/actions/.github/workflows/deploy.yml@XOVA_ACTIONS_SHA')
  let artifact: string | undefined
  const build = check(project, { task: 'artifact' }, (uses, inputs) => {
    if (!uses.startsWith('actions/upload-artifact@'))
      return {}
    assert.equal(inputs['include-hidden-files'], 'true')
    artifact = inputs.path
    return {}
  })
  assert.equal(build.status, 0, build.logs)
  const called: string[] = []
  const deploy = composite('deploy-github-pages', project.cwd, { 'expected-sha': build.outputs['source-sha'], 'artifact-id': build.outputs['artifact-id'] }, {}, (uses, inputs) => {
    called.push(uses)
    if (uses.startsWith('actions/download-artifact@'))
      return { 'download-path': artifact }
    if (uses.startsWith('actions/upload-pages-artifact@')) {
      assert.ok(existsSync(join(inputs.path, 'index.html')))
      assert.equal(inputs['include-hidden-files'], 'true')
      assert.equal(readFileSync(join(inputs.path, '.well-known/security.txt'), 'utf8'), 'Contact: mailto:security@example.invalid\n')
    }
    return { page_url: 'https://example.invalid/docs/' }
  })
  assert.equal(deploy.status, 0, deploy.logs)
  assert.equal(deploy.outputs.url, 'https://example.invalid/docs/')
  assert.deepEqual(called.map(uses => uses.split('@')[0]), [
    'actions/download-artifact',
    'actions/upload-pages-artifact',
    'actions/deploy-pages',
  ])
  assert.equal(existsSync(join(project.cwd, 'package.json')), false)
  assert.equal('release-tag' in action('deploy-github-pages').inputs, false)
  assert.ok(artifact)
  writeFileSync(join(artifact, 'payload/index.html'), 'changed after upload')
  const rejected = composite('deploy-github-pages', project.cwd, { 'expected-sha': sha, 'artifact-id': build.outputs['artifact-id'] }, {}, (uses) => {
    assert.match(uses, /^actions\/download-artifact@/, 'Invalid artifact reached Pages')
    return { 'download-path': artifact }
  })
  assert.notEqual(rejected.status, 0)
})

test('two static Workers deploy their own verified sites with isolated Wrangler configurations', (t) => {
  assert.match(wranglerVersion, /^\d+\.\d+\.\d+$/)
  const project = fixture(t)
  cpSync(join(root, 'test/fixtures/multi-site/.github'), join(project.cwd, '.github'), { recursive: true })
  const document = scenario('multi-site', 'docs.yml')
  const sites = ['handbook', 'api']
  for (const site of sites) {
    const job = document.jobs[`deploy_${site}`]
    assert.deepEqual(job.needs, [`prepare_${site}`, `build_${site}`])
    assert.equal(job.with.ctx, document.jobs[`build_${site}`].with.ctx)
    assert.equal(job.with['artifact-id'], `$` + `{{ needs.build_${site}.outputs.artifact-id }}`)
  }
  for (const site of sites) {
    project.write(`sites/${site}/wrangler.jsonc`, {
      name: site,
      assets: { directory: './public' },
    })
  }
  const sha = project.commit('docs: multiple deployment configurations')
  const groups = new Set()
  const downloads = new Set()
  for (const site of sites) {
    const selected = composite('prepare', project.cwd, { 'task': 'artifact', 'expected-sha': sha, 'config-file': `.github/xova-${site}.json` })
    assert.equal(selected.status, 0, selected.logs)
    const { artifact: docs } = JSON.parse(selected.outputs.ctx).config
    assert.equal(docs['deployment-policy'], 'always')
    assert.equal(docs.component, site)
    assert.equal(docs.environment, `docs-${site}`)
    const source = docs['output-directory']
    project.write(`${source}/index.html`, site)
    project.write(`${source}/.well-known/identity`, site)
    let artifact: string | undefined
    const build = composite('artifact-pack', project.cwd, {
      'expected-sha': sha,
      'output-directory': docs['output-directory'],
      'component': site,
      'artifact-name': `docs-${site}`,
    }, {}, (uses, inputs) => {
      artifact = inputs.path
      return {}
    })
    assert.equal(build.status, 0, build.logs)
    let wranglerCalls = 0
    const deploy = composite('deploy-cloudflare-worker', project.cwd, {
      'expected-sha': sha,
      'artifact-name': `docs-${site}`,
      'component': site,
      'wrangler-config': docs['wrangler-config'],
    }, {}, (uses, inputs) => {
      if (uses.startsWith('actions/download-artifact@')) {
        assert.equal(inputs.name, `docs-${site}`)
        downloads.add(inputs.path)
        return { 'download-path': artifact }
      }
      assert.match(uses, /^cloudflare\/wrangler-action@[a-f0-9]{40}$/)
      wranglerCalls++
      assert.equal(inputs.command, 'deploy --config site/wrangler.jsonc')
      assert.equal(inputs.packageManager, 'npm')
      assert.equal(inputs.wranglerVersion, wranglerVersion)
      const path = join(inputs.workingDirectory, 'site')
      assert.equal(readFileSync(join(path, 'wrangler.jsonc'), 'utf8'), readFileSync(join(project.cwd, docs['wrangler-config']), 'utf8'))
      for (const file of ['index.html', '.well-known/identity'])
        assert.equal(readFileSync(join(path, 'public', file), 'utf8'), site)
      return {}
    })
    assert.equal(deploy.status, 0, deploy.logs)
    assert.equal(deploy.outputs.url, '')
    assert.equal(wranglerCalls, 1, `Expected one Wrangler deployment for ${site}`)
    const group = workflow('deploy').jobs.cloudflare.concurrency.group.replaceAll('github.repository', 'fixture/project').replaceAll('fromJSON(needs.validate.outputs.config).artifact.component', site)
    groups.add(group)
  }
  assert.equal(groups.size, 2)
  assert.equal(downloads.size, 2, 'Repeated actions shared an artifact download directory')
})

test('Cloudflare Pages uploads the verified static example with its source SHA', (t) => {
  const project = fixture(t)
  const runnerTemp = mkdtempSync(join(tmpdir(), 'xova-pages-runner-'))
  t.after(() => rmSync(runnerTemp, { recursive: true, force: true }))
  cpSync(join(root, 'test/fixtures/docs-only/build.mjs'), join(project.cwd, 'build.mjs'))
  const config = scenario('docs-only', '.github/xova-cloudflare-pages.json')
  project.write('.github/xova.json', config)
  const sha = project.commit('docs: prepare Pages site')
  const selected = composite('prepare', project.cwd, { 'task': 'deploy', 'expected-sha': sha })
  assert.equal(selected.status, 0, selected.logs)
  const { artifact: docs } = JSON.parse(selected.outputs.ctx).config
  let artifact: string | undefined
  const build = () => {
    const result = check(project, { task: 'artifact' }, (uses, inputs) => {
      if (uses.startsWith('actions/upload-artifact@'))
        artifact = inputs.path
      return {}
    })
    assert.equal(result.status, 0, result.logs)
    return result.outputs['artifact-id']
  }
  project.write('bin/npx', `#!${process.execPath}
require('node:fs').writeFileSync(process.env.RECORD, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }))
`)
  chmodSync(join(project.cwd, 'bin/npx'), 0o755)
  const record = join(project.cwd, 'upload.json')
  const inputs = {
    ...docs,
    'expected-sha': sha,
    'artifact-id': build(),
    'api-token': 'fixture',
    'account-id': 'fixture',
  }
  const deploy = (overrides = {}) => composite('deploy-cloudflare-pages', project.cwd, {
    ...inputs,
    ...overrides,
  }, {
    RUNNER_TEMP: runnerTemp,
    PATH: `${join(project.cwd, 'bin')}:${process.env.PATH}`,
    RECORD: record,
  }, (uses, download) => {
    assert.match(uses, /^actions\/download-artifact@/)
    assert.equal(download['artifact-ids'], inputs['artifact-id'])
    return { 'download-path': artifact }
  })
  const result = deploy()
  assert.equal(result.status, 0, result.logs)
  assert.ok(artifact)
  const upload = JSON.parse(readFileSync(record, 'utf8'))
  assert.deepEqual(upload.args, [
    '--yes',
    `wrangler@${wranglerVersion}`,
    'pages',
    'deploy',
    join(artifact, 'payload'),
    `--project-name=${docs['project-name']}`,
    `--commit-hash=${sha}`,
  ])
  const gitProbe = runStep('git rev-parse --is-inside-work-tree', upload.cwd)
  assert.equal(gitProbe.status, 128, `Wrangler must run outside Git: ${upload.cwd}\n${output(gitProbe)}`)
  for (const file of ['index.html', '.well-known/security.txt'])
    assert.deepEqual(readFileSync(join(upload.args[4], file)), readFileSync(join(project.cwd, docs['output-directory'], file)))
  rmSync(record)
  for (const overrides of [
    {
      'expected-sha': 'a'.repeat(40),
    },
    { component: 'other-site' },
  ])
    assert.notEqual(deploy(overrides).status, 0)
  assert.ok(artifact)
  writeFileSync(join(artifact, 'payload/index.html'), 'changed')
  assert.notEqual(deploy().status, 0)
  for (const entry of ['_worker.js', '_worker.js/index.js']) {
    project.write(join(docs['output-directory'], entry), 'export default {}')
    inputs['artifact-id'] = build()
    const rejected = deploy()
    assert.notEqual(rejected.status, 0)
    assert.match(rejected.logs, /root _worker\.js file or directory/)
    rmSync(join(project.cwd, docs['output-directory'], '_worker.js'), { recursive: true })
  }
  assert.equal(existsSync(record), false)
})

test('RSP consumer verification installs a packed package with a cold npm cache', async (t) => {
  const project = fixture(t)
  const home = join(project.cwd, 'home')
  mkdirSync(home)
  const tools = join(project.cwd, 'tools')
  mkdirSync(tools)
  symlinkSync('/bin/bash', join(tools, 'bash'))
  const packEnv = {
    PATH: process.env.PATH,
    HOME: home,
    CI: 'true',
    npm_config_userconfig: '/dev/null',
    npm_config_cache: join(project.cwd, 'packing-cache'),
  }
  function pack(directory: string, manifest: object, source: string) {
    project.write(`${directory}/package.json`, manifest)
    project.write(`${directory}/index.js`, source)
    const [result] = JSON.parse(execFileSync('npm', [
      'pack',
      '--ignore-scripts',
      '--json',
      '--pack-destination',
      project.cwd,
    ], {
      cwd: join(project.cwd, directory),
      encoding: 'utf8',
      env: packEnv,
    }))
    return join(project.cwd, result.filename)
  }
  const dependency = pack('dependency', { name: 'xova-cold-cache-dependency', version: '1.0.0' }, 'module.exports = \'cold-cache-installed\'\n')
  let requests = 0
  const server = createServer((request, response) => {
    if (request.url !== '/dependency.tgz') {
      response.writeHead(404).end()
      return
    }
    requests++
    response.writeHead(200, { 'content-type': 'application/octet-stream' })
    response.end(readFileSync(dependency))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error
    ? reject(error)
    : resolve())))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const registry = `http://127.0.0.1:${address.port}`
  const tarball = pack('package-to-install', {
    name: 'xova-rsp-install-fixture',
    version: '1.0.0',
    dependencies: { 'xova-cold-cache-dependency': `${registry}/dependency.tgz` },
  }, 'module.exports = require(\'xova-cold-cache-dependency\')\n')
  project.write('package.json', {
    name: 'xova-rsp-check-fixture',
    version: '1.0.0',
    private: true,
    scripts: { 'test:pack': 'node verify-clean-install.mjs' },
  })
  project.write('verify-clean-install.mjs', [
    'import assert from \'node:assert/strict\'',
    'import { spawnSync } from \'node:child_process\'',
    'import { mkdirSync, writeFileSync } from \'node:fs\'',
    'import { createRequire } from \'node:module\'',
    'import { join } from \'node:path\'',
    'const consumer = join(process.cwd(), \'clean-consumer\')',
    'mkdirSync(consumer)',
    'writeFileSync(join(consumer, \'package.json\'), JSON.stringify({name:\'consumer\',version:\'1.0.0\',private:true}))',
    'const allowNetwork = process.env.RSP_INSTALL_ALLOW_NETWORK === \'1\'',
    'const env = {PATH:process.env.PATH, HOME:process.env.FIXTURE_HOME, CI:\'true\', npm_config_userconfig:\'/dev/null\', npm_config_registry:process.env.FIXTURE_REGISTRY, npm_config_cache:join(process.cwd(),\'.cache/rsp-package-install\')}',
    'const result = spawnSync(\'npm\', [\'install\',\'--ignore-scripts\',\'--no-audit\',\'--no-fund\',...(allowNetwork ? [] : [\'--offline\']),process.env.FIXTURE_TARBALL], {cwd:consumer,env,stdio:\'inherit\'})',
    'if (result.status !== 0) process.exit(result.status || 1)',
    'const require = createRequire(join(consumer, \'package.json\'))',
    'assert.equal(require(\'xova-rsp-install-fixture\'), \'cold-cache-installed\')',
    'writeFileSync(\'check-passed\', String(allowNetwork))',
  ].join('\n'))
  const config = parseProjectConfig(JSON.parse(readFileSync(join(root, 'test/fixtures/cold-install/xova.json'), 'utf8')), 'publish')
  const command = config.npm['tarball-verify-command']
  const result = await new Promise<{ status: number | null, logs: string }>((resolve, reject) => {
    const child = spawn('bash', ['-e', '-o', 'pipefail', '-c', command], {
      cwd: project.cwd,
      timeout: 20000,
      env: {
        PATH: `${tools}:${process.env.PATH}`,
        HOME: home,
        CI: 'true',
        npm_config_userconfig: '/dev/null',
        RSP_INSTALL_ALLOW_NETWORK: '',
        FIXTURE_HOME: home,
        FIXTURE_REGISTRY: registry,
        FIXTURE_TARBALL: tarball,
      },
    })
    let logs = ''
    child.stdout.on('data', (data) => {
      logs += data
    })
    child.stderr.on('data', (data) => {
      logs += data
    })
    child.on('error', reject)
    child.on('close', status => resolve({ status, logs }))
  })
  assert.equal(result.status, 0, result.logs)
  assert.equal(readFileSync(join(project.cwd, 'check-passed'), 'utf8'), 'true')
  assert.ok(requests > 0, 'The cold cache did not fetch the local dependency tarball')
})
