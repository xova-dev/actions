import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { parse } from 'yaml'
import { parseProjectConfig } from '../dist/project-config.mjs'
import { action, actionStep, fixture, linkReleaseIt, output, root, runStep, stubNpmPublication, workflow, wranglerVersion } from './helpers.mjs'
import { check } from './check.mjs'
import { composite } from './composite.mjs'

const example = (directory, file) => parse(readFileSync(join(root, 'examples', directory, file), 'utf8'))

test('standalone consumer hands the verified release files to the publisher by ID', t => {
  const project = fixture(t)
  project.git('rm', 'package.json')
  cpSync(join(root, 'examples/release-assets'), project.cwd, { recursive: true })
  const sha = project.commit('release: source downloads')
  project.git('tag', 'v1.0.0')
  const entry = example('release-assets', 'publish.yml')
  const config = composite('project-config', project.cwd, { task: 'publish', 'expected-sha': sha })
  assert.equal(config.status, 0, config.logs)
  const settings = JSON.parse(config.outputs.config)
  assert.equal(settings.npm, null)
  const checked = composite('check-release-notes', project.cwd, { 'expected-sha': sha, 'release-tag': 'v1.0.0' },
    { GITHUB_SHA: sha, GITHUB_REF: 'refs/tags/v1.0.0' })
  assert.equal(checked.status, 0, checked.logs)
  const build = entry.jobs.build.steps.find(step => step.run)
  const built = runStep(build.run, project.cwd)
  assert.equal(built.status, 0, output(built))
  const inputs = entry.jobs.build.steps.find(step => step.id === 'pack').with
  let directory
  const packed = composite('artifact-pack', project.cwd, { ...inputs, 'expected-sha': sha }, {}, (_, fields) => {
    directory = fields.path
    return { 'artifact-id': '135' }
  })
  assert.equal(packed.status, 0, packed.logs)
  const restore = actionStep('publish-github-release', 'restore')
  assert.equal(restore.uses, '$/actions/artifact-restore')
  const restored = composite('artifact-restore', project.cwd, { kind: restore.with.kind, 'expected-sha': sha, 'artifact-id': '135' }, {}, (_, fields) => {
    assert.equal(fields['artifact-ids'], packed.outputs['artifact-id'])
    return { 'download-path': directory }
  })
  assert.equal(restored.status, 0, restored.logs)
  for (const file of settings['github-release'].assets)
    assert.deepEqual(readFileSync(join(restored.outputs['payload-directory'], file)), readFileSync(join(project.cwd, 'dist', file)))
})

test('package examples publish only on matching tag pushes with separate deployment grants', () => {
  for (const directory of ['matrix', 'rsp', 'npm-package', 'subpackage']) {
    const entry = example(directory, 'publish.yml')
    assert.deepEqual(entry.on, { push: { tags: [directory === 'subpackage' ? 'widget@*' : 'v*'] } })
    const job = entry.jobs.release || entry.jobs.publish
    assert.deepEqual(job.permissions, { contents: 'write', 'id-token': 'write' })
    assert.equal(job.with?.['release-tag'], undefined)
    const tagDefault = workflow('publish').on.workflow_call.inputs['release-tag'].default
    const selectTag = Function('github', 'return (' + tagDefault.slice(3, -2) + ')')
    assert.equal(selectTag({ ref_type: 'tag', ref_name: 'widget@1.2.3' }), 'widget@1.2.3')
    assert.equal(selectTag({ ref_type: 'branch', ref_name: 'main' }), '')
    if (directory === 'matrix' || directory === 'rsp') {
      const deploy = entry.jobs.deploy
      assert.equal(deploy.needs, 'release')
      assert.deepEqual(deploy.with, {
        'source-sha': '${{ needs.release.outputs.source-sha }}', 'artifact-id': '${{ needs.release.outputs.deploy-artifact-id }}',
        'release-tag': '${{ github.ref_name }}',
      })
      assert.equal(deploy.if, "${{ !cancelled() && needs.release.result == 'success' && needs.release.outputs.deployable == 'true' }}")
      const provider = directory === 'matrix' ? 'pages' : 'cloudflare'
      const grants = provider === 'pages' ? { contents: 'read', pages: 'write', 'id-token': 'write' } : { contents: 'read' }
      const deployment = workflow('deploy')
      assert.deepEqual(deploy.permissions, grants)
      assert.deepEqual(deployment.jobs[provider].permissions ?? deployment.permissions ?? deploy.permissions, grants)
    }
  }
})

