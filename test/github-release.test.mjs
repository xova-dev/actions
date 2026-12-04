import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { parseProjectConfig } from '../dist/project-config.mjs'
import { checkReleaseNotes, githubRelease, releaseNotes } from '../lib/github-release.mjs'
import { fixture } from './helpers.mjs'

test('announces exactly the tagged version notes, including migration examples', () => {
  const notes = '### 1.0.0 consumers\n\n```md\n## 1.0.0\n```\n\n- Keep this instruction.'
  const changelog = `# Changelog\n## [2.0.0](compare) "Autumn" (2026-11-28)\n\n${notes}\n\n## v1.0.0\n\nOld notes.`
  assert.equal(releaseNotes(changelog, '2.0.0'), notes)
  assert.throws(() => releaseNotes(changelog, '0.1.0'), /Missing/)
  assert.throws(() => releaseNotes(changelog + '\n## 2.0.0\nDuplicate', '2.0.0'), /Duplicate/)
  assert.throws(() => releaseNotes('## 2.0.0\n\n## 1.0.0\nold', '2.0.0'), /empty/)
})

// Only the remote release API is replaced. The tag, changelog, files and digests are real.
function remoteRelease(env) {
  const state = { assets: [], release: null, writes: [], sha: env.EXPECTED_SHA }
  const request = async (url, options) => {
    const { origin, pathname, searchParams } = new URL(url)
    const route = decodeURIComponent(pathname).slice(('/repos/' + env.GITHUB_REPOSITORY + '/').length)
    const method = options.method
    assert.equal(options.headers.Authorization, 'Bearer fixture-only')
    assert.equal(origin, route.endsWith('/assets') && method === 'POST' ? 'https://uploads.github.com' : 'https://api.github.com')
    if (method !== 'GET') state.writes.push([method, route])
    if (route === 'commits/' + env.GITHUB_REF) return Response.json({ sha: state.sha })
    if (route === 'releases/tags/' + env.RELEASE_TAG)
      return state.release && !state.release.draft ? Response.json(state.release) : new Response(null, { status: state.lookup || 404 })
    if (route === 'releases' && method === 'GET') return Response.json(state.release ? [state.release] : [])
    if (route === 'releases' && method === 'POST') {
      assert.equal(state.release, null)
      state.release = { id: 42, ...JSON.parse(options.body) }
      assert.equal(state.release.draft, true)
    } else if (route === 'releases/42/assets' && method === 'GET') return Response.json(state.assets)
    else if (route === 'releases/42/assets' && method === 'POST') {
      const name = searchParams.get('name')
      if (name === state.failUpload) {
        state.assets.push({ id: 88, name, state: 'starter', size: 0 })
        return new Response(null, { status: 502 })
      }
      const digest = 'sha256:' + createHash('sha256').update(Buffer.from(await options.body.arrayBuffer())).digest('hex')
      const asset = { name, digest, state: 'uploaded' }
      state.assets.push(asset)
      return Response.json(asset)
    } else if (route === 'releases/assets/88' && method === 'DELETE') {
      state.assets = state.assets.filter(asset => asset.id !== 88)
      return new Response(null, { status: 204 })
    } else if (route === 'releases/42' && method === 'PATCH') Object.assign(state.release, JSON.parse(options.body))
    else assert.equal(method + ' ' + route, 'GET releases/42')
    return Response.json(state.release)
  }
  return { state, request }
}

