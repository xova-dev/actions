import assert from 'node:assert/strict'
import { test } from 'node:test'
import { githubRelease, releaseNotes } from '../lib/github-release.mjs'
import { fixture } from './helpers.mjs'

test('announces exactly the tagged version notes, including migration examples', () => {
  const notes = '### 1.0.0 consumers\n\n```md\n## 1.0.0\n```\n\n- Keep this instruction.'
  const changelog = `# Changelog\n## [2.0.0](compare) "Autumn" (2026-11-28)\n\n${notes}\n\n## v1.0.0\n\nOld notes.`
  assert.equal(releaseNotes(changelog, '2.0.0'), notes)
  assert.throws(() => releaseNotes(changelog, '0.1.0'), /Missing/)
  assert.throws(() => releaseNotes(changelog + '\n## 2.0.0\nDuplicate', '2.0.0'), /Duplicate/)
  assert.throws(() => releaseNotes('## 2.0.0\n\n## 1.0.0\nold', '2.0.0'), /empty/)
})

for (const version of ['2.0.0', '2.0.0-beta.1+build']) {
  test(`announce ${version} from the tagged changelog without overwriting existing notes`, async t => {
    const project = fixture(t)
    project.write('packages/widget/package.json', { name: '@fixture/widget', version, repository: 'github:fixture/project' })
    project.write('packages/widget/CHANGELOG.md', `## ${version}\n\n### Migration\n\nUse widget.`)
    const sha = project.commit('feat: update widget')
    const tag = 'widget@' + version
    project.git('tag', '-a', tag, '-m', 'publish')
    const cwd = process.cwd()
    process.chdir(project.cwd + '/packages/widget')
    t.after(() => process.chdir(cwd))
    const env = { EXPECTED_SHA: sha, GITHUB_SHA: sha, GITHUB_REF: 'refs/tags/' + tag, RELEASE_TAG: tag, TAG_PREFIX: 'widget@',
      GITHUB_REPOSITORY: 'fixture/project', GH_TOKEN: 'fixture-only' }
    const prerelease = version.includes('-')
    const release = { tag_name: tag, body: '### Migration\n\nUse widget.', prerelease, draft: false }
    let existing, remoteSha = sha, posts = 0, lookup = 404
    const request = async (url, options) => {
      const { origin, pathname } = new URL(url)
      assert.equal(origin, 'https://api.github.com')
      assert.equal(options.headers.Authorization, 'Bearer fixture-only')
      if (decodeURIComponent(pathname) === '/repos/fixture/project/commits/refs/tags/' + tag) return Response.json({ sha: remoteSha })
      if (decodeURIComponent(pathname) === '/repos/fixture/project/releases/tags/' + tag) return existing ? Response.json(existing) : new Response(null, { status: lookup })
      assert.equal(pathname, '/repos/fixture/project/releases')
      assert.equal(options.method, 'POST')
      assert.deepEqual(JSON.parse(options.body), { tag_name: tag, target_commitish: sha, name: tag, body: release.body, prerelease, make_latest: prerelease ? 'false' : 'legacy' })
      posts++
      existing = release
      return Response.json(existing, { status: 201 })
    }
    assert.deepEqual(await githubRelease({ ...env, RELEASE_MODE: 'check' }, () => assert.fail('preflight must be offline')), { prerelease })
    const announce = (overrides = {}) => githubRelease({ ...env, RELEASE_MODE: 'announce', ...overrides }, request)
    await announce()
    assert.equal(posts, 1)
    if (prerelease) return
    await assert.rejects(announce({ GITHUB_REF: 'refs/heads/main' }), /Tag/)
    remoteSha = '0'.repeat(40)
    await assert.rejects(announce(), /Remote release tag/)
    remoteSha = sha
    existing = undefined
    lookup = 403
    await assert.rejects(announce(), /403/)
    existing = release
    await announce()
    existing = { ...release, body: 'human edit' }
    await assert.rejects(announce(), /not overwriting/)
    assert.equal(posts, 1)
  })
}
