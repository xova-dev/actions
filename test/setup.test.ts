import type { TestContext } from 'node:test'
import type { Fields } from './support/helpers.ts'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, globSync, mkdirSync, readFileSync, realpathSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fixture } from './support/helpers.ts'
import { composite } from './support/run-composite.ts'

function cached(t: TestContext) {
  const project = fixture(t)
  project.write('pnpm-lock.yaml', 'locked node dependencies\n')
  project.write('tests/skills/uv.lock', 'locked python dependencies\n')
  project.write('bin/uv', '#!/bin/bash\nif [ "$UV_LOOKUP_FAILURE" = 1 ]; then exit 37; fi\ntest "$*" = "cache dir"\nprintf "%s\\n" "$UV_CACHE_DIR"\n')
  chmodSync(join(project.cwd, 'bin/uv'), 0o755)
  const env = {
    PATH: `${join(project.cwd, 'bin')}:${process.env.PATH}`,
    // Isolate the selected fixture cache from a hosting setup's exported cache.
    NPM_CONFIG_CACHE: undefined,
    npm_config_cache: join(project.cwd, 'npm-downloads'),
    UV_CACHE_DIR: join(project.cwd, 'uv-downloads'),
  }
  return { ...project, env }
}

test('enabled caches precede real installation on hits and misses without selecting another runtime', (t) => {
  for (const hit of ['true', 'false']) {
    const project = cached(t)
    const calls: { uses: string, inputs: Fields }[] = []
    const cache = { npm: 'pnpm-lock.yaml', pnpm: 'pnpm-lock.yaml', uv: 'tests/skills/uv.lock' }
    const run = () => composite('setup', project.cwd, {
      'toolchain': 'mise',
      'cache': JSON.stringify(cache),
      'install-command': 'printf "%s" "$NPM_CONFIG_CACHE" > observed-cache',
    }, project.env, (uses, inputs) => {
      assert.equal(existsSync(join(project.cwd, 'observed-cache')), false)
      calls.push({ uses: uses.split('@')[0], inputs })
      return { 'cache-hit': hit }
    })
    const result = run()
    assert.equal(result.status, 0, result.logs)
    assert.equal(readFileSync(join(project.cwd, 'observed-cache'), 'utf8'), project.env.npm_config_cache)
    assert.deepEqual(calls.map(call => call.uses), [
      'jdx/mise-action',
      'actions/cache',
      'actions/cache',
      'actions/cache',
    ])
    assert.equal(calls[1].inputs.path, project.env.npm_config_cache)
    assert.match(calls[2].inputs.key, /-pnpm-[a-f0-9]{64}$/)
    assert.equal(calls.at(-1)!.inputs.path, project.env.UV_CACHE_DIR)
    assert.match(calls.at(-1)!.inputs.key, /^uv-v1-fixture-os-fixture-arch-/)
  }
})

test('disabled caches need no lockfiles or uv and never skip installation', (t) => {
  const project = fixture(t)
  const calls: string[] = []
  const result = composite('setup', project.cwd, { 'install-command': 'touch installed' }, {}, (uses, inputs) => {
    calls.push(uses.split('@')[0])
    assert.equal(inputs['package-manager-cache'], 'false')
    return {}
  })
  assert.equal(result.status, 0, result.logs)
  assert.deepEqual(calls, ['actions/setup-node'])
  assert.ok(existsSync(join(project.cwd, 'installed')))
})

test('all matched inputs affect the cache key and unrelated files do not', (t) => {
  const project = cached(t)
  const cache = JSON.stringify({
    uv: ['tests/**/uv.lock', 'compatibility.json'],
  })
  project.write('compatibility.json', 'first')
  function key() {
    const actions: string[] = []
    let key = ''
    const result = composite('setup', project.cwd, { cache, 'install-command': ':' }, project.env, (uses, inputs) => {
      actions.push(uses.split('@')[0])
      if (uses.startsWith('astral-sh/setup-uv@'))
        assert.equal(inputs['enable-cache'], 'false')
      if (uses.startsWith('actions/cache@'))
        key = inputs.key
    })
    assert.equal(result.status, 0, result.logs)
    assert.deepEqual(actions, ['actions/setup-node', 'astral-sh/setup-uv', 'actions/cache'])
    return key
  }
  const initial = key()
  project.write('README.md', 'updated')
  assert.equal(key(), initial)
  project.write('compatibility.json', 'second')
  const updated = key()
  assert.notEqual(updated, initial)
  project.write('tests/skills/uv.lock', 'updated')
  assert.notEqual(key(), updated)
})