test('a downloaded toolkit verifies and publishes with bundled semver and no toolkit node_modules', t => {
  const project = fixture(t, '0.2.0')
  const toolkit = join(project.cwd, 'downloaded-toolkit')
  for (const directory of ['actions', 'lib', 'config', 'dist'])
    cpSync(join(root, directory), join(toolkit, directory), { recursive: true })
  linkReleaseIt(project.cwd)
  const env = {
    ...stubNpmPublication(project), XOVA_ACTION_PATH: join(toolkit, 'actions/publish-npm'),
    RELEASE_TAG: 'v0.2.0', NPM_DIST_TAG: 'auto', VERIFY_COMMAND: 'mkdir dist && cp source.js dist/index.js',
    GITHUB_SHA: project.git('rev-parse', 'HEAD'), GITHUB_REF: 'refs/tags/v0.2.0',
  }
  const candidate = runStep(actionStep('publish-npm', 'candidate').run, project.cwd, env)
  assert.equal(candidate.status, 0, output(candidate))
  const result = runStep(actionStep('publish-npm', 'publish').run, project.cwd, {
    ...env, NPM_DIST_TAG: 'latest', EXPECTED_SHA: env.GITHUB_SHA, EXPECTED_VERSION: '0.2.0',
  })
  assert.equal(result.status, 0, output(result))
  assert.equal(existsSync(join(toolkit, 'node_modules')), false)
  assert.equal(existsSync(join(project.cwd, 'publication.json')), true)
})

for (const [directory, packageDirectory, tag] of [
  ['npm-package', '.', 'v1.0.0'], ['subpackage', 'packages/widget', 'widget@2.0.0'],
]) {
  test(directory + ' installs, verifies, builds and packs through the public composite without mise or pnpm', t => {
    const project = fixture(t)
    cpSync(join(root, 'examples', directory), project.cwd, { recursive: true, filter: path => basename(path) !== 'node_modules' })
    const sha = project.commit('feat: independent consumer')
    project.git('tag', tag)
    const document = example(directory, 'publish.yml')
    const resolved = composite('project-config', project.cwd, { task: 'publish', 'expected-sha': sha })
    assert.equal(resolved.status, 0, resolved.logs)
    const config = JSON.parse(resolved.outputs.config)
    assert.equal(document.jobs.publish.uses, 'xova-dev/actions/.github/workflows/publish.yml@v1')
    const install = config.setup['install-command']
    const env = { npm_config_cache: join(project.cwd, '.cache'), npm_config_audit: 'false', npm_config_fund: 'false', npm_config_userconfig: '/dev/null' }
    // Exercise source installation offline; CI separately installs all locked dev tools.
    const installed = runStep(install + ' --omit=dev', join(project.cwd, packageDirectory), env)
    assert.equal(installed.status, 0, output(installed))
    linkReleaseIt(join(project.cwd, packageDirectory))
    const supplied = Object.fromEntries(Object.entries(config.npm).filter(([key]) => key in action('publish-npm').inputs))
    supplied['working-directory'] = config.setup['working-directory']
    supplied['release-tag'] = tag
    const result = composite('publish-npm', project.cwd, supplied, {
      ...env, GITHUB_SHA: sha, GITHUB_REF: 'refs/tags/' + tag, GITHUB_REPOSITORY: 'example/project',
      ...stubNpmPublication(project),
    })
    assert.equal(result.status, 0, result.logs)
    assert.equal(result.outputs['source-sha'], sha)
    const { args: published } = JSON.parse(readFileSync(join(project.cwd, 'publication.json')))
    assert.ok(published.includes('--provenance'))
    assert.ok(published.includes('--ignore-scripts'))
    const built = execFileSync('tar', ['-xOf', published[1], 'package/dist/index.mjs'], { encoding: 'utf8' })
    assert.match(built, directory === 'npm-package' ? /answer = 42/ : /widget = 'ready'/)
    const packed = JSON.parse(execFileSync('tar', ['-xOf', published[1], 'package/package.json'], { encoding: 'utf8' }))
    assert.equal(packed.repository.url, 'git+https://github.com/example/project.git')
    if (directory === 'subpackage') assert.equal(packed.repository.directory, 'packages/widget')
    assert.equal(existsSync(join(project.cwd, 'mise.toml')), false)
    assert.equal(existsSync(join(project.cwd, 'pnpm-lock.yaml')), false)
  })
}

