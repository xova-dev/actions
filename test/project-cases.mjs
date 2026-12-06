// Public configuration cases; task requirements evolve independently of migration evidence.
export const tasks = [
  'code',
  'artifact',
  'publish',
  'deploy',
]
export function sampleConfig() {
  return {
    schemaVersion: 1,
    setup: {},
    code: { 'check-command': 'npm test' },
    npm: { 'verify-command': 'npm run build' },
    artifact: {
      'provider': 'github-pages',
      'check-command': 'npm test',
      'build-command': 'npm run docs:build',
      'output-directory': 'site',
    },
  }
}
const clone = value => JSON.parse(JSON.stringify(value))
const text = value => typeof value === 'string' && /^[^\r\n\0]*$/.test(value)
const command = value => text(value) && /\S/.test(value)

export function projectCases() {
  const cases = []
  function add(name, input, accepted = () => true) {
    for (const task of tasks) {
      cases.push({
        name: `${name} / ${task}`,
        input: clone(input),
        task,
        valid: accepted(task),
      })
    }
  }
  add('complete configuration with defaults', sampleConfig())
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
  for (const section of ['setup', 'code', 'npm', 'artifact']) {
    const omitted = sampleConfig()
    delete omitted[section]
    add(`omitted ${section}`, omitted, task => section === 'setup' || (section === 'code' && task !== 'code')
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
        && (section === 'setup' || (section === 'code' && task !== 'code')
          || (section === 'npm' && task !== 'publish') || (section === 'artifact' && ['code', 'publish'].includes(task))))
    }
  }
  for (const section of ['', 'setup', 'code', 'npm', 'artifact']) {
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
  const fields = [
    ['$schema', 'metadata'],
    ['schemaVersion', 'version'],
    ...['node-version', 'install-command', 'working-directory'].map(key => [`setup.${key}`, 'command']),
    [
      'setup.toolchain',
      ['node', 'mise'],
    ],
    ['code.check-command', 'command'],
    ['code.docs-only-command', 'text'],
    ['code.docs-only-paths', 'patterns'],
    ['artifact.build-paths', 'patterns'],
    [
      'npm.package-manager',
      ['npm', 'pnpm'],
    ],
    ...['verify-command', 'dist-tag', 'environment'].map(key => [`npm.${key}`, 'command']),
    ...['tag-prefix', 'tarball-verify-command'].map(key => [`npm.${key}`, 'text']),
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
    ...['check-command', 'build-command', 'output-directory'].map(key => [`artifact.${key}`, 'docs-required']),
    ...[
      'working-directory',
      'install-command',
      'component',
      'wrangler-config',
      'worker-name',
      'project-name',
      'deployment-branch',
    ].map(key => [`artifact.${key}`, 'command']),
    ...['environment', 'concurrency-group'].map(key => [`artifact.${key}`, 'text']),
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
      ;(key ? input[section] : input)[key || section] = value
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
          return rule.includes(value) && !(path === 'artifact.provider' && value === 'none' && task === 'deploy')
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