test('automatic pnpm caching requires a local unambiguous lock and an available pnpm', (t) => {
  const project = fixture(t)
  project.write('docs/pnpm-lock.yaml', '')
  project.write('bin/.keep', '')
  const bin = join(project.cwd, 'bin')
  symlinkSync('/bin/bash', join(bin, 'bash'))
  symlinkSync(process.execPath, join(bin, 'node'))
  function selectedCaches() {
    const caches: string[] = []
    const result = composite('setup', project.cwd, { 'cache': 'auto', 'install-command': ':' }, { PATH: bin }, (uses, inputs) => {
      if (uses.startsWith('actions/cache@'))
        caches.push(inputs.path)
      return {}
    })
    assert.equal(result.status, 0, result.logs)
    return caches
  }
  assert.deepEqual(selectedCaches(), [])
  project.write('pnpm-lock.yaml', '')
  assert.deepEqual(selectedCaches(), [])
  project.write('bin/pnpm', '#!/bin/bash\nprintf "/fixture/store\\n"\n')
  chmodSync(join(bin, 'pnpm'), 0o755)
  assert.deepEqual(selectedCaches(), ['/fixture/store'])
  project.write('package-lock.json', '{}')
  assert.deepEqual(selectedCaches(), [])
})

test('a missing uv lockfile or failed cache lookup stops before caching or installation', (t) => {
  for (const failure of ['missing-lock', 'lookup']) {
    const project = cached(t)
    const result = composite('setup', project.cwd, {
      'cache': JSON.stringify({
        uv: failure === 'missing-lock'
          ? 'missing.lock'
          : 'tests/skills/uv.lock',
      }),
      'install-command': 'touch installed',
    }, {
      ...project.env,
      UV_LOOKUP_FAILURE: failure === 'lookup'
        ? '1'
        : '',
    }, (uses) => {
      assert.doesNotMatch(uses, /^actions\/cache@/)
      return {}
    })
    assert.notEqual(result.status, 0)
    assert.equal(existsSync(join(project.cwd, 'installed')), false)
  }
})

test('subproject caches use the install directory and only detected lockfiles are literal', (t) => {
  for (const manager of ['npm', 'pnpm']) {
    const project = fixture(t)
    const subdir = 'packages/[docs]'
    const directory = join(realpathSync(project.cwd), subdir)
    const lock = manager === 'npm'
      ? 'package-lock.json'
      : 'pnpm-lock.yaml'
    const env = { ...process.env, NPM_CONFIG_CACHE: undefined, npm_config_cache: undefined }
    project.write(`${subdir}/package.json`, '{}')
    project.write(`${subdir}/${lock}`, 'first')
    project.write(`packages/d/${lock}`, 'decoy')
    project.write(`${subdir}/.npmrc`, `cache=${directory}/npm-cache\n`)
    project.write(`${subdir}/pnpm-workspace.yaml`, 'storeDir: .pnpm-store\n')
    const cacheDirectory = manager === 'npm'
      ? join(directory, 'npm-cache')
      : execFileSync('pnpm', ['store', 'path', '--silent'], { cwd: directory, env, encoding: 'utf8' }).trim()
    assert.ok(cacheDirectory.startsWith(`${directory}/`))
    mkdirSync(cacheDirectory, { recursive: true })
    function cacheKey(cache: string) {
      const calls: Fields[] = []
      const result = composite('setup', project.cwd, {
        'working-directory': subdir,
        'install-command': ':',
        cache,
      }, env, (uses, inputs) => {
        if (uses.startsWith('actions/cache@'))
          calls.push(inputs)
        return {}
      })
      assert.equal(result.status, 0, result.logs)
      assert.equal(calls.length, 1)
      assert.deepEqual(globSync(calls[0].path), [cacheDirectory])
      if (manager === 'npm')
        assert.equal(result.environment?.NPM_CONFIG_CACHE, cacheDirectory)
      return calls[0].key
    }
    const explicit = JSON.stringify({ [manager]: `packages/*/${lock}` })
    const detectedKey = cacheKey('auto')
    const globKey = cacheKey(explicit)
    project.write(`packages/d/${lock}`, 'updated decoy')
    assert.equal(cacheKey('auto'), detectedKey)
    assert.notEqual(cacheKey(explicit), globKey)
    project.write(`${subdir}/${lock}`, 'changed')
    assert.notEqual(cacheKey('auto'), detectedKey)
  }
})

