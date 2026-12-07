import type { ParseError } from 'jsonc-parser'
import { Buffer } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, posix, relative, resolve } from 'node:path'
import process from 'node:process'
import { required } from './env.ts'
import { sha, source } from './git.ts'

function child(root: string, target: string) {
  const path = relative(root, target)
  if (!path || path === '..' || path.startsWith('../') || isAbsolute(path))
    throw new Error('Expected a path inside the selected root.')
  return path
}

function digest(directory: string) {
  const hash = createHash('sha256')
  let files = 0
  function visit(path: string, name: string) {
    const stat = lstatSync(path)
    if (stat.isSymbolicLink())
      throw new Error('Deployment artifacts cannot contain symlinks.')
    if (stat.isDirectory()) {
      for (const item of readdirSync(path).sort()) {
        visit(join(path, item), name
          ? `${name}/${item}`
          : item)
      }
    }
    else if (stat.isFile()) {
      const bytes = readFileSync(path)
      hash.update(`${Buffer.byteLength(name)}:${name}:${bytes.length}:`)
      hash.update(bytes)
      files++
    }
    else {
      throw new Error('Deployment artifacts must contain only regular files and directories.')
    }
  }
  if (!lstatSync(directory).isDirectory())
    throw new Error('The site must be a directory.')
  visit(directory, '')
  if (!files)
    throw new Error('The artifact payload is empty.')
  return hash.digest('hex')
}

interface WranglerConfig {
  name?: unknown
  account_id?: unknown
  main?: unknown
  base_dir?: unknown
  extends?: unknown
  build?: { command?: unknown }
  upload_source_maps?: unknown
  compatibility_date?: unknown
  assets?: { directory?: unknown, base_path?: string, html_handling?: unknown, not_found_handling?: unknown }
}
async function parseConfig(bytes: Uint8Array): Promise<WranglerConfig> {
  const { parse } = await import('jsonc-parser')
  const errors: ParseError[] = []
  const config = parse(new TextDecoder().decode(bytes), errors, { allowTrailingComma: true })
  if (errors.length || !config || typeof config !== 'object' || Array.isArray(config))
    throw new Error('Expected a Wrangler JSON or JSONC configuration.')
  return config
}

function bundlePath(root: string, base: string, value: unknown, directory = false) {
  if (typeof value !== 'string' || !value.trim() || isAbsolute(value))
    throw new Error('Bundle paths must be relative.')
  const path = resolve(base, value)
  if (!directory || path !== root)
    child(root, path)
  const stat = lstatSync(path)
  if (!(directory
    ? stat.isDirectory()
    : stat.isFile())) {
    throw new Error('Missing bundle file or directory.')
  }
  return path
}

async function bundleConfig(root: string, selected: string | undefined) {
  const path = bundlePath(root, root, selected)
  if (!/\.jsonc?$/.test(path))
    throw new Error('Select the final Wrangler JSON or JSONC configuration.')
  const config = await parseConfig(readFileSync(path))
  // Wrangler owns bindings and serving options. A prebuilt module deployment
  // cannot select another config, launch a build or read additional input trees.
  for (const field of [
    'extends',
    'env',
    'site',
    'containers',
    'cloudchamber',
    'unsafe',
    'wasm_modules',
    'text_blobs',
    'data_blobs',
    'tsconfig',
    'alias',
    'pages_build_output_dir',
  ]) {
    if (field in config)
      throw new Error(`Unsupported prebuilt Worker configuration field: ${field}`)
  }
  if (config.build?.command !== undefined || config.upload_source_maps)
    throw new Error('Prebuilt Workers cannot run custom builds or collect external source maps.')
  const base = dirname(path)
  const main = bundlePath(root, base, config.main)
  if (!/\.[cm]?js$/.test(main))
    throw new Error('Expected a prebuilt JavaScript Worker entry point.')
  if (config.assets !== undefined) {
    const assets = bundlePath(root, base, config.assets?.directory, true)
    if (!readdirSync(assets, { recursive: true, withFileTypes: true }).some(entry => entry.isFile()))
      throw new Error('Worker assets.directory must contain at least one file. Omit assets for a Worker without static files.')
  }
  if (config.base_dir !== undefined)
    bundlePath(root, base, config.base_dir, true)
  return { path, name: config.name, account: config.account_id }
}

export async function packArtifact(env: NodeJS.ProcessEnv) {
  const identity = source(env)
  if (!env.COMPONENT?.trim())
    throw new Error('A component is required.')
  if (!['static', 'bundle', 'release-assets'].includes(env.ARTIFACT_KIND || ''))
    throw new Error('Unsupported artifact kind.')
  const outputDirectory = resolve(required(env, 'OUTPUT_DIRECTORY'))
  child(realpathSync(process.cwd()), realpathSync(outputDirectory))
  const contentDigest = digest(outputDirectory)
  if (env.ARTIFACT_KIND === 'bundle')
    await bundleConfig(outputDirectory, env.WRANGLER_CONFIG)
  if (!env.GITHUB_REPOSITORY)
    throw new Error('A source repository is required.')
  const directory = mkdtempSync(join(required(env, 'RUNNER_TEMP'), 'xova-artifact-'))
  cpSync(outputDirectory, join(directory, 'payload'), { recursive: true })
  writeFileSync(join(directory, 'source.json'), `${JSON.stringify({
    schemaVersion: 3,
    repository: env.GITHUB_REPOSITORY,
    sha: identity['source-sha'],
    component: env.COMPONENT,
    kind: env.ARTIFACT_KIND,
    digest: contentDigest,
    ...(env.ARTIFACT_KIND === 'bundle' && { config: env.WRANGLER_CONFIG }),
  })}\n`)
  return { ...identity, 'artifact-directory': directory }
}

