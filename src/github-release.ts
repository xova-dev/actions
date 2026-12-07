import { createHash } from 'node:crypto'
import { lstatSync, openAsBlob } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'semver'
import { required } from './env.ts'
import { git, source } from './git.ts'

export function releaseNotes(markdown: string, version: string) {
  const lines = markdown.replaceAll('\r\n', '\n').split('\n')
  let fence: string | undefined
  let start: number | undefined
  let end: number | undefined
  let depth = 0
  for (const [index, line] of lines.entries()) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (marker) {
      if (!fence)
        fence = marker[1]
      else if (marker[1].startsWith(fence) && !line.slice(marker[0].length).trim())
        fence = undefined
      continue
    }
    if (fence)
      continue
    const heading = /^(#{1,6})\s(.+)$/.exec(line)
    if (!heading)
      continue
    const label = /^(?:\[v?([^\]]+)\]\([^)]*\)|v?(\S+))(?:\s+".*")?(?:\s+\([^)]*\))?\s*$/.exec(heading[2].trimStart())
    const number = label?.[1] || label?.[2]
    if (start !== undefined && end === undefined && (heading[1].length <= depth || (number && parse(number))))
      end = index
    if (number !== version)
      continue
    if (start !== undefined)
      throw new Error(`Duplicate changelog section for ${version}`)
    start = index + 1
    depth = heading[1].length
  }
  const body = start === undefined
    ? ''
    : lines.slice(start, end).join('\n').trim()
  if (!body)
    throw new Error(`Missing or empty CHANGELOG.md section for ${version}`)
  return body
}

function taggedRelease(env: NodeJS.ProcessEnv) {
  source(env)
  const tag = required(env, 'RELEASE_TAG')
  const prefix = required(env, 'TAG_PREFIX')
  const number = tag.slice(prefix.length)
  const version = parse(number)
  if (!tag.startsWith(prefix) || !version || number !== version.version + (version.build.length
    ? `+${version.build.join('.')}`
    : '')
  || env.GITHUB_REF !== `refs/tags/${tag}` || env.GITHUB_SHA !== env.EXPECTED_SHA
  || git('rev-parse', '--verify', `refs/tags/${tag}^{commit}`) !== env.EXPECTED_SHA) {
    throw new Error('Tag, native event and selected source must match a version.')
  }
  return {
    tag_name: tag,
    body: releaseNotes(git('show', 'HEAD:./CHANGELOG.md'), number),
    prerelease: version.prerelease.length > 0,
  }
}

export function checkReleaseNotes(env: NodeJS.ProcessEnv) {
  return { prerelease: taggedRelease(env).prerelease }
}

async function localAssets(env: NodeJS.ProcessEnv) {
  const names = JSON.parse(env.RELEASE_ASSETS || '[]')
  if (names === null && !env.PAYLOAD_DIRECTORY)
    return null
  if (!Array.isArray(names) || new Set(names).size !== names.length || Boolean(names.length) !== Boolean(env.PAYLOAD_DIRECTORY))
    throw new Error('Supply a release artifact ID and a distinct list of asset names together.')
  const assets = new Map<string, { file: Awaited<ReturnType<typeof openAsBlob>>, digest: string }>()
  for (const name of names) {
    if (typeof name !== 'string' || !/^[A-Z0-9](?:[\w.+-]*[\w-])?$/i.test(name))
      throw new Error('Expected a release asset filename in the payload root.')
    const path = join(required(env, 'PAYLOAD_DIRECTORY'), name)
    if (!lstatSync(path).isFile())
      throw new Error(`Expected a regular release asset: ${name}`)
    const file = await openAsBlob(path)
    const hash = createHash('sha256')
    for await (const bytes of file.stream()) hash.update(bytes)
    assets.set(name, { file, digest: `sha256:${hash.digest('hex')}` })
  }
  return assets
}

interface Release extends ReturnType<typeof taggedRelease> {
  id: number
  draft: boolean
  target_commitish: string
  name: string
}
interface RemoteAsset {
  id: number
  name: string
  state: string
  size: number
  digest: string | null
}
interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  json?: unknown
  file?: Awaited<ReturnType<typeof openAsBlob>>
  optional?: boolean
}