test('pnpm verification cache restores exactly one file and saves only bounded install results', (t) => {
  for (const [name, cache, before, install, saves] of [
    [
      'cold',
      'auto',
      '',
      'echo verdict >> "$LOG"',
      true,
    ],
    [
      'append',
      '{"pnpm":"docs/pnpm-lock.yaml"}',
      'prior\n',
      'echo verdict >> "$LOG"',
      true,
    ],
    [
      'hit',
      'auto',
      '',
      'test -s "$LOG"',
      false,
    ],
    [
      'replaced',
      'auto',
      'prior\n',
      'echo other > "$LOG"',
      false,
    ],
    [
      'extra records',
      'auto',
      '',
      'printf "one\\ntwo\\n" > "$LOG"',
      false,
    ],
    ['absent', 'auto', '', ':', false],
    [
      'failed install',
      'auto',
      '',
      'echo verdict > "$LOG" && exit 7',
      false,
    ],
    [
      'unsupported pnpm',
      'auto',
      '',
      ':',
      false,
    ],
    ['disabled', '{}', '', ':', false],
  ] satisfies [string, string, string, string, boolean][]) {
    const project = fixture(t)
    project.write('docs/pnpm-lock.yaml', 'locked\n')
    const log = join(project.cwd, '[metadata]', 'lockfile-verified.jsonl')
    project.write('[metadata]/other-file', 'not part of the cache')
    if (before)
      project.write('[metadata]/lockfile-verified.jsonl', before)
    project.write('bin/pnpm', '#!/bin/bash\n[[ "$PWD" == */docs ]] || exit 1\ncase "$*" in\n  "store path --silent") echo /fixture/store ;;\n  "cache path") printf "notice\\n%s\\n" "$PNPM_CACHE_PATH" ;;\n  *) exit 1 ;;\nesac\n')
    chmodSync(join(project.cwd, 'bin/pnpm'), 0o755)
    const transfers: string[] = []
    const result = composite('setup', project.cwd, {
      cache,
      'cache-pnpm-verification': 'true',
      'working-directory': 'docs',
      'install-command': install,
    }, {
      LOG: log,
      PATH: `${join(project.cwd, 'bin')}:${process.env.PATH}`,
      PNPM_CACHE_PATH: name === 'unsupported pnpm'
        ? 'Usage: pnpm cache'
        : join(project.cwd, '[metadata]'),
    }, (uses, inputs) => {
      if (!uses.startsWith('actions/cache/'))
        return {}
      assert.equal(inputs.path, join(project.cwd, '[[]metadata]', 'lockfile-verified.jsonl'), name)
      assert.match(inputs.key, /^pnpm-lockfile-verified-v1-fixture-os-fixture-arch-[a-f0-9]{64}$/)
      assert.equal(inputs['restore-keys'], undefined)
      transfers.push(uses.split('@')[0])
      if (uses.startsWith('actions/cache/restore')) {
        if (name === 'hit')
          project.write('[metadata]/lockfile-verified.jsonl', 'restored\n')
        return {
          'cache-primary-key': inputs.key,
          'cache-hit': name === 'hit'
            ? 'true'
            : '',
        }
      }
      assert.equal(readFileSync(log, 'utf8'), `${before}verdict\n`)
      return {}
    })
    assert.equal(result.status, name === 'failed install'
      ? 7
      : 0, name + result.logs)
    const expected = ['disabled', 'unsupported pnpm'].includes(name)
      ? []
      : ['actions/cache/restore']
    if (saves)
      expected.push('actions/cache/save')
    assert.deepEqual(transfers, expected, name)
  }
})
