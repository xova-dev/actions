import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, posix, relative, resolve } from 'node:path'
import { sha, source } from './git.mjs'

function child(root, target) {
  const path = relative(root, target)
  if (!path || path === '..' || path.startsWith('../') || isAbsolute(path))
    throw new Error('The site must be a subdirectory of the project.')
  return path
}

function digest(directory) {
  const hash = createHash('sha256')
  let files = 0
  function visit(path, name) {
    const stat = lstatSync(path)
    if (stat.isSymbolicLink()) throw new Error('Documentation artifacts cannot contain symlinks.')
    if (stat.isDirectory()) {
      for (const item of readdirSync(path).sort()) visit(join(path, item), name ? name + '/' + item : item)
    } else if (stat.isFile()) {
      const bytes = readFileSync(path)
      hash.update(Buffer.byteLength(name) + ':' + name + ':' + bytes.length + ':')
      hash.update(bytes)
      files++
    } else throw new Error('Documentation artifacts must contain only regular files and directories.')
  }
  if (!lstatSync(directory).isDirectory()) throw new Error('The site must be a directory.')
  visit(directory, '')
  if (!files) throw new Error('The documentation site is empty.')
  return hash.digest('hex')
}

export function bundle(env) {
  const identity = source(env)
  if (!env.SITE_ID?.trim()) throw new Error('A documentation site ID is required.')
  const site = resolve(env.SITE_DIRECTORY)
  child(realpathSync(process.cwd()), realpathSync(site))
  const siteDigest = digest(site)
  if (!env.GITHUB_REPOSITORY) throw new Error('A source repository is required.')
  const directory = mkdtempSync(join(env.RUNNER_TEMP, 'xova-docs-'))
  cpSync(site, join(directory, 'site'), { recursive: true })
  writeFileSync(join(directory, 'source.json'), JSON.stringify({
    schemaVersion: 2, repository: env.GITHUB_REPOSITORY, sha: identity['source-sha'], siteId: env.SITE_ID, siteDigest,
  }) + '\n')
  return { ...identity, 'artifact-directory': directory }
}

export function downloadDirectory(env) {
  const id = env.ARTIFACT_ID || ''
  const name = env.ARTIFACT_NAME?.trim() || ''
  if (Boolean(id) === Boolean(name) || (id && !/^[1-9][0-9]*$/.test(id)))
    throw new Error('Supply one documentation artifact ID (a positive integer) or a site artifact name.')
  return { path: mkdtempSync(join(env.RUNNER_TEMP, 'xova-docs-download-')) }
}

export function validate(env) {
  const directory = resolve(env.ARTIFACT_DIRECTORY)
  if (lstatSync(directory).isSymbolicLink() || lstatSync(join(directory, 'source.json')).isSymbolicLink())
    throw new Error('Artifact metadata cannot be a symlink.')
  const metadata = JSON.parse(readFileSync(join(directory, 'source.json'), 'utf8'))
  if (metadata.schemaVersion !== 2) throw new Error('Unsupported documentation artifact schema.')
  if (!env.GITHUB_REPOSITORY || metadata.repository !== env.GITHUB_REPOSITORY || metadata.sha !== sha(env.EXPECTED_SHA))
    throw new Error('Documentation artifact repository or source SHA does not match.')
  if (!env.SITE_ID?.trim() || metadata.siteId !== env.SITE_ID)
    throw new Error('Documentation artifact site ID does not match.')
  if (metadata.siteDigest !== digest(join(directory, 'site')))
    throw new Error('Documentation artifact content does not match its digest.')
  return { 'source-sha': metadata.sha }
}

export async function restore(env) {
  source(env)
  const identity = validate(env)
  const configPath = env.WRANGLER_CONFIG
  if (!configPath || isAbsolute(configPath)) throw new Error('Select a relative Wrangler configuration path.')
  const path = child(process.cwd(), resolve(configPath))
  const bytes = execFileSync('git', ['cat-file', 'blob', identity['source-sha'] + ':./' + path])
  const { parse } = await import('../dist/jsonc.mjs')
  const errors = []
  const config = parse(new TextDecoder().decode(bytes), errors, { allowTrailingComma: true })
  if (errors.length || !config || typeof config.assets?.directory !== 'string' || !config.assets.directory.trim())
    throw new Error('Expected a Wrangler JSONC configuration with assets.directory.')
  if (config.main !== undefined || config.build?.command !== undefined || config.extends !== undefined)
    throw new Error('Static deployment requires a standalone configuration without a Worker entry point or custom build.')
  const assets = config.assets.directory
  if (isAbsolute(assets)) throw new Error('assets.directory must be relative to the Wrangler configuration.')

  let configuration = bytes
  let command = 'deploy --config site/wrangler.jsonc'
  if (env.DEPLOY_TARGET === 'preview') {
    if (!env.PREVIEW_WORKER?.trim()) throw new Error('Select a dedicated preview Worker.')
    // Carry only static serving options into the dedicated preview Worker.
    const { directory, base_path, html_handling, not_found_handling } = config.assets
    configuration = JSON.stringify({
      name: env.PREVIEW_WORKER,
      compatibility_date: config.compatibility_date,
      assets: { directory, base_path, html_handling, not_found_handling },
      previews: {},
    })
    command = `preview --config site/wrangler.jsonc --name manual --ignore-base-config --tag ${identity['source-sha']}`
  } else if (env.DEPLOY_TARGET !== 'production') {
    throw new Error('Cloudflare target must be production or preview.')
  }
  const directory = mkdtempSync(join(env.RUNNER_TEMP, 'xova-wrangler-'))
  const site = join(directory, 'site')
  const target = resolve(site, assets)
  child(site, target)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(join(site, 'wrangler.jsonc'), configuration)
  cpSync(join(resolve(env.ARTIFACT_DIRECTORY), 'site'), target, { recursive: true })
  return { 'deploy-directory': directory, 'wrangler-command': command, 'assets-base-path': config.assets.base_path ?? '' }
}

export function previewUrl(env) {
  const url = new URL(env.DEPLOYMENT_URL)
  if (url.protocol !== 'https:') throw new Error('Wrangler must return an HTTPS preview deployment URL.')
  url.pathname = posix.join('/', env.ASSETS_BASE_PATH, '/')
  return { 'preview-url': url.href }
}