export async function githubRelease(env: NodeJS.ProcessEnv, request = fetch) {
  const candidate = taggedRelease(env)
  const assets = await localAssets(env)
  if (!env.GH_TOKEN)
    throw new Error('GitHub Release requires an authorized publisher.')
  const repository = `/repos/${env.GITHUB_REPOSITORY}/`
  function api<T>(path: string, options: RequestOptions & { optional: true }): Promise<T | null>
  function api(path: string, options: RequestOptions & { method: 'DELETE' }): Promise<void>
  function api<T>(path: string, options?: RequestOptions): Promise<T>
  async function api<T>(path: string, { method = 'GET', json, file, optional = false }: RequestOptions = {}): Promise<T | null | undefined> {
    const host = file ? 'uploads.github.com' : 'api.github.com'
    const response = await request(`https://${host}${repository}${path}`, {
      method,
      redirect: 'error',
      headers: {
        'Authorization': `Bearer ${env.GH_TOKEN}`,
        'Content-Type': file ? 'application/octet-stream' : 'application/json',
      },
      body: file ?? JSON.stringify(json),
    })
    if (optional && response.status === 404)
      return null
    if (!response.ok)
      throw new Error(`GitHub Release ${method} ${path} failed: ${response.status}`)
    if (method === 'DELETE' && response.status === 204)
      return
    return await response.json() as T
  }
  async function* list<T>(path: string): AsyncGenerator<T> {
    for (let page = 1; ; page++) {
      const entries = await api<T[]>(`${path}?per_page=100&page=${page}`)
      yield* entries
      if (entries.length < 100)
        return
    }
  }
  async function verifyTag() {
    const ref = await api<{ sha: string }>(`commits/${encodeURIComponent(required(env, 'GITHUB_REF'))}`)
    if (ref.sha !== env.EXPECTED_SHA)
      throw new Error('Remote release tag no longer matches the selected SHA.')
  }
  function verifyMetadata(release: Release) {
    if (release.body !== candidate.body || release.tag_name !== candidate.tag_name || release.prerelease !== candidate.prerelease
      || (release.draft && (release.target_commitish !== env.EXPECTED_SHA || release.name !== candidate.tag_name))) {
      throw new Error('Existing GitHub Release differs from the selected candidate; not overwriting it.')
    }
  }
  await verifyTag()
  let release = await api<Release>(`releases/tags/${encodeURIComponent(candidate.tag_name)}`, { optional: true })
  if (!release) {
    // Drafts can be absent from the by-tag endpoint. The authenticated list includes them.
    for await (const entry of list<Release>('releases')) {
      if (entry.tag_name !== candidate.tag_name)
        continue
      if (release)
        throw new Error('Ambiguous releases for the selected tag.')
      release = entry
    }
  }
  if (!release) {
    release = await api<Release>('releases', {
      method: 'POST',
      json: {
        ...candidate,
        name: candidate.tag_name,
        target_commitish: env.EXPECTED_SHA,
        draft: true,
      },
    })
  }
  verifyMetadata(release)
  const path = `releases/${release.id}`
  const draft = release.draft
  async function missingAssets(resume: boolean) {
    const missing = new Map(assets)
    // Existing npm announcements can have attachments managed by the consumer.
    if (!draft && assets === null)
      return missing
    const interrupted = []
    for await (const remote of list<RemoteAsset>(`${path}/assets`)) {
      const local = missing.get(remote.name)
      if (local && remote.state === 'uploaded' && remote.digest === local.digest)
        missing.delete(remote.name)
      else if (local && resume && remote.state === 'starter' && remote.size === 0)
        interrupted.push(remote.id)
      else throw new Error(`Unexpected or conflicting GitHub Release asset: ${remote.name}`)
    }
    for (const id of interrupted) await api(`releases/assets/${id}`, { method: 'DELETE' })
    return missing
  }
  const missing = await missingAssets(release.draft)
  if (!release.draft && missing.size)
    throw new Error('Published GitHub Release is missing requested assets.')
  if (release.draft) {
    for (const [name, asset] of missing) {
      const uploaded = await api<RemoteAsset>(`${path}/assets?name=${encodeURIComponent(name)}`, { method: 'POST', file: asset.file })
      if (uploaded.digest !== asset.digest)
        throw new Error(`Uploaded asset digest differs: ${name}`)
    }
    const current = await api<Release>(path)
    verifyMetadata(current)
    if ((await missingAssets(false)).size)
      throw new Error('Draft release is missing requested assets.')
    await verifyTag()
    if (current.draft) {
      const published = await api<Release>(path, {
        method: 'PATCH',
        json: {
          draft: false,
          make_latest: candidate.prerelease ? 'false' : 'legacy',
        },
      })
      verifyMetadata(published)
      if (published.draft)
        throw new Error('GitHub Release is still a draft.')
    }
  }
  return { 'prerelease': candidate.prerelease, 'source-sha': env.EXPECTED_SHA }
}
