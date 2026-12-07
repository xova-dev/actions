import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, renameSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { parse, validRange } from 'semver'
import { required } from './env.ts'
import { assertClean, git } from './git.ts'

interface Manifest {
  name: string
  version: string
  private?: boolean
  repository?: string | { url?: string }
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
}
const manifest = (): Manifest => JSON.parse(readFileSync('package.json', 'utf8'))
const digest = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')

export function repositoryIdentity(repository: Manifest['repository']) {
  let value = typeof repository === 'string'
    ? repository
    : repository?.url
  if (typeof value !== 'string')
    return null
  value = value.replace(/^github:/, '')
  if (/^[\w.-]+\/[\w.-]+$/.test(value))
    return value.replace(/\.git$/, '')
  value = value.replace(/^git@github\.com:/, 'ssh://git@github.com/').replace(/^git\+/, '')
  try {
    const url = new URL(value)
    if (!['https:', 'http:', 'git:', 'ssh:'].includes(url.protocol)
      || url.hostname !== 'github.com' || url.port || url.password
      || (url.username && url.username !== 'git') || url.search || url.hash) {
      return null
    }
    const path = url.pathname.replace(/^\//, '').replace(/\/$/, '').replace(/\.git$/, '')
    return /^[\w.-]+\/[\w.-]+$/.test(path)
      ? path
      : null
  }
  catch {
    return null
  }
}

export function candidate(env: NodeJS.ProcessEnv) {
  assertClean()
  const pkg = manifest()
  const manager = env.PACKAGE_MANAGER || 'npm'
  if (!['npm', 'pnpm'].includes(manager))
    throw new Error('package-manager must be npm or pnpm; install the selected tool before invoking the action.')
  const dependencies = [
    'dependencies',
    'devDependencies',
    'peerDependencies',
    'optionalDependencies',
  ] as const
  const specifications = dependencies.flatMap(key => Object.values(pkg[key] || {}))
  if (manager === 'npm' && specifications.some(value => /^(?:catalog|workspace):/.test(value)))
    throw new Error('npm pack does not resolve catalog:/workspace: dependencies. Select package-manager=pnpm for pnpm packages.')
  if (!pkg.name || pkg.private || typeof pkg.version !== 'string')
    throw new Error('A named, non-private package with a version is required.')
  const version = parse(pkg.version)
  if (!version || pkg.version !== version.version + (version.build.length
    ? `+${version.build.join('.')}`
    : '')) {
    throw new Error('package.json version must be a canonical SemVer, including any prerelease or build metadata.')
  }
  if (!env.GITHUB_REPOSITORY || repositoryIdentity(pkg.repository) !== env.GITHUB_REPOSITORY)
    throw new Error('package.json repository must identify GITHUB_REPOSITORY on github.com with matching owner/name case for npm provenance.')
  if (!env.VERIFY_COMMAND?.trim())
    throw new Error('Candidate verification cannot be empty.')
  const prefix = env.TAG_PREFIX ?? 'v'
  if (env.RELEASE_TAG !== prefix + pkg.version)
    throw new Error('Release tag must match the tag prefix and package.json version.')
  const sha = git('rev-parse', 'HEAD')
  if (env.EXPECTED_SHA && env.EXPECTED_SHA !== sha)
    throw new Error('The tag moved away from the previously checked candidate.')
  if (git('rev-parse', '--verify', `refs/tags/${env.RELEASE_TAG}^{commit}`) !== sha)
    throw new Error('Checkout must be the tagged candidate.')
  if (env.GITHUB_SHA !== sha || env.GITHUB_REF !== `refs/tags/${env.RELEASE_TAG}`)
    throw new Error('Publication must run at the release tag with matching GITHUB_SHA. Dispatch with --ref <release-tag>.')
  if (env.EXPECTED_VERSION && env.EXPECTED_VERSION !== pkg.version)
    throw new Error('Verification changed the package version.')
  const prerelease = version.prerelease.length > 0
  const tag = env.NPM_DIST_TAG === 'auto'
    ? (prerelease ? 'next' : 'latest')
    : env.NPM_DIST_TAG
  if (!tag || !/^[a-z][\w.-]*$/i.test(tag) || validRange(tag) || (prerelease && tag === 'latest'))
    throw new Error('Invalid npm dist-tag, or prerelease promotion to latest.')
  const dryRun = execFileSync('npm', [
    'config',
    'get',
    'dry-run',
    '--workspaces=false',
  ], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
  if (dryRun !== 'false')
    throw new Error('npm dry-run must be disabled for publication. Use the preparation preview for dry runs.')
  return { 'source-sha': sha, 'version': pkg.version, 'dist-tag': tag }
}

export function pack(env: NodeJS.ProcessEnv) {
  candidate(env)
  const destination = required(env, 'TARBALL')
  const directory = dirname(destination)
  const manager = env.PACKAGE_MANAGER || 'npm'
  const result: { filename?: string } | { filename?: string }[] = JSON.parse(execFileSync(manager, [
    'pack',
    manager === 'pnpm'
      ? '--config.ignore-scripts=true'
      : '--ignore-scripts',
    '--json',
    '--pack-destination',
    directory,
  ], { encoding: 'utf8' }))
  const [info, ...extra] = Array.isArray(result)
    ? result
    : [result]
  const pkg = manifest()
  const tarball = info?.filename && resolve(directory, info.filename)
  if (!info || extra.length || !tarball || dirname(tarball) !== directory)
    throw new Error('Packed package identity does not match the candidate.')
  const packed: Manifest = JSON.parse(execFileSync('tar', ['-xOf', tarball, 'package/package.json'], { encoding: 'utf8' }))
  // pnpm drops build metadata while packing; npm drops it in registry metadata.
  const version = parse(pkg.version)
  if (!version || packed.name !== pkg.name || (packed.version !== pkg.version && packed.version !== version.version) || packed.private
    || repositoryIdentity(packed.repository) !== env.GITHUB_REPOSITORY) {
    throw new Error('Packed package name, version, visibility or repository does not match the candidate.')
  }
  assertClean()
  renameSync(tarball, destination)
  return digest(destination)
}

export function verifyPackedCandidate(env: NodeJS.ProcessEnv, expectedDigest: string) {
  candidate(env)
  if (!expectedDigest || digest(required(env, 'TARBALL')) !== expectedDigest)
    throw new Error('Package verification changed the tarball. Publish only the originally packed bytes.')
}