test('npm reruns accept consumer-owned assets on a matching published release only when the list is omitted', async t => {
  const project = fixture(t)
  project.write('CHANGELOG.md', '## 1.0.0\n\nInstall the package.')
  const sha = project.commit('release: package notes')
  project.git('tag', 'v1.0.0')
  const cwd = process.cwd()
  process.chdir(project.cwd)
  t.after(() => process.chdir(cwd))
  const env = { EXPECTED_SHA: sha, GITHUB_SHA: sha, GITHUB_REF: 'refs/tags/v1.0.0', RELEASE_TAG: 'v1.0.0',
    TAG_PREFIX: 'v', GITHUB_REPOSITORY: 'fixture/project', GH_TOKEN: 'fixture-only' }
  const { state, request } = remoteRelease(env)
  state.release = { id: 42, tag_name: 'v1.0.0', body: 'Install the package.', prerelease: false, draft: false }
  state.assets.push({ name: 'mobile.apk', state: 'uploaded' })
  function publish(settings, api = request) {
    const config = parseProjectConfig({ schemaVersion: 1, npm: { 'verify-command': 'npm test' }, ...settings }, 'publish')
    return githubRelease({ ...env, RELEASE_ASSETS: JSON.stringify(config['github-release'].assets) }, api)
  }
  for (const settings of [{}, { 'github-release': {} }]) {
    const result = await publish(settings, (url, options) => {
      assert.doesNotMatch(url, /\/assets\b/)
      return request(url, options)
    })
    assert.equal(result['source-sha'], sha)
  }
  await assert.rejects(publish({ 'github-release': { assets: [] } }), /conflicting.*mobile\.apk/)
  state.release.body = 'maintainer edit'
  await assert.rejects(publish({}), /not overwriting/)
  assert.deepEqual(state.writes, [])
})

for (const version of ['2.0.0', '2.0.0-beta.1+build']) {
  test(`publish and resume ${version} without a package manifest`, async t => {
    const project = fixture(t)
    project.git('rm', 'package.json')
    project.write('mobile/CHANGELOG.md', `## ${version}\n\n### Migration\n\nInstall the application.`)
    const sha = project.commit('feat: distribute signed application')
    const tag = 'mobile@' + version
    project.git('tag', '-a', tag, '-m', 'publish')
    const cwd = process.cwd()
    process.chdir(project.cwd + '/mobile')
    t.after(() => process.chdir(cwd))
    const env = { EXPECTED_SHA: sha, GITHUB_SHA: sha, GITHUB_REF: 'refs/tags/' + tag, RELEASE_TAG: tag, TAG_PREFIX: 'mobile@',
      GITHUB_REPOSITORY: 'fixture/project', GH_TOKEN: 'fixture-only' }
    const prerelease = version.includes('-')
    assert.deepEqual(checkReleaseNotes(env), { prerelease })
    const { state, request } = remoteRelease(env)
    const publish = overrides => githubRelease({ ...env, ...overrides }, request)
    await assert.rejects(publish({ GITHUB_REF: 'refs/heads/main' }), /Tag/)
    state.sha = '0'.repeat(40)
    await assert.rejects(publish(), /Remote release tag/)
    state.sha = sha
    state.lookup = 403
    await assert.rejects(publish(), /403/)
    state.lookup = 404
    assert.deepEqual(state.writes, [])
    if (!prerelease) {
      project.write('out/mobile.apk', 'signed apk bytes')
      project.write('out/desktop.zip', 'zip bytes')
      env.PAYLOAD_DIRECTORY = project.cwd + '/out'
      env.RELEASE_ASSETS = JSON.stringify(['mobile.apk', 'desktop.zip'])
      for (const names of [['../mobile.apk'], ['absent.apk'], [], ['mobile.apk', 'mobile.apk']])
        await assert.rejects(publish({ RELEASE_ASSETS: JSON.stringify(names) }))
      assert.deepEqual(state.writes, [])
      state.failUpload = 'desktop.zip'
      await assert.rejects(publish(), /502/)
      assert.equal(state.release.draft, true)
      assert.deepEqual(state.assets.map(asset => asset.state), ['uploaded', 'starter'])
      state.failUpload = null
      state.release.target_commitish = 'b'.repeat(40)
      await assert.rejects(publish(), /not overwriting/)
      state.release.target_commitish = sha
      project.write('out/mobile.apk', 'different bytes')
      await assert.rejects(publish(), /conflicting/)
      project.write('out/mobile.apk', 'signed apk bytes')
    }
    assert.deepEqual(await publish(), { prerelease, 'source-sha': sha })
    assert.equal(state.release.body, '### Migration\n\nInstall the application.')
    assert.equal(state.release.draft, false)
    assert.equal(state.release.make_latest, prerelease ? 'false' : 'legacy')
    const writes = state.writes.length
    await publish()
    if (!prerelease) {
      const last = state.assets.pop()
      await assert.rejects(publish(), /missing requested assets/)
      state.assets.push(last)
    }
    state.release.body = 'human edit'
    await assert.rejects(publish(), /not overwriting/)
    assert.equal(state.writes.length, writes)
  })
}
