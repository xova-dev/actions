// Public configuration cases; task requirements evolve independently of migration evidence.
export const tasks = [
  'code',
  'artifact',
  'publish',
  'deploy',
]
interface ConfigFixture extends Record<string, unknown> {
  setup: Record<string, unknown>
  checks: Record<string, unknown>
  npm: Record<string, unknown>
  artifact: Record<string, unknown>
}
export function sampleConfig(): ConfigFixture {
  return {
    schemaVersion: 1,
    setup: {},
    docs: { paths: [] },
    checks: { full: 'npm test' },
    npm: { 'verify-command': 'npm run build' },
    artifact: {
      'provider': 'github-pages',
      'check-command': 'npm test',
      'build-command': 'npm run docs:build',
      'output-directory': 'site',
    },
  }
}

const text = (value: unknown): value is string => typeof value === 'string' && /^[^\r\n\0]*$/.test(value)
const command = (value: unknown) => text(value) && /\S/.test(value)

export function projectCases() {
  const cases: { name: string, input: unknown, task: string, valid: boolean }[] = []
  function add(name: string, input: unknown, accepted: (task: string) => boolean = () => true) {
    for (const task of tasks) {
      cases.push({
        name: `${name} / ${task}`,
        input: structuredClone(input),
        task,
        valid: accepted(task),
      })
    }
  }
  add('complete configuration with defaults', sampleConfig())
  const matrix = {
    command: 'npm test',
    include: [
      { 'os': 'ubuntu-latest', 'node-version': '24' },
    ],
  }
  add('matrix alone', {
    ...sampleConfig(),
    checks: { matrix },
  })
  add('base check and matrix', {
    ...sampleConfig(),
    checks: { full: 'npm run lint', matrix },
  })
  for (const cache of [
    [],
    { npm: [] },
    {
      uv: [''],
    },
    {
      pnpm: ['a\nb'],
    },
    {
      npm: [false],
    },
  ]) {
    for (const checks of [
      { full: 'npm test', cache },
      {
        matrix: { ...matrix, cache },
      },
      {
        matrix: {
          ...matrix,
          include: [
            { ...matrix.include[0], cache },
          ],
        },
      },
    ]) {
      add('malformed check cache', {
        ...sampleConfig(),
        checks,
      }, () => false)
    }
  }
  for (const full of ['', ' ', null]) {
    add('invalid base command with matrix', {
      ...sampleConfig(),
      checks: { full, matrix },
    }, () => false)
  }
  add('docs command alone', {
    ...sampleConfig(),
    checks: { docs: 'npm test' },
  }, () => false)
  add('empty matrix', {
    ...sampleConfig(),
    checks: {
      matrix: { ...matrix, include: [] },
    },
  }, () => false)
  add('unsupported schema version', {
    ...sampleConfig(),
    schemaVersion: 2,
  }, () => false)
  add('minimal configuration', { schemaVersion: 1 }, () => false)
  add('npm only', {
    schemaVersion: 1,
    npm: { 'verify-command': 'npm run build' },
  }, task => task === 'publish')
  for (const release of [
    {},
    {
      assets: ['app.apk', 'app.zip'],
    },
    { 'tag-prefix': '' },
  ])
    add('standalone release', { 'schemaVersion': 1, 'github-release': release }, task => task === 'publish')
  for (const release of [
    [],
    {
      assets: ['../app.apk'],
    },
    {
      assets: ['app.apk', 'app.apk'],
    },
    { 'tag-prefix': 'other@' },
  ]) {
    add('invalid release target', {
      ...sampleConfig(),
      'github-release': release,
    }, () => false)
  }
  add('docs only', { schemaVersion: 1, artifact: sampleConfig().artifact }, task => ['artifact', 'deploy'].includes(task))
  for (const input of [
    null,
    false,
    0,
    '',
    [],
    {},
    'not an object',
  ]) add(`invalid root ${JSON.stringify(input)}`, input, () => false)
  const defaults = sampleConfig()
  defaults.setup = { 'working-directory': 'packages/widget', 'install-command': 'pnpm install --frozen-lockfile' }
  add('documentation inherits setup', defaults)
  for (const section of ['setup', 'checks', 'npm', 'artifact']) {
    const omitted = sampleConfig()
    delete omitted[section]
    add(`omitted ${section}`, omitted, task => section === 'setup' || (section === 'checks' && task !== 'code')
      || (section === 'npm' && task !== 'publish') || (section === 'artifact' && ['code', 'publish'].includes(task)))
    for (const value of [
      null,
      [],
      [1],
      {},
      true,
      0,
      '',
    ]) {
      const input = sampleConfig()
      input[section] = value
      add(`${section} object boundary ${JSON.stringify(value)}`, input, task => value !== null && !Array.isArray(value) && typeof value === 'object'
        && (section === 'setup'
          || (section === 'npm' && task !== 'publish') || (section === 'artifact' && ['code', 'publish'].includes(task))))
    }
  }
  for (const section of [
    '',
    'setup',
    'checks',
    'npm',
    'artifact',
  ]) {
    for (const key of [
      'unexpected',
      '__proto__',
      'constructor',
      'prototype',
      'toString',
    ]) {
      const input = sampleConfig()
      Object.defineProperty(section ? input[section] : input, key, { value: 'unexpected', enumerable: true })
      add(`unknown field ${section}/${key}`, input, () => false)
    }
  }
  const fields: [string, string | string[]][] = [
    ['$schema', 'metadata'],
    ['schemaVersion', 'version'],
    ...['node-version', 'install-command', 'working-directory'].map((key): [string, string] => [`setup.${key}`, 'command']),
    [
      'setup.toolchain',
      ['node', 'mise'],
    ],
    ['checks.full', 'command'],
    ['checks.docs', 'text'],
    ['docs.paths', 'patterns'],
    ['artifact.build-paths', 'patterns'],
    [
      'npm.package-manager',
      ['npm', 'pnpm'],
    ],
    ...['verify-command', 'dist-tag', 'environment'].map((key): [string, string] => [`npm.${key}`, 'command']),
    ...['tag-prefix', 'tarball-verify-command'].map((key): [string, string] => [`npm.${key}`, 'text']),
    [
      'artifact.kind',
      ['static', 'bundle', 'release-assets'],
    ],
    [
      'artifact.provider',
      [
        'none',
        'github-pages',
        'cloudflare-workers',
        'cloudflare-pages',
      ],
    ],
    [
      'artifact.deployment-policy',
      ['always', 'latest-stable'],
    ],
    ...['check-command', 'build-command', 'output-directory'].map((key): [string, string] => [`artifact.${key}`, 'docs-required']),
    ...[
      'working-directory',
      'install-command',
      'component',
      'wrangler-config',
      'worker-name',
      'project-name',
      'deployment-branch',
    ].map((key): [string, string] => [`artifact.${key}`, 'command']),
    ...['environment', 'concurrency-group'].map((key): [string, string] => [`artifact.${key}`, 'text']),
  ]
  const values = [
    null,
    false,
    0,
    1,
    [],
    {},
    '',
    ' ',
    '\t',
    '\n',
    'value',
    '中文',
    'first\nsecond',
    'tail\n',
    'tail\r',
    'tail\r\n',
    '\u0000',
    '\\',
    ['docs/**'],
    [''],
    [null],
    ['\n'],
    ['tail\n'],
  ]
  for (const [path, rule] of fields) {
    for (const value of [
      ...values,
      ...(Array.isArray(rule)
        ? rule
        : []),
    ]) {
      const input = sampleConfig()
      const [section, key] = path.split('.')
      if (key)
        (input[section] as Record<string, unknown>)[key] = value
      else input[section] = value
      if (path === 'artifact.kind' && value === 'bundle') {
        input.artifact.provider = 'cloudflare-workers'
        input.artifact['worker-name'] = 'fixture'
      }
      if (path === 'artifact.provider' && value === 'cloudflare-pages')
        input.artifact['project-name'] = 'handbook'
      add(`${path} = ${JSON.stringify(value)}`, input, (task) => {
        if (path === 'artifact.kind' && value === 'release-assets')
          return task !== 'deploy'
        if (Array.isArray(rule))
          return typeof value === 'string' && rule.includes(value) && !(path === 'artifact.provider' && value === 'none' && task === 'deploy')
        if (rule === 'version')
          return value === 1
        if (rule === 'metadata')
          return typeof value === 'string'
        if (rule === 'patterns')
          return Array.isArray(value) && value.every(command)
        if (rule === 'command')
          return command(value)
        if (rule === 'docs-required')
          return text(value) && (['code', 'publish', 'deploy'].includes(task) || Boolean(value.trim()))
        return text(value)
      })
    }
  }
  for (const provider of ['github-pages', 'cloudflare-workers']) {
    const input = sampleConfig()
    input.artifact.provider = provider
    input.artifact['output-directory'] = ''
    add(`empty build path / ${provider}`, input, task => task !== 'artifact')
  }
  for (const provider of ['pages', 'cloudflare']) {
    const input = sampleConfig()
    input.artifact.provider = provider
    add(`old provider / ${provider}`, input, () => false)
  }
  const pages = sampleConfig()
  pages.artifact.provider = 'cloudflare-pages'
  add('missing project-name', pages, task => task !== 'deploy')
  for (const provider of ['github-pages', 'cloudflare-pages', 'cloudflare-workers']) {
    const input = sampleConfig()
    Object.assign(input.artifact, { provider, 'kind': 'bundle', 'project-name': 'fixture' })
    add(`bundle with unsupported provider or missing Worker name / ${provider}`, input, task => task !== 'deploy')
  }
  return cases
}