export function downloadDirectory(env: NodeJS.ProcessEnv) {
  const id = env.ARTIFACT_ID || ''
  const name = env.ARTIFACT_NAME?.trim() || ''
  if (Boolean(id) === Boolean(name) || (id && !/^[1-9]\d*$/.test(id)))
    throw new Error('Supply one artifact ID (a positive integer) or a site artifact name.')
  return {
    path: mkdtempSync(join(required(env, 'RUNNER_TEMP'), 'xova-artifact-download-')),
  }
}

export function validate(env: NodeJS.ProcessEnv) {
  const directory = resolve(required(env, 'ARTIFACT_DIRECTORY'))
  if (lstatSync(directory).isSymbolicLink() || lstatSync(join(directory, 'source.json')).isSymbolicLink())
    throw new Error('Artifact metadata cannot be a symlink.')
  const metadata: Record<string, unknown> = JSON.parse(readFileSync(join(directory, 'source.json'), 'utf8'))
  if (metadata.schemaVersion !== 3)
    throw new Error('Unsupported artifact schema.')
  if (!env.GITHUB_REPOSITORY || metadata.repository !== env.GITHUB_REPOSITORY || metadata.sha !== sha(env.EXPECTED_SHA))
    throw new Error('Artifact repository or source SHA does not match.')
  if (!env.COMPONENT?.trim() || metadata.component !== env.COMPONENT)
    throw new Error('Artifact component does not match.')
  if (!['static', 'bundle', 'release-assets'].includes(env.ARTIFACT_KIND || '') || metadata.kind !== env.ARTIFACT_KIND)
    throw new Error('Artifact kind does not match the target.')
  if (metadata.kind === 'bundle' && metadata.config !== env.WRANGLER_CONFIG)
    throw new Error('Bundle configuration does not match the selected target.')
  const payload = join(directory, 'payload')
  if (metadata.digest !== digest(payload))
    throw new Error('Artifact content does not match its digest.')
  return { 'source-sha': metadata.sha, 'payload-directory': payload }
}

export async function prepareWorker(env: NodeJS.ProcessEnv) {
  const version = readFileSync(new URL('../config/wrangler-version', import.meta.url), 'utf8').trim()
  if (env.ARTIFACT_KIND === 'bundle') {
    if (env.DEPLOY_TARGET !== 'production')
      throw new Error('Worker bundle previews are unsupported.')
    const config = await bundleConfig(required(env, 'PAYLOAD_DIRECTORY'), env.WRANGLER_CONFIG)
    if (!env.WORKER_NAME?.trim() || config.name !== env.WORKER_NAME)
      throw new Error('Bundle Worker name does not match the deployment target.')
    if (config.account !== undefined && config.account !== env.WORKER_ACCOUNT)
      throw new Error('Bundle account does not match the deployment target.')
    return { 'bundle-config': config.path, 'wrangler-version': version }
  }
  const identity = source(env)
  const configPath = env.WRANGLER_CONFIG
  if (!configPath || isAbsolute(configPath))
    throw new Error('Select a relative Wrangler configuration path.')
  const path = child(process.cwd(), resolve(configPath))
  const bytes = execFileSync('git', ['cat-file', 'blob', `${identity['source-sha']}:./${path}`])
  const config = await parseConfig(bytes)
  if (typeof config.assets?.directory !== 'string' || !config.assets.directory.trim())
    throw new Error('Expected a Wrangler JSONC configuration with assets.directory.')
  if (config.main !== undefined || config.build?.command !== undefined || config.extends !== undefined)
    throw new Error('Static deployment requires a standalone configuration without a Worker entry point or custom build.')
  const assets = config.assets.directory
  if (isAbsolute(assets))
    throw new Error('assets.directory must be relative to the Wrangler configuration.')

  let configuration: Buffer | string = bytes
  let command = 'deploy --config site/wrangler.jsonc'
  if (env.DEPLOY_TARGET === 'preview') {
    if (!env.PREVIEW_WORKER?.trim())
      throw new Error('Select a dedicated preview Worker.')
    // Carry only static serving options into the dedicated preview Worker.
    const { directory, base_path, html_handling, not_found_handling } = config.assets
    configuration = JSON.stringify({
      name: env.PREVIEW_WORKER,
      compatibility_date: config.compatibility_date,
      assets: {
        directory,
        base_path,
        html_handling,
        not_found_handling,
      },
      previews: {},
    })
    command = `preview --config site/wrangler.jsonc --name manual --ignore-base-config --tag ${identity['source-sha']}`
  }
  else if (env.DEPLOY_TARGET !== 'production') {
    throw new Error('Cloudflare target must be production or preview.')
  }
  const directory = mkdtempSync(join(required(env, 'RUNNER_TEMP'), 'xova-wrangler-'))
  const site = join(directory, 'site')
  const target = resolve(site, assets)
  child(site, target)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(join(site, 'wrangler.jsonc'), configuration)
  cpSync(required(env, 'PAYLOAD_DIRECTORY'), target, { recursive: true })
  return {
    'deploy-directory': directory,
    'wrangler-command': command,
    'assets-base-path': config.assets.base_path ?? '',
    'wrangler-version': version,
  }
}

export function previewUrl(env: NodeJS.ProcessEnv) {
  const url = new URL(required(env, 'DEPLOYMENT_URL'))
  if (url.protocol !== 'https:')
    throw new Error('Wrangler must return an HTTPS preview deployment URL.')
  url.pathname = posix.join('/', required(env, 'ASSETS_BASE_PATH'), '/')
  return { 'preview-url': url.href }
}
