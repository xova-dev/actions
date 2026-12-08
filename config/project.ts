import * as v from 'valibot'

const text = v.pipe(v.string(), v.regex(/^[^\r\n\0]*$/))
const command = v.pipe(v.string(), v.regex(/^(?=[\s\S]*\S)[^\r\n\0]*$/))
const cachePath = v.union([
  v.literal(''),
  command,
  v.pipe(v.array(command), v.minLength(1)),
])
const cache = v.strictObject({
  npm: v.optional(cachePath, ''),
  pnpm: v.optional(cachePath, ''),
  uv: v.optional(cachePath, ''),
})
const matrix = v.strictObject({
  command,
  cache: v.optional(cache),
  include: v.pipe(v.array(v.strictObject({
    'os': v.picklist(['ubuntu-latest', 'windows-latest', 'macos-latest']),
    'node-version': command,
    'profile': v.optional(text, ''),
    'cache': v.optional(cache),
  })), v.minLength(1), v.maxLength(256)),
})
const docsCommand = v.optional(text, '')

// Structural input rules are also exported as JSON Schema by pnpm build.
export const projectSchema = v.strictObject({
  '$schema': v.optional(v.string()),
  'schemaVersion': v.literal(1),
  'setup': v.optional(v.strictObject({
    'toolchain': v.optional(v.picklist(['node', 'mise']), 'node'),
    'node-version': v.optional(command, '24'),
    'install-command': v.optional(command, 'npm ci'),
    'working-directory': v.optional(command, '.'),
    'cache': v.optional(cache),
  }), {}),
  'checks': v.optional(v.union([
    v.strictObject({
      full: command,
      matrix: v.optional(matrix),
      docs: docsCommand,
      cache: v.optional(cache),
    }),
    v.strictObject({
      matrix,
      docs: docsCommand,
      cache: v.optional(cache),
    }),
  ])),
  'docs': v.optional(v.strictObject({
    paths: v.optional(v.array(command), []),
  }), {}),
  'npm': v.optional(v.strictObject({
    'package-manager': v.optional(v.picklist(['npm', 'pnpm']), 'npm'),
    'verify-command': v.optional(command),
    'tarball-verify-command': v.optional(text, ''),
    'tag-prefix': v.optional(text, 'v'),
    'dist-tag': v.optional(command, 'auto'),
    'environment': v.optional(command, 'npm-publish'),
  })),
  'github-release': v.optional(v.strictObject({
    'tag-prefix': v.optional(text),
    // eslint-disable-next-line regexp/use-ignore-case, regexp/prefer-w -- Preserve the published JSON Schema pattern, which cannot carry JS flags.
    'assets': v.optional(v.array(v.pipe(v.string(), v.regex(/^[A-Za-z0-9](?:[A-Za-z0-9._+-]*[A-Za-z0-9_-])?$/)))),
  })),
  'artifact': v.optional(v.strictObject({
    'deployment-branch': v.optional(command),
    'build-paths': v.optional(v.array(command)),
    'provider': v.optional(v.picklist([
      'none',
      'github-pages',
      'cloudflare-workers',
      'cloudflare-pages',
    ]), 'none'),
    'check-command': v.optional(text, ''),
    'build-command': v.optional(text, ''),
    'output-directory': v.optional(text, ''),
    'working-directory': v.optional(command),
    'install-command': v.optional(command),
    'cache': v.optional(cache),
    'environment': v.optional(text, ''),
    'concurrency-group': v.optional(text, ''),
    'kind': v.optional(v.picklist(['static', 'bundle', 'release-assets']), 'static'),
    'component': v.optional(command, 'app'),
    'wrangler-config': v.optional(command, 'wrangler.jsonc'),
    'worker-name': v.optional(command),
    'project-name': v.optional(command),
    'deployment-policy': v.optional(v.picklist(['always', 'latest-stable']), 'latest-stable'),
  }), {}),
})

function required(value: Record<string, unknown> | undefined, keys: string[], name: string) {
  for (const key of keys) {
    if (typeof value?.[key] !== 'string' || !value[key].trim())
      throw new Error(`Required project setting: ${name}.${key}`)
  }
}

function validateDeployment(artifact: v.InferOutput<typeof projectSchema>['artifact']) {
  if (artifact.provider === 'none')
    throw new Error('Component delivery requires a deployment provider.')
  if (artifact.kind === 'release-assets')
    throw new Error('Invalid project setting: artifact.kind release-assets cannot be deployed as a site or Worker.')
  if (artifact.provider === 'cloudflare-pages')
    required(artifact, ['project-name'], 'artifact')
  if (artifact.kind === 'bundle') {
    if (artifact.provider !== 'cloudflare-workers')
      throw new Error('Unsupported deployment provider for a Worker bundle.')
    required(artifact, ['worker-name'], 'artifact')
  }
}