test('a docs-only consumer builds and reaches Pages without package.json, npm publication or a GitHub Release', t => {
  const project = fixture(t)
  rmSync(join(project.cwd, 'package.json'))
  cpSync(join(root, 'examples/docs-only'), project.cwd, { recursive: true })
  const sha = project.commit('docs: independent documentation')
  const document = example('docs-only', 'docs.yml')
  const resolved = composite('project-config', project.cwd, { task: 'artifact', 'expected-sha': sha })
  assert.equal(resolved.status, 0, resolved.logs)
  const docs = JSON.parse(resolved.outputs.config).artifact
  assert.equal(docs['deployment-policy'], 'always')
  assert.equal(docs.environment, 'documentation-live')
  assert.equal(document.jobs.build.uses, 'xova-dev/actions/.github/workflows/check.yml@v1')
  assert.equal(document.jobs.deploy.uses, 'xova-dev/actions/.github/workflows/deploy.yml@v1')
  let artifact
  const build = check(project, { task: 'artifact' }, (uses, inputs) => {
    if (!uses.startsWith('actions/upload-artifact@')) return {}
    assert.equal(inputs['include-hidden-files'], 'true')
    artifact = inputs.path
    return {}
  })
  assert.equal(build.status, 0, build.logs)
  const called = []
  const deploy = composite('deploy-github-pages', project.cwd, { 'expected-sha': build.outputs['source-sha'], 'artifact-id': build.outputs['artifact-id'] }, {}, (uses, inputs) => {
    called.push(uses)
    if (uses.startsWith('actions/download-artifact@')) return { 'download-path': artifact }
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
    'actions/download-artifact', 'actions/upload-pages-artifact', 'actions/deploy-pages',
  ])
  assert.equal(existsSync(join(project.cwd, 'package.json')), false)
  assert.equal('release-tag' in action('deploy-github-pages').inputs, false)
  writeFileSync(join(artifact, 'payload/index.html'), 'changed after upload')
  const rejected = composite('deploy-github-pages', project.cwd, { 'expected-sha': sha, 'artifact-id': build.outputs['artifact-id'] }, {}, uses => {
    assert.match(uses, /^actions\/download-artifact@/, 'Invalid artifact reached Pages')
    return { 'download-path': artifact }
  })
  assert.notEqual(rejected.status, 0)
})

