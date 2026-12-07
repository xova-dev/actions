import type { TestContext } from 'node:test'
import type { Fields, Fixture, Inputs } from './support/helpers.ts'
import assert from 'node:assert/strict'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fixture, wranglerVersion } from './support/helpers.ts'
import { check } from './support/run-check.ts'
import { composite } from './support/run-composite.ts'

function runner(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'xova-deploy-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

function packageOutput(project: Fixture, inputs: Inputs, directory: string) {
  const result = composite('artifact-pack', project.cwd, {
    'expected-sha': project.git('rev-parse', 'HEAD'),
    'output-directory': 'out',
    ...inputs,
  }, {}, (uses, options) => {
    assert.match(uses, /^actions\/upload-artifact@/)
    cpSync(options.path, directory, { recursive: true })
    return { 'artifact-id': '259' }
  })
  assert.equal(result.status, 0, result.logs)
  return { 'expected-sha': result.outputs['source-sha'], 'artifact-id': result.outputs['artifact-id'] }
}

function download(options: Fields, directory: string) {
  assert.equal(options['artifact-ids'], '259')
  cpSync(directory, options.path, { recursive: true })
  return { 'download-path': options.path }
}

function substituteNpx(directory: string, script: string) {
  const bin = join(directory, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'npx'), `#!/bin/bash\nset -eu\n${script}`)
  chmodSync(join(bin, 'npx'), 0o755)
  return { PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: directory }
}