export function parseProjectConfig(input: unknown, task: string) {
  if (![
    'ci',
    'tag',
    'code',
    'artifact',
    'publish',
    'deploy',
  ].includes(task)) {
    throw new Error('Invalid project setting: task')
  }
  // Valibot accepts empty arrays as object shapes; JSON object inputs must reject them.
  const raw = input as v.InferInput<typeof projectSchema> | null
  const rows = raw?.checks?.matrix?.include
  const array = [
    ['', input],
    ...Object.entries(input ?? {}),
    ['setup/cache', raw?.setup?.cache],
    ['artifact/cache', raw?.artifact?.cache],
    ['checks/cache', raw?.checks?.cache],
    ['checks/matrix/cache', raw?.checks?.matrix?.cache],
    ...Array.isArray(rows)
      ? rows.map((row, index) => [`checks/matrix/include/${index}/cache`, row?.cache])
      : [],
  ].find(([, value]) => Array.isArray(value))
  if (array)
    throw new Error(`Invalid project configuration at /${array[0]}: expected object`)
  const result = v.safeParse(projectSchema, input)
  if (!result.success) {
    const issue = result.issues[0]
    const path = issue.path?.map(item => String(item.key).replaceAll('~', '~0').replaceAll('/', '~1')).join('/')
    // Default library diagnostics may include input values; report only location/type.
    throw new Error(`Invalid project configuration at /${path || ''}: ${issue.type}`)
  }
  const { setup, checks, docs, npm, artifact } = result.output
  artifact['working-directory'] ??= setup['working-directory']
  artifact['install-command'] ??= setup['install-command']
  if (checks) {
    checks.cache ??= setup.cache
    if (checks.matrix)
      checks.matrix.cache ??= checks.cache
  }
  setup.cache ??= v.parse(cache, {})
  artifact.cache ??= { ...setup.cache }
  if (task === 'artifact' || (task === 'ci' && input && typeof input === 'object' && 'artifact' in input))
    required(artifact, ['check-command', 'build-command', 'output-directory'], 'artifact')
  if (task === 'code' && !checks)
    throw new Error('Required project setting: checks')
  const release = result.output['github-release']
  if (task === 'publish' && !npm && !release)
    throw new Error('npm or github-release configuration is required.')
  if (task === 'publish' && npm)
    required(npm, ['verify-command'], 'npm')
  if (npm && release?.['tag-prefix'] !== undefined && release['tag-prefix'] !== npm['tag-prefix'])
    throw new Error('Invalid project setting: GitHub and npm tag prefixes must match.')
  const assets = release?.assets ?? (npm
    ? null
    : [])
  const githubRelease = { 'tag-prefix': release?.['tag-prefix'] ?? npm?.['tag-prefix'] ?? 'v', assets }
  if (assets && new Set(assets).size !== assets.length)
    throw new Error('Invalid project setting: duplicate GitHub Release asset names.')
  if (task === 'deploy')
    validateDeployment(artifact)
  return {
    'schemaVersion': 1,
    setup,
    'checks': checks || null,
    docs,
    'npm': npm || null,
    'github-release': githubRelease,
    artifact,
  }
}

// Section presence is significant here: the parser also supplies defaults for absent sections.
export function workflowPlan(input: Record<string, unknown>, config: ReturnType<typeof parseProjectConfig>, entry: string, ref?: string, event?: string) {
  const tag = entry === 'tag'
  if (tag && !ref?.startsWith('refs/tags/'))
    throw new Error('The tag workflow requires a native tag ref.')
  const { artifact } = config
  const publish = (tag || entry === 'publish') && Boolean(input.npm || input['github-release'])
  const assets = publish && Boolean(config['github-release'].assets?.length)
  if (assets && (artifact.kind !== 'release-assets' || artifact.provider !== 'none'))
    throw new Error('The tag workflow requires artifact.kind release-assets and provider none for github-release.assets.')
  const branch = artifact['deployment-branch']
  const site = artifact.provider !== 'none'
  const onBranch = Boolean(branch && ref === `refs/heads/${branch}` && !event?.startsWith('pull_request'))
  const deploy = entry === 'deploy' || (site && (tag
    ? publish && !branch
    : onBranch))
  const build = Boolean(input.artifact) && (!tag || assets || deploy || (!publish && !branch))
  if (tag && config.npm)
    required(config.npm, ['verify-command'], 'npm')
  if (deploy && (tag || entry === 'ci'))
    validateDeployment(artifact)
  if (tag && build)
    required(artifact, ['check-command', 'build-command', 'output-directory'], 'artifact')
  return {
    code: Boolean(input.checks),
    build,
    publish,
    assets,
    deploy,
  }
}
