import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { parseProjectConfig } from '../dist/project-config.mjs'
import { root } from './support/helpers.ts'
import { projectCases, sampleConfig, tasks } from './support/project-cases.ts'

const clone = structuredClone

test('configuration preserves the accepted/rejected JSON contract across every task', () => {
  for (const { name, input, task, valid } of projectCases()) {
    if (valid)
      assert.doesNotThrow(() => parseProjectConfig(clone(input), task), name)
    else assert.throws(() => parseProjectConfig(clone(input), task), /project configuration|project setting|configuration is required|deployment provider/i, name)
  }
})

test('missing settings receive the complete defaults while empty strings and null stay distinct', () => {
  assert.deepEqual(parseProjectConfig({
    schemaVersion: 1,
    npm: { 'verify-command': 'npm run build' },
  }, 'publish'), {
    'schemaVersion': 1,
    'setup': {
      'toolchain': 'node',
      'node-version': '24',
      'install-command': 'npm ci',
      'working-directory': '.',
      'cache': { npm: '', pnpm: '', uv: '' },
    },
    'checks': null,
    'docs': { paths: [] },
    'github-release': { 'tag-prefix': 'v', 'assets': null },
    'npm': {
      'package-manager': 'npm',
      'verify-command': 'npm run build',
      'tarball-verify-command': '',
      'tag-prefix': 'v',
      'dist-tag': 'auto',
      'environment': 'npm-publish',
    },
    'artifact': {
      'provider': 'none',
      'check-command': '',
      'build-command': '',
      'output-directory': '',
      'working-directory': '.',
      'install-command': 'npm ci',
      'cache': { npm: '', pnpm: '', uv: '' },
      'environment': '',
      'concurrency-group': '',
      'kind': 'static',
      'component': 'app',
      'wrangler-config': 'wrangler.jsonc',
      'deployment-policy': 'latest-stable',
    },
  })
  const raw = {
    schemaVersion: 1,
    setup: { 'working-directory': 'packages/widget', 'install-command': 'pnpm install --frozen-lockfile' },
    npm: { 'verify-command': 'pnpm build', 'tag-prefix': '' },
  }
  const parsed = parseProjectConfig(clone(raw), 'publish')
  assert.equal(parsed.npm['tag-prefix'], '')
  assert.equal(parsed.artifact['working-directory'], raw.setup['working-directory'])
  assert.equal(parsed.artifact['install-command'], raw.setup['install-command'])
  for (const field of ['working-directory', 'install-command']) {
    assert.throws(() => parseProjectConfig({
      ...raw,
      artifact: { [field]: '' },
    }, 'publish'), /Invalid project configuration/)
    assert.throws(() => parseProjectConfig({
      ...raw,
      artifact: { [field]: null },
    }, 'publish'), /Invalid project configuration/)
  }
  const input = {
    schemaVersion: 1,
    checks: { full: 'npm test' },
  }
  const first = parseProjectConfig(clone(input), 'code')
  first.docs.paths.push('changed')
  first.setup['node-version'] = 'changed'
  const second = parseProjectConfig(clone(input), 'code')
  assert.deepEqual(second.docs.paths, [])
  assert.equal(second.setup['node-version'], '24')
})