test('one static artifact ID supplies the same bytes to all three adapters', (t) => {
  const project = fixture(t)
  project.write('wrangler.jsonc', {
    name: 'guide',
    assets: { directory: './public' },
  })
  project.commit('test: configure static Worker')
  project.write('out/index.html', 'shared bytes')
  const temp = runner(t)
  const artifact = join(temp, 'uploaded')
  const selection = packageOutput(project, { component: 'web' }, artifact)
  const env = substituteNpx(temp, `test "$3 $4" = "pages deploy"
cat "$5/index.html" > "$RUNNER_TEMP/pages-body"
echo '{"type":"pages-deploy","url":"https://pages.example.invalid"}' > "$WRANGLER_OUTPUT_FILE_PATH"
`)
  const inputs = {
    ...selection,
    'component': 'web',
    'project-name': 'guide',
    'api-token': 'fixture',
    'account-id': 'fixture',
  }
  const bodies = []
  for (const action of ['deploy-github-pages', 'deploy-cloudflare-worker', 'deploy-cloudflare-pages']) {
    const result = composite(action, project.cwd, inputs, env, (uses, options) => {
      if (uses.startsWith('actions/download-artifact@'))
        return download(options, artifact)
      if (uses.startsWith('actions/upload-pages-artifact@'))
        bodies.push(readFileSync(join(options.path, 'index.html'), 'utf8'))
      if (uses.startsWith('cloudflare/wrangler-action@'))
        bodies.push(readFileSync(join(options.workingDirectory, 'site/public/index.html'), 'utf8'))
      return { 'page_url': 'https://github.example.invalid', 'deployment-url': 'https://worker.example.invalid' }
    })
    assert.equal(result.status, 0, result.logs)
    assert.match(result.outputs.url, /^https:\/\//)
  }
  bodies.push(readFileSync(join(temp, 'pages-body'), 'utf8'))
  assert.deepEqual(bodies, ['shared bytes', 'shared bytes', 'shared bytes'])
})

test('GitHub Pages and Cloudflare Pages download the requested artifact by name', (t) => {
  const project = fixture(t)
  project.write('out/index.html', 'handbook')
  const temp = runner(t)
  const artifact = join(temp, 'uploaded')
  const artifactName = 'docs-handbook'
  const packed = packageOutput(project, { 'artifact-name': artifactName }, artifact)
  const selection = { 'expected-sha': packed['expected-sha'], 'artifact-name': artifactName }
  const env = substituteNpx(temp, 'test "$3 $4" = "pages deploy"')
  for (const [action, inputs] of [
    ['deploy-github-pages', {}],
    [
      'deploy-cloudflare-pages',
      { 'project-name': 'guide', 'api-token': 'fixture', 'account-id': 'fixture' },
    ],
  ] satisfies [string, Inputs][]) {
    const downloads: string[][] = []
    const result = composite(action, project.cwd, {
      ...selection,
      ...inputs,
    }, env, (uses, options) => {
      if (uses.startsWith('actions/deploy-pages@'))
        return { page_url: 'https://pages.example.invalid' }
      if (!uses.startsWith('actions/download-artifact@'))
        return {}
      downloads.push([options.name, options['artifact-ids']])
      return { 'download-path': artifact }
    })
    assert.equal(result.status, 0, `${action}: ${result.logs}`)
    assert.deepEqual(downloads, [
      [artifactName, ''],
    ], action)
  }
})

test('prebuilt Worker modules deploy from a downloaded bundle with no source checkout', (t) => {
  const project = fixture(t)
  const inputs = { 'kind': 'bundle', 'component': 'api', 'wrangler-config': 'server/wrangler.json' }
  project.write('.github/xova.json', {
    schemaVersion: 1,
    setup: { 'install-command': ':' },
    artifact: {
      ...inputs,
      'provider': 'cloudflare-workers',
      'worker-name': 'example-api',
      'check-command': 'node --check server/main.mjs',
      'build-command': 'mkdir out && cp -R server public out/',
      'output-directory': 'out',
    },
  })
  const main = 'import { message } from \'./chunks/message.mjs\'\nexport default {fetch() { return new Response(message) }}\n'
  project.write('server/main.mjs', main)
  project.write('server/chunks/message.mjs', 'export const message = "bundle"\n')
  project.write('public/index.html', 'asset')
  project.write('server/wrangler.json', {
    name: 'example-api',
    account_id: 'fixture',
    main: './main.mjs',
    compatibility_date: '2025-01-01',
    find_additional_modules: true,
    rules: [
      {
        type: 'ESModule',
        globs: ['**/*.mjs'],
      },
    ],
    assets: { directory: '../public' },
  })
  const temp = runner(t)
  const artifact = join(temp, 'uploaded')
  const sha = project.commit('test: build module Worker')
  const built = check(project, { task: 'artifact' }, (uses, options) => {
    if (uses.startsWith('actions/upload-artifact@')) {
      cpSync(options.path, artifact, { recursive: true })
      return { 'artifact-id': '259' }
    }
    return {}
  })
  assert.equal(built.status, 0, built.logs)
  const selection = { 'expected-sha': sha, 'artifact-id': built.outputs['artifact-id'] }
  rmSync(project.cwd, { recursive: true })
  const env = substituteNpx(temp, `test "$1 $2 $3 $4 $5" = "--yes wrangler@${wranglerVersion} deploy --no-bundle --config"
test -f "$(dirname "$6")/chunks/message.mjs"
test -f "$(dirname "$6")/../public/index.html"
test ! -e .git
if [[ -n "\${XOVA_TEST_WRANGLER:-}" ]]; then
  node "$XOVA_TEST_WRANGLER" "$3" "$4" "$5" "$6" --dry-run --outdir "$RUNNER_TEMP/emitted"
fi
touch "$RUNNER_TEMP/called"
`)
  const target = {
    ...selection,
    ...inputs,
    'worker-name': 'example-api',
    'api-token': 'fixture',
    'account-id': 'fixture',
  }
  const deploy = (action: string, changes: Inputs = {}) => composite(action, temp, {
    ...target,
    ...changes,
  }, env, (uses, options) => {
    assert.match(uses, /^actions\/download-artifact@/)
    return download(options, artifact)
  })
  for (const changes of [
    { kind: 'static' },
    { component: 'web' },
    { 'worker-name': 'another-worker' },
    { 'account-id': 'other' },
    { target: 'preview' },
    { 'wrangler-config': 'another.json' },
  ])
    assert.notEqual(deploy('deploy-cloudflare-worker', changes).status, 0)
  for (const action of ['deploy-github-pages', 'deploy-cloudflare-pages']) assert.notEqual(deploy(action, {}).status, 0)
  assert.equal(existsSync(join(temp, 'called')), false)
  const result = deploy('deploy-cloudflare-worker', {})
  assert.equal(result.status, 0, result.logs)
  assert.equal(existsSync(join(temp, 'called')), true)
  if (process.env.XOVA_TEST_WRANGLER) {
    assert.equal(readFileSync(join(temp, 'emitted/main.mjs'), 'utf8'), main)
    assert.equal(readFileSync(join(temp, 'emitted/chunks/message.mjs'), 'utf8'), 'export const message = "bundle"\n')
  }
  writeFileSync(join(artifact, 'payload/server/chunks/message.mjs'), 'changed')
  assert.match(deploy('deploy-cloudflare-worker', {}).logs, /digest/)
})

test('bundle packaging requires files only when an assets directory is declared', (t) => {
  const project = fixture(t)
  const inputs = { 'kind': 'bundle', 'wrangler-config': 'server/wrangler.json' }
  const config = { main: './main.mjs', name: 'api' }
  project.write('out/server/main.mjs', 'export default {}')
  project.write('out/server/wrangler.json', config)
  const temp = runner(t)
  packageOutput(project, inputs, join(temp, 'api-only'))

  project.write('out/server/wrangler.json', {
    ...config,
    assets: { directory: '../public' },
  })
  for (const directory of ['out/public', 'out/public/nested/empty']) {
    mkdirSync(join(project.cwd, directory), { recursive: true })
    const rejected = composite('artifact-pack', project.cwd, {
      ...inputs,
      'expected-sha': project.git('rev-parse', 'HEAD'),
      'output-directory': 'out',
    }, {}, () => assert.fail('Empty assets directory reached upload'))
    assert.notEqual(rejected.status, 0)
    assert.match(rejected.logs, /assets\.directory must contain at least one file/)
  }
  project.write('out/public/.well-known/security.txt', 'Contact: mailto:security@example.invalid')
  packageOutput(project, inputs, join(temp, 'with-assets'))
})

test('bundle packaging rejects custom build steps and references outside its output', (t) => {
  const project = fixture(t)
  project.write('out/server/main.mjs', 'export default {}')
  for (const fields of [
    {
      build: { command: 'exit 1' },
    },
    { extends: '../../extra.json' },
    { main: '../../source.js' },
    {
      assets: { directory: '../..' },
    },
    { base_dir: '../..' },
    { main: 'missing.mjs' },
  ]) {
    project.write('out/server/wrangler.jsonc', { main: './main.mjs', ...fields })
    const result = composite('artifact-pack', project.cwd, {
      'expected-sha': project.git('rev-parse', 'HEAD'),
      'kind': 'bundle',
      'output-directory': 'out',
      'wrangler-config': 'server/wrangler.jsonc',
    }, {}, () => assert.fail('Invalid bundle reached upload'))
    assert.notEqual(result.status, 0)
  }
})