test('two static Workers deploy their own verified sites with isolated Wrangler configurations', t => {
  assert.match(wranglerVersion, /^\d+\.\d+\.\d+$/)
  const project = fixture(t)
  cpSync(join(root, 'examples/multi-site/.github'), join(project.cwd, '.github'), { recursive: true })
  const document = example('multi-site', 'docs.yml')
  const sites = document.jobs.deploy.strategy.matrix.site
  for (const site of sites)
    project.write('sites/' + site + '/wrangler.jsonc', { name: site, assets: { directory: './public' } })
  const sha = project.commit('docs: multiple deployment configurations')
  const groups = new Set()
  const downloads = new Set()
  for (const site of sites) {
    const selected = composite('project-config', project.cwd, { task: 'artifact', 'expected-sha': sha, 'config-file': '.github/xova-' + site + '.json' })
    assert.equal(selected.status, 0, selected.logs)
    const { artifact: docs } = JSON.parse(selected.outputs.config)
    assert.equal(docs['deployment-policy'], 'always')
    assert.equal(docs['component'], site)
    assert.equal(docs.environment, 'docs-' + site)
    const source = docs['output-directory']
    project.write(source + '/index.html', site)
    project.write(source + '/.well-known/identity', site)
    let artifact
    const build = composite('artifact-pack', project.cwd, {
      'expected-sha': sha,
      'output-directory': docs['output-directory'], 'component': site, 'artifact-name': 'docs-' + site,
    }, {}, (uses, inputs) => { artifact = inputs.path; return {} })
    assert.equal(build.status, 0, build.logs)
    let wranglerCalls = 0
    const deploy = composite('deploy-cloudflare-worker', project.cwd, {
      'expected-sha': sha, 'artifact-name': 'docs-' + site, 'component': site, 'wrangler-config': docs['wrangler-config'],
    }, {}, (uses, inputs) => {
      if (uses.startsWith('actions/download-artifact@')) {
        assert.equal(inputs.name, 'docs-' + site)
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
    const group = workflow('deploy').jobs.cloudflare.concurrency.group
      .replaceAll('github.repository', 'fixture/project').replaceAll('fromJSON(needs.validate.outputs.config).artifact.component', site)
    groups.add(group)
  }
  assert.equal(groups.size, 2)
  assert.equal(downloads.size, 2, 'Repeated actions shared an artifact download directory')
})

test('Cloudflare Pages uploads the verified static example with its source SHA', t => {
  const project = fixture(t)
  const runnerTemp = mkdtempSync(join(tmpdir(), 'xova-pages-runner-'))
  t.after(() => rmSync(runnerTemp, { recursive: true, force: true }))
  cpSync(join(root, 'examples/docs-only/build.mjs'), join(project.cwd, 'build.mjs'))
  const config = example('docs-only', '.github/xova-cloudflare-pages.json')
  project.write('.github/xova.json', config)
  const sha = project.commit('docs: prepare Pages site')
  const selected = composite('project-config', project.cwd, { task: 'deploy', 'expected-sha': sha })
  assert.equal(selected.status, 0, selected.logs)
  const { artifact: docs } = JSON.parse(selected.outputs.config)
  let artifact
  const build = () => {
    const result = check(project, { task: 'artifact' }, (uses, inputs) => {
      if (uses.startsWith('actions/upload-artifact@')) artifact = inputs.path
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
  const inputs = { ...docs, 'expected-sha': sha, 'artifact-id': build(), 'api-token': 'fixture', 'account-id': 'fixture' }
  const deploy = (overrides = {}) => composite('deploy-cloudflare-pages', project.cwd, { ...inputs, ...overrides }, {
    RUNNER_TEMP: runnerTemp,
    PATH: join(project.cwd, 'bin') + ':' + process.env.PATH, RECORD: record,
  }, (uses, download) => {
    assert.match(uses, /^actions\/download-artifact@/)
    assert.equal(download['artifact-ids'], inputs['artifact-id'])
    return { 'download-path': artifact }
  })
  const result = deploy()
  assert.equal(result.status, 0, result.logs)
  const upload = JSON.parse(readFileSync(record))
  assert.deepEqual(upload.args, ['--yes', 'wrangler@' + wranglerVersion, 'pages', 'deploy', join(artifact, 'payload'),
    '--project-name=' + docs['project-name'], '--commit-hash=' + sha])
  const gitProbe = runStep('git rev-parse --is-inside-work-tree', upload.cwd)
  assert.equal(gitProbe.status, 128, `Wrangler must run outside Git: ${upload.cwd}\n${output(gitProbe)}`)
  for (const file of ['index.html', '.well-known/security.txt'])
    assert.deepEqual(readFileSync(join(upload.args[4], file)), readFileSync(join(project.cwd, docs['output-directory'], file)))
  rmSync(record)
  for (const overrides of [{ 'expected-sha': 'a'.repeat(40) }, { 'component': 'other-site' }])
    assert.notEqual(deploy(overrides).status, 0)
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

test('RSP consumer verification installs a packed package with a cold npm cache', async t => {
  const project = fixture(t)
  const home = join(project.cwd, 'home')
  mkdirSync(home)
  const tools = join(project.cwd, 'tools')
  mkdirSync(tools)
  symlinkSync('/bin/bash', join(tools, 'bash'))
  const packEnv = {
    PATH: process.env.PATH, HOME: home, CI: 'true',
    npm_config_userconfig: '/dev/null', npm_config_cache: join(project.cwd, 'packing-cache'),
  }
  function pack(directory, manifest, source) {
    project.write(directory + '/package.json', manifest)
    project.write(directory + '/index.js', source)
    const [result] = JSON.parse(execFileSync('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', project.cwd], {
      cwd: join(project.cwd, directory), encoding: 'utf8', env: packEnv,
    }))
    return join(project.cwd, result.filename)
  }
  const dependency = pack('dependency', { name: 'xova-cold-cache-dependency', version: '1.0.0' }, "module.exports = 'cold-cache-installed'\n")
  let requests = 0
  const server = createServer((request, response) => {
    if (request.url !== '/dependency.tgz') { response.writeHead(404).end(); return }
    requests++
    response.writeHead(200, { 'content-type': 'application/octet-stream' })
    response.end(readFileSync(dependency))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())))
  const registry = 'http://127.0.0.1:' + server.address().port
  const tarball = pack('package-to-install', {
    name: 'xova-rsp-install-fixture', version: '1.0.0',
    dependencies: { 'xova-cold-cache-dependency': registry + '/dependency.tgz' },
  }, "module.exports = require('xova-cold-cache-dependency')\n")
  project.write('package.json', { name: 'xova-rsp-check-fixture', version: '1.0.0', private: true, scripts: { 'test:pack': 'node verify-clean-install.mjs' } })
  project.write('verify-clean-install.mjs', [
    "import assert from 'node:assert/strict'",
    "import { spawnSync } from 'node:child_process'",
    "import { mkdirSync, writeFileSync } from 'node:fs'",
    "import { createRequire } from 'node:module'",
    "import { join } from 'node:path'",
    "const consumer = join(process.cwd(), 'clean-consumer')",
    "mkdirSync(consumer)",
    "writeFileSync(join(consumer, 'package.json'), JSON.stringify({name:'consumer',version:'1.0.0',private:true}))",
    "const allowNetwork = process.env.RSP_INSTALL_ALLOW_NETWORK === '1'",
    "const env = {PATH:process.env.PATH, HOME:process.env.FIXTURE_HOME, CI:'true', npm_config_userconfig:'/dev/null', npm_config_registry:process.env.FIXTURE_REGISTRY, npm_config_cache:join(process.cwd(),'.cache/rsp-package-install')}",
    "const result = spawnSync('npm', ['install','--ignore-scripts','--no-audit','--no-fund',...(allowNetwork ? [] : ['--offline']),process.env.FIXTURE_TARBALL], {cwd:consumer,env,stdio:'inherit'})",
    "if (result.status !== 0) process.exit(result.status || 1)",
    "const require = createRequire(join(consumer, 'package.json'))",
    "assert.equal(require('xova-rsp-install-fixture'), 'cold-cache-installed')",
    "writeFileSync('check-passed', String(allowNetwork))",
  ].join('\n'))
  const config = parseProjectConfig(JSON.parse(readFileSync(join(root, 'examples/rsp/xova.json'), 'utf8')), 'publish')
  const command = config.npm['tarball-verify-command']
  const result = await new Promise((resolve, reject) => {
    const child = spawn('bash', ['-e', '-o', 'pipefail', '-c', command], {
      cwd: project.cwd, timeout: 20000,
      env: {
        PATH: tools + ':' + process.env.PATH, HOME: home, CI: 'true', npm_config_userconfig: '/dev/null',
        RSP_INSTALL_ALLOW_NETWORK: '',
        FIXTURE_HOME: home, FIXTURE_REGISTRY: registry, FIXTURE_TARBALL: tarball,
      },
    })
    let logs = ''
    child.stdout.on('data', data => { logs += data })
    child.stderr.on('data', data => { logs += data })
    child.on('error', reject)
    child.on('close', status => resolve({ status, logs }))
  })
  assert.equal(result.status, 0, result.logs)
  assert.equal(readFileSync(join(project.cwd, 'check-passed'), 'utf8'), 'true')
  assert.ok(requests > 0, 'The cold cache did not fetch the local dependency tarball')
})