test('each task requires only the commands and delivery settings it consumes', () => {
  for (const [input, accepted] of [
    [
      {
        schemaVersion: 1,
        checks: { full: 'npm test' },
        npm: {},
        artifact: { provider: 'github-pages' },
      },
      ['code', 'deploy'],
    ],
    [
      {
        schemaVersion: 1,
        checks: {},
        npm: {},
        artifact: sampleConfig().artifact,
      },
      ['artifact', 'deploy'],
    ],
    [
      {
        schemaVersion: 1,
        checks: { full: 'npm test' },
        artifact: { 'provider': 'cloudflare-workers', 'output-directory': 'site' },
      },
      ['code', 'deploy'],
    ],
    [
      {
        schemaVersion: 1,
        checks: {},
        npm: { 'verify-command': 'npm run build' },
      },
      ['publish'],
    ],
    [
      {
        schemaVersion: 1,
        checks: {},
        npm: {},
        artifact: {
          ...sampleConfig().artifact,
          provider: 'none',
        },
      },
      ['artifact'],
    ],
    [
      {
        schemaVersion: 1,
        checks: {},
        npm: { 'verify-command': 'npm run build' },
        artifact: sampleConfig().artifact,
      },
      ['artifact', 'publish', 'deploy'],
    ],
  ] satisfies [object, string[]][]) {
    for (const task of tasks) {
      if (accepted.includes(task))
        assert.doesNotThrow(() => parseProjectConfig(clone(input), task), task)
      else assert.throws(() => parseProjectConfig(clone(input), task), task)
    }
  }
  for (const [section, key, accepted] of [
    [
      'checks',
      'full',
      ['artifact', 'publish', 'deploy'],
    ],
    [
      'npm',
      'verify-command',
      ['code', 'artifact', 'deploy'],
    ],
    [
      'artifact',
      'check-command',
      ['code', 'publish', 'deploy'],
    ],
    [
      'artifact',
      'build-command',
      ['code', 'publish', 'deploy'],
    ],
    [
      'artifact',
      'output-directory',
      ['code', 'publish', 'deploy'],
    ],
  ] satisfies ['checks' | 'npm' | 'artifact', string, string[]][]) {
    const input = sampleConfig()
    delete input[section][key]
    for (const task of tasks) {
      if (accepted.includes(task))
        assert.doesNotThrow(() => parseProjectConfig(clone(input), task), `${section}.${key} / ${task}`)
      else assert.throws(() => parseProjectConfig(clone(input), task), new RegExp(`Required project setting: ${section}\.${key}`))
    }
  }
  for (const task of tasks) {
    const config = sampleConfig()
    // Irrelevant sections still reject malformed values and unknown fields.
    config.checks.full = ''
    assert.throws(() => parseProjectConfig(clone(config), task), /Invalid project configuration/)
    config.checks = { full: 'npm test' }
    config.npm['verify-command'] = null
    assert.throws(() => parseProjectConfig(clone(config), task), /Invalid project configuration/)
  }
})

test('dependency caches are explicit, strict and inherited or replaced for documentation', () => {
  const input = sampleConfig()
  input.setup.cache = { npm: 'pnpm-lock.yaml', pnpm: 'pnpm-lock.yaml', uv: 'tests/skills/uv.lock' }
  for (const task of tasks) {
    const parsed = parseProjectConfig(clone(input), task)
    assert.deepEqual(parsed.artifact.cache, input.setup.cache)
    parsed.artifact.cache.uv = ''
    assert.equal(parsed.setup.cache.uv, 'tests/skills/uv.lock')
    assert.deepEqual(parseProjectConfig({
      ...clone(input),
      artifact: {
        ...input.artifact,
        cache: { pnpm: 'pnpm-lock.yaml' },
      },
    }, task).artifact.cache, { npm: '', pnpm: 'pnpm-lock.yaml', uv: '' })
    assert.deepEqual(parseProjectConfig({
      ...clone(input),
      artifact: { ...input.artifact, cache: {} },
    }, task).artifact.cache, { npm: '', pnpm: '', uv: '' })
    for (const section of ['setup', 'artifact'] as const) {
      for (const cache of [
        null,
        [],
        ['pnpm-lock.yaml'],
        'pnpm',
        { unknown: 'lock' },
        { npm: false },
        { pnpm: ' ' },
        { uv: 'a\nb' },
      ]) {
        const invalid = clone(input)
        invalid[section].cache = cache
        assert.throws(() => parseProjectConfig(invalid, task), /Invalid project configuration/)
      }
    }
  }
})

test('diagnostics report the setting path without exposing rejected values', () => {
  const secret = 'fixture-sensitive-value'
  for (const input of [
    {
      schemaVersion: 1,
      setup: { toolchain: secret },
    },
    {
      schemaVersion: 1,
      checks: { full: `${secret}\ninvalid` },
    },
    {
      schemaVersion: 1,
      artifact: { provider: secret },
    },
  ]) {
    assert.throws(() => parseProjectConfig(input, 'code'), (error) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /Invalid project configuration at \//)
      assert.ok(!error.message.includes(secret))
      return true
    })
  }
})

test('the shipped example configs validate for their actual tasks', () => {
  for (const [name, tasks] of [
    [
      'downloads',
      ['code', 'artifact', 'publish'],
    ],
    [
      'monorepo',
      [
        'code',
        'artifact',
        'publish',
        'deploy',
      ],
    ],
  ] satisfies [string, string[]][]) {
    const input = JSON.parse(readFileSync(join(root, 'examples', name, '.github/xova.json'), 'utf8'))
    for (const task of tasks) assert.doesNotThrow(() => parseProjectConfig(input, task))
  }
})
