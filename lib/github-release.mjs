import { parse } from '../dist/semver.mjs'
import { git, source } from './git.mjs'
import { repositoryIdentity } from './npm.mjs'

export function releaseNotes(markdown, version) {
  const lines = markdown.replaceAll('\r\n', '\n').split('\n')
  let fence, start, end, depth
  for (const [index, line] of lines.entries()) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (marker) {
      if (!fence) fence = marker[1]
      else if (marker[1].startsWith(fence) && !marker[2].trim()) fence = undefined
      continue
    }
    if (fence) continue
    const heading = /^(#{1,6})\s+(.+)$/.exec(line)
    if (!heading) continue
    const label = /^(?:\[v?([^\]]+)\]\([^)]*\)|v?(\S+))(?:\s+".*")?(?:\s+\([^)]*\))?\s*$/.exec(heading[2])
    const number = label?.[1] || label?.[2]
    if (start !== undefined && end === undefined && (heading[1].length <= depth || parse(number)))
      end = index
    if (number !== version) continue
    if (start !== undefined) throw new Error('Duplicate changelog section for ' + version)
    start = index + 1
    depth = heading[1].length
  }
  const body = start === undefined ? '' : lines.slice(start, end).join('\n').trim()
  if (!body) throw new Error('Missing or empty CHANGELOG.md section for ' + version)
  return body
}

export async function githubRelease(env, request = fetch) {
  source(env)
  const tag = env.RELEASE_TAG
  const pkg = JSON.parse(git('show', 'HEAD:./package.json'))
  const version = parse(pkg.version)
  if (!version || repositoryIdentity(pkg.repository) !== env.GITHUB_REPOSITORY || tag !== env.TAG_PREFIX + pkg.version || env.GITHUB_REF !== 'refs/tags/' + tag
    || env.GITHUB_SHA !== env.EXPECTED_SHA || git('rev-parse', '--verify', `refs/tags/${tag}^{commit}`) !== env.EXPECTED_SHA)
    throw new Error('Tag, native event, package version and published source must match.')
  const body = releaseNotes(git('show', 'HEAD:./CHANGELOG.md'), pkg.version)
  const prerelease = version.prerelease.length > 0
  if (env.RELEASE_MODE === 'check') return { prerelease }
  if (env.RELEASE_MODE !== 'announce' || !env.GH_TOKEN) throw new Error('GitHub Release requires an authorized announcement job.')
  const api = (path, payload) => request(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}/${path}`, {
    method: payload ? 'POST' : 'GET', redirect: 'error',
    headers: { Authorization: `Bearer ${env.GH_TOKEN}`, 'Content-Type': 'application/json' },
    ...(payload && { body: JSON.stringify(payload) }),
  })
  const ref = await api('commits/' + encodeURIComponent('refs/tags/' + tag))
  if (!ref.ok || (await ref.json()).sha !== env.EXPECTED_SHA) throw new Error('Remote release tag no longer matches the published SHA.')
  const existing = await api('releases/tags/' + encodeURIComponent(tag))
  if (existing.ok) {
    const release = await existing.json()
    if (release.draft || release.tag_name !== tag || release.prerelease !== prerelease || release.body !== body)
      throw new Error('Existing GitHub Release differs from the tagged changelog or release type; not overwriting it.')
  } else {
    if (existing.status !== 404) throw new Error('GitHub Release lookup failed: ' + existing.status)
    const created = await api('releases', { tag_name: tag, target_commitish: env.EXPECTED_SHA, name: tag, body, prerelease, make_latest: prerelease ? 'false' : 'legacy' })
    if (!created.ok) throw new Error('GitHub Release creation failed: ' + created.status)
  }
  return { prerelease }
}
